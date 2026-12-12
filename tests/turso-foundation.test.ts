import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createClient } from '@libsql/client';
import {
  TursoConfigError,
  closeTursoClient,
  createTursoConnection,
  ensureTursoFoundationReady,
  getTursoConfigStatus,
  isTursoConfigured,
  requireTursoConfig,
} from '../src/db/turso.ts';
import {
  TURSO_FOUNDATION_TABLES,
  initializeTursoFoundationSchema,
  inspectTursoFoundationSchema,
} from '../src/db/turso-schema.ts';
import { inspectTursoCompleteSchema } from '../src/db/sqlite-init.ts';
import {
  assertNoActiveTursoTransaction,
  isSqliteBusyOrLockedError,
  withSqliteBusyRetry,
  withTursoImmediateTransaction,
} from '../src/server/lib/turso/transactions.ts';
import { checkTursoHealth } from '../src/server/services/turso-health.service.ts';

function createTempDbPath(prefix: string): { filePath: string; url: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const filePath = path.join(dir, 'test.db');
  return {
    filePath,
    url: `file:${filePath}`,
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function saveEnv(): () => void {
  const prevUrl = process.env.TURSO_DATABASE_URL;
  const prevToken = process.env.TURSO_AUTH_TOKEN;
  return () => {
    if (prevUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = prevUrl;
    if (prevToken === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = prevToken;
  };
}

describe('Turso / libSQL Compatibility Foundation (Phase B)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(async () => {
    await closeTursoClient();
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      try {
        fn();
      } catch {
        // ignore
      }
    }
  });

  it('validates missing/invalid Turso config loudly without silent fallback', () => {
    const restore = saveEnv();
    cleanups.push(restore);

    delete process.env.TURSO_DATABASE_URL;
    delete process.env.TURSO_AUTH_TOKEN;

    assert.equal(isTursoConfigured(), false);
    assert.throws(
      () => requireTursoConfig(),
      (err: unknown) => err instanceof TursoConfigError && err.code === 'TURSO_NOT_CONFIGURED' && err.statusCode === 503
    );

    // Remote libsql:// requires TURSO_AUTH_TOKEN
    process.env.TURSO_DATABASE_URL = 'libsql://velacore-prod-org.turso.io';
    delete process.env.TURSO_AUTH_TOKEN;
    const missingTokenStatus = getTursoConfigStatus();
    assert.equal(missingTokenStatus.configured, false);
    assert.match(missingTokenStatus.error || '', /TURSO_AUTH_TOKEN/i);

    // Unsupported URL scheme fails clearly
    process.env.TURSO_DATABASE_URL = 'mysql://localhost/velacore';
    assert.throws(
      () => requireTursoConfig(),
      (err: unknown) => err instanceof TursoConfigError && err.code === 'TURSO_INVALID_CONFIG'
    );

    // Plain http:// to non-localhost rejected
    process.env.TURSO_DATABASE_URL = 'http://remote-host.example.com:8080';
    assert.throws(
      () => requireTursoConfig(),
      (err: unknown) => err instanceof TursoConfigError && err.code === 'TURSO_INVALID_CONFIG'
    );
  });

  it('initializes foundation schema idempotently, enables PRAGMA foreign_keys=ON, and enforces FKs', async () => {
    const restore = saveEnv();
    const tmp = createTempDbPath('velacore-turso-schema-');
    cleanups.push(restore, tmp.cleanup);

    process.env.TURSO_DATABASE_URL = tmp.url;
    delete process.env.TURSO_AUTH_TOKEN;

    const ready = await ensureTursoFoundationReady();
    // Second invocation must be 100% idempotent
    await initializeTursoFoundationSchema(ready.client);

    const inspection = await inspectTursoFoundationSchema(ready.client);
    assert.equal(inspection.foreignKeysEnabled, true);
    assert.equal(inspection.allReady, true);
    assert.deepEqual(inspection.existingTables, [...TURSO_FOUNDATION_TABLES]);
    assert.deepEqual(inspection.missingTables, []);

    // Verify expected indexes exist
    const idxRes = await ready.client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('sequence_counters_name_uidx', 'distributed_lock_leases_key_uidx', 'distributed_lock_leases_expires_idx', 'migration_metadata_batch_table_uidx', 'maintenance_job_runs_run_key_uidx')"
    );
    assert.equal(idxRes.rows.length, 5);

    // Verify real FK enforcement under PRAGMA foreign_keys = ON
    await ready.client.execute('CREATE TABLE parent_test (id INTEGER PRIMARY KEY)');
    await ready.client.execute(
      'CREATE TABLE child_test (id INTEGER PRIMARY KEY, parent_id INTEGER NOT NULL REFERENCES parent_test(id))'
    );
    await assert.rejects(
      () => ready.client.execute({ sql: 'INSERT INTO child_test (id, parent_id) VALUES (1, 999)', args: [] }),
      /FOREIGN KEY constraint failed/i
    );
  });

  it('commits, rolls back cleanly on failure, protects external I/O inside tx, and respects existingTx ownership', async () => {
    const tmp = createTempDbPath('velacore-turso-tx-');
    cleanups.push(tmp.cleanup);

    const { client } = await createTursoConnection({ url: tmp.url, initSchema: true });
    try {
      await client.execute('CREATE TABLE kv_test (k TEXT PRIMARY KEY, v TEXT NOT NULL)');

      // 1. Successful BEGIN IMMEDIATE write transaction commits
      await withTursoImmediateTransaction(client, async (tx) => {
        await tx.execute({ sql: 'INSERT INTO kv_test (k, v) VALUES (?, ?)', args: ['k1', 'v1'] });
      });

      const afterCommit = await client.execute({ sql: 'SELECT v FROM kv_test WHERE k = ?', args: ['k1'] });
      assert.equal(afterCommit.rows.length, 1);

      // 2. Thrown error rolls back cleanly (zero partial persistence)
      await assert.rejects(
        () =>
          withTursoImmediateTransaction(client, async (tx) => {
            await tx.execute({ sql: 'INSERT INTO kv_test (k, v) VALUES (?, ?)', args: ['k2', 'v2'] });
            throw new Error('domain_failure');
          }),
        /domain_failure/
      );

      const afterRollback = await client.execute({ sql: 'SELECT v FROM kv_test WHERE k = ?', args: ['k2'] });
      assert.equal(afterRollback.rows.length, 0);

      // 3. Nested existingTx shares outer transaction rollback and guards against external I/O
      await assert.rejects(
        () =>
          withTursoImmediateTransaction(client, async (outerTx) => {
            assert.throws(
              () => assertNoActiveTursoTransaction(outerTx, 'uploadR2Object'),
              /cannot execute inside an open libSQL write transaction/i
            );
            await withTursoImmediateTransaction(
              client,
              async (innerTx) => {
                await innerTx.execute({ sql: 'INSERT INTO kv_test (k, v) VALUES (?, ?)', args: ['k3', 'v3'] });
              },
              { existingTx: outerTx }
            );
            throw new Error('outer_abort');
          }),
        /outer_abort/
      );

      const afterOuterAbort = await client.execute({ sql: 'SELECT v FROM kv_test WHERE k = ?', args: ['k3'] });
      assert.equal(afterOuterAbort.rows.length, 0);
    } finally {
      client.close();
    }
  });

  it('retries transient SQLITE_BUSY/SQLITE_LOCKED boundedly (both simulated and real lock contention) and never retries constraint errors', async () => {
    const tmp = createTempDbPath('velacore-turso-busy-');
    cleanups.push(tmp.cleanup);

    // A. Simulated transient SQLITE_BUSY recovery & permanent error short-circuit
    let transientAttempts = 0;
    const recovered = await withSqliteBusyRetry(
      async () => {
        transientAttempts++;
        if (transientAttempts < 3) {
          const err = new Error('database is locked') as Error & { code?: string };
          err.code = 'SQLITE_BUSY';
          throw err;
        }
        return 'ok';
      },
      { operationName: 'sim_busy', maxAttempts: 5, baseDelayMs: 2, maxDelayMs: 5, sleepFn: async () => {} }
    );
    assert.equal(recovered, 'ok');
    assert.equal(transientAttempts, 3);

    // Permanent constraint error must NOT retry
    let constraintAttempts = 0;
    await assert.rejects(
      () =>
        withSqliteBusyRetry(
          async () => {
            constraintAttempts++;
            const err = new Error('UNIQUE constraint failed') as Error & { code?: string };
            err.code = 'SQLITE_CONSTRAINT_UNIQUE';
            throw err;
          },
          { operationName: 'sim_constraint', maxAttempts: 5, baseDelayMs: 2, sleepFn: async () => {} }
        ),
      /UNIQUE constraint failed/
    );
    assert.equal(constraintAttempts, 1);
    assert.equal(isSqliteBusyOrLockedError({ code: 'SQLITE_BUSY' }), true);
    assert.equal(isSqliteBusyOrLockedError({ code: 'SQLITE_CONSTRAINT' }), false);

    // B. Real SQLite SQLITE_BUSY contention across two independent connections with busy_timeout=0
    const holder = createClient({ url: tmp.url, concurrency: 1 });
    const contender = createClient({ url: tmp.url, concurrency: 1 });
    try {
      await holder.execute('PRAGMA busy_timeout = 0');
      await contender.execute('PRAGMA busy_timeout = 0');
      await holder.execute('CREATE TABLE busy_probe (id INTEGER PRIMARY KEY, val TEXT)');

      const holderTx = await holder.transaction('write');
      await holderTx.execute({ sql: 'INSERT INTO busy_probe (id, val) VALUES (1, ?)', args: ['locked'] });

      let retryCount = 0;
      setTimeout(async () => {
        await holderTx.commit();
        holderTx.close();
      }, 60);

      await withTursoImmediateTransaction(
        contender,
        async (tx) => {
          await tx.execute({ sql: 'INSERT INTO busy_probe (id, val) VALUES (2, ?)', args: ['recovered'] });
        },
        {
          operationName: 'real_busy_contention',
          maxAttempts: 6,
          baseDelayMs: 30,
          maxDelayMs: 100,
          onRetry: () => {
            retryCount++;
          },
        }
      );

      assert.ok(retryCount >= 1, `Expected at least 1 real SQLITE_BUSY retry, observed ${retryCount}`);
      const rows = await contender.execute('SELECT COUNT(*) AS cnt FROM busy_probe');
      assert.equal(Number((rows.rows[0] as Record<string, unknown>).cnt), 2);
    } finally {
      holder.close();
      contender.close();
    }
  });

  it('reports Turso unconfigured cleanly when unset and verifies full non-destructive health when configured', async () => {
    const restore = saveEnv();
    const tmp = createTempDbPath('velacore-turso-health-');
    cleanups.push(restore, tmp.cleanup);

    // 1. Unset env -> primary database unconfigured, non-crashing, zero secrets
    delete process.env.TURSO_DATABASE_URL;
    delete process.env.TURSO_AUTH_TOKEN;

    const primaryHealth = await checkTursoHealth();
    assert.equal(primaryHealth.configured, false);
    assert.equal(primaryHealth.connected, false);
    assert.equal(primaryHealth.healthy, false);
    assert.equal(primaryHealth.role, 'primary');

    // 2. Configured local file DB -> non-destructive check verifies connection, PRAGMA foreign_keys=ON, tx rollback
    process.env.TURSO_DATABASE_URL = tmp.url;
    await ensureTursoFoundationReady();

    const activeHealth = await checkTursoHealth();
    assert.equal(activeHealth.configured, true);
    assert.equal(activeHealth.connected, true);
    assert.equal(activeHealth.healthy, true);
    assert.equal(activeHealth.queryCheckPassed, true);
    assert.equal(activeHealth.foreignKeysEnabled, true);
    assert.equal(activeHealth.transactionCheckPassed, true);
    assert.equal(activeHealth.foundationSchemaReady, true);
    assert.deepEqual(activeHealth.existingFoundationTables, [...TURSO_FOUNDATION_TABLES]);

    // Ensure secret URL path / token never leak in serialized health output
    const serialized = JSON.stringify(activeHealth);
    assert.equal(serialized.includes(tmp.filePath), false);
  });

  it('runs optional live remote Turso compatibility check only when RUN_LIVE_TURSO_TESTS=true', async (t) => {
    if (process.env.RUN_LIVE_TURSO_TESTS === 'true' && !process.env.TURSO_DATABASE_URL) {
      await import('dotenv/config');
    }
    const status = getTursoConfigStatus();
    if (
      process.env.RUN_LIVE_TURSO_TESTS !== 'true' ||
      !status.configured ||
      (status.mode !== 'remote_libsql' && status.mode !== 'remote_http')
    ) {
      t.skip('Live remote Turso credentials / RUN_LIVE_TURSO_TESTS=true not configured');
      return;
    }

    const cfg = requireTursoConfig();
    const health = await checkTursoHealth({ ensureSchema: false });
    assert.equal(health.connected, true);
    assert.equal(health.queryCheckPassed, true);
    assert.equal(health.foreignKeysEnabled, true);
    assert.equal(health.transactionCheckPassed, true);

    const connA = await createTursoConnection({ url: cfg.url, authToken: cfg.authToken });
    const connB = await createTursoConnection({ url: cfg.url, authToken: cfg.authToken });
    const probeTable = `_velacore_live_probe_${Date.now()}`;

    try {
      const schemaInfo = await inspectTursoCompleteSchema(connA.client);
      assert.equal(schemaInfo.foreignKeysEnabled, true);
      if (process.env.REQUIRE_INITIALIZED_TURSO_SCHEMA === 'true') {
        assert.equal(schemaInfo.allReady, true, 'All 4 foundation + 48 business tables must exist');
        assert.equal(schemaInfo.existingBusinessTables.length, 48);
        assert.equal(schemaInfo.existingFoundationTables.length, 4);
      }

      await connA.client.execute(
        `CREATE TABLE IF NOT EXISTS "${probeTable}" (id INTEGER PRIMARY KEY, worker TEXT NOT NULL)`
      );

      await Promise.all([
        withTursoImmediateTransaction(
          connA.client,
          async (tx) => {
            await tx.execute({
              sql: `INSERT INTO "${probeTable}" (id, worker) VALUES (1, ?)`,
              args: ['remote-conn-a'],
            });
          },
          { operationName: 'live_turso_probe_a', maxAttempts: 6 }
        ),
        withTursoImmediateTransaction(
          connB.client,
          async (tx) => {
            await tx.execute({
              sql: `INSERT INTO "${probeTable}" (id, worker) VALUES (2, ?)`,
              args: ['remote-conn-b'],
            });
          },
          { operationName: 'live_turso_probe_b', maxAttempts: 6 }
        ),
      ]);

      const countRes = await connA.client.execute(`SELECT COUNT(*) AS cnt FROM "${probeTable}"`);
      assert.equal(Number((countRes.rows[0] as Record<string, unknown>).cnt), 2);
    } finally {
      await connA.client.execute(`DROP TABLE IF EXISTS "${probeTable}"`).catch(() => {});
      connA.client.close();
      connB.client.close();
    }
  });
});
