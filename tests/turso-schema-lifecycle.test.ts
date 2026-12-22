import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { createClient, type Client } from '@libsql/client';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import {
  ALL_EXPECTED_SCHEMA_INDEXES,
  ALL_EXPECTED_SCHEMA_TABLES,
  EXPECTED_SCHEMA_DDL_CHECKSUM,
  EXPECTED_SCHEMA_VERSION,
  EXPECTED_SCHEMA_VERSION_KEY,
  SCHEMA_MIGRATION_BATCH_KEY,
  inspectTursoCompleteSchema,
} from '../src/db/sqlite-init.ts';
import { SQLITE_BUSINESS_DDL_STATEMENTS } from '../src/db/sqlite-ddl.ts';
import {
  SCHEMA_MIGRATION_LOCK_KEY,
  TursoMigrationLockError,
  checkTursoSchemaReadiness,
  runTursoSchemaMigrations,
} from '../src/db/turso-migrations.ts';
import {
  TursoSchemaNotReadyError,
  closeTursoClient,
  configureTursoClientPragmas,
  createTursoConnection,
  ensureTursoSchemaReadOnlyReady,
  getTursoClient,
  invalidateTursoReadinessCache,
  verifyTursoStartupReadiness,
} from '../src/db/turso.ts';
import {
  ensureRuntimeSchemaReady,
  invalidateScopedReadinessCache,
  runWithTursoExecution,
} from '../src/db/runtime.ts';
import {
  SQLITE_BUSINESS_TABLE_NAMES,
  chartOfAccounts,
  expenseCategories,
  expenses,
  shops,
  users,
} from '../src/db/sqlite-schema.ts';
import { acquireLockLease, releaseLockLease } from '../src/server/lib/turso/primitives.ts';
import {
  DEFAULT_EXPENSE_CATEGORIES,
  SYSTEM_CHART_OF_ACCOUNTS,
  ensureAccountingDefaults,
  invalidateAccountingDefaultsCache,
} from '../src/server/services/accounting.service.ts';
import { register as registerNextInstrumentation } from '../next-app/src/instrumentation.ts';
import { GET as nextHealthGet } from '../next-app/src/app/api/health/route.ts';
import { GET as nextBootstrapStatusGet } from '../next-app/src/app/api/auth/bootstrap-status/route.ts';
import { POST as nextLoginPost } from '../next-app/src/app/api/auth/login/route.ts';
import { GET as nextProductsGet } from '../next-app/src/app/api/products/route.ts';

const execFileAsync = promisify(execFile);

function createTempDbPath(prefix: string): { filePath: string; url: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const filePath = path.join(dir, 'lifecycle.db');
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
  const prevRuntime = process.env.NEXT_RUNTIME;
  const prevPhase = process.env.NEXT_PHASE;
  return () => {
    if (prevUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = prevUrl;
    if (prevToken === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = prevToken;
    if (prevRuntime === undefined) delete process.env.NEXT_RUNTIME;
    else process.env.NEXT_RUNTIME = prevRuntime;
    if (prevPhase === undefined) delete process.env.NEXT_PHASE;
    else process.env.NEXT_PHASE = prevPhase;
  };
}

function makeNextRequest(
  urlPath: string,
  options?: { method?: string; body?: unknown }
): NextRequest {
  const method = options?.method || 'GET';
  const headers: Record<string, string> = {
    host: '127.0.0.1:3001',
    'x-requested-with': 'VelaCoreLifecycleTest',
  };
  let bodyStr: string | undefined;
  if (options?.body !== undefined) {
    bodyStr = JSON.stringify(options.body);
    headers['content-type'] = 'application/json';
  }
  return new NextRequest(`http://127.0.0.1:3001${urlPath}`, {
    method,
    headers,
    ...(bodyStr !== undefined ? { body: bodyStr } : {}),
  });
}

function instrumentClientSql(client: Client): {
  statements: string[];
  reset: () => void;
  restore: () => void;
} {
  const statements: string[] = [];
  const origExecute = client.execute.bind(client);
  const origBatch = client.batch.bind(client);

  const clientAny = client as unknown as {
    execute: Client['execute'];
    batch: Client['batch'];
  };

  clientAny.execute = ((stmt: unknown, ...rest: unknown[]) => {
    const sqlText =
      typeof stmt === 'string'
        ? stmt
        : typeof stmt === 'object' && stmt !== null && 'sql' in stmt
          ? String((stmt as { sql: string }).sql)
          : String(stmt);
    statements.push(sqlText.trim());
    return (origExecute as (...args: unknown[]) => ReturnType<Client['execute']>)(stmt, ...rest);
  }) as Client['execute'];

  clientAny.batch = ((stmts: unknown, ...rest: unknown[]) => {
    if (Array.isArray(stmts)) {
      for (const s of stmts) {
        const sqlText =
          typeof s === 'string'
            ? s
            : typeof s === 'object' && s !== null && 'sql' in s
              ? String((s as { sql: string }).sql)
              : String(s);
        statements.push(sqlText.trim());
      }
    }
    return (origBatch as (...args: unknown[]) => ReturnType<Client['batch']>)(stmts, ...rest);
  }) as Client['batch'];

  return {
    statements,
    reset: () => {
      statements.length = 0;
    },
    restore: () => {
      clientAny.execute = origExecute;
      clientAny.batch = origBatch;
    },
  };
}

describe('VelaCore Phase F1 — Schema Lifecycle, Startup Readiness & Accounting Defaults Optimization', () => {
  const cleanups: Array<() => void> = [];

  afterEach(async () => {
    invalidateTursoReadinessCache();
    invalidateAccountingDefaultsCache();
    await closeTursoClient();
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      try {
        fn();
      } catch {
        // ignore cleanup errors
      }
    }
  });

  it('runs versioned, idempotent migration preserving all 52 tables, all indexes, data, and upgrades pre-versioned DBs cleanly', async () => {
    const tmp = createTempDbPath('velacore-f1-migrate-');
    cleanups.push(tmp.cleanup);

    const conn = await createTursoConnection({ url: tmp.url });
    try {
      // Blank DB fails readiness cleanly without creating tables
      const blankReadiness = await checkTursoSchemaReadiness(conn.client);
      assert.equal(blankReadiness.ready, false);
      assert.equal(blankReadiness.existingTablesCount, 0);
      assert.equal(blankReadiness.expectedTablesCount, ALL_EXPECTED_SCHEMA_TABLES.length);
      assert.equal(blankReadiness.expectedIndexesCount, ALL_EXPECTED_SCHEMA_INDEXES.length);

      // Run migration on blank DB
      const firstRun = await runTursoSchemaMigrations(conn.client, {
        holderLabel: 'test-deploy-1',
      });
      assert.equal(firstRun.applied, true);
      assert.equal(firstRun.noop, false);
      assert.equal(firstRun.schemaVersion, EXPECTED_SCHEMA_VERSION);
      assert.equal(firstRun.versionKey, EXPECTED_SCHEMA_VERSION_KEY);
      assert.equal(firstRun.checksumSha256, EXPECTED_SCHEMA_DDL_CHECKSUM);
      assert.equal(firstRun.readiness.ready, true);
      assert.equal(firstRun.readiness.existingTablesCount, ALL_EXPECTED_SCHEMA_TABLES.length);
      assert.equal(firstRun.readiness.existingIndexesCount, ALL_EXPECTED_SCHEMA_INDEXES.length);

      const fullInspect = await inspectTursoCompleteSchema(conn.client);
      assert.equal(fullInspect.allReady, true);
      assert.equal(fullInspect.totalFoundationTables, 4);
      assert.equal(fullInspect.totalBusinessTables, SQLITE_BUSINESS_TABLE_NAMES.length);

      // Insert live data and re-run migration -> must be a clean no-op and preserve data
      const [owner] = await conn.completeDb
        .insert(users)
        .values({
          username: 'f1_owner',
          fullName: 'F1 Owner',
          role: 'owner',
        })
        .returning();

      const secondRun = await runTursoSchemaMigrations(conn.client, {
        holderLabel: 'test-deploy-2',
      });
      assert.equal(secondRun.applied, false);
      assert.equal(secondRun.noop, true);
      assert.equal(secondRun.readiness.ready, true);

      const survived = await conn.completeDb.select().from(users).where(eq(users.id, owner.id));
      assert.equal(survived.length, 1);
      assert.equal(survived[0].username, 'f1_owner');

      // Simulate pre-Phase-F1 DB (all tables + indexes present, but version row missing)
      await conn.client.execute({
        sql: 'DELETE FROM migration_metadata WHERE migration_batch_key = ? AND table_name = ?',
        args: [SCHEMA_MIGRATION_BATCH_KEY, EXPECTED_SCHEMA_VERSION_KEY],
      });

      const unversionedCheck = await checkTursoSchemaReadiness(conn.client);
      assert.equal(unversionedCheck.ready, false);
      assert.equal(unversionedCheck.tablesReady, true);
      assert.equal(unversionedCheck.indexesReady, true);
      assert.equal(unversionedCheck.versionVerified, false);

      // Re-running migration adopts/verifies existing schema non-destructively and preserves rows
      const adoptRun = await runTursoSchemaMigrations(conn.client, {
        holderLabel: 'test-adopt',
      });
      assert.equal(adoptRun.applied, true);
      assert.equal(adoptRun.readiness.ready, true);

      const survivedAfterAdopt = await conn.completeDb
        .select()
        .from(users)
        .where(eq(users.id, owner.id));
      assert.equal(survivedAfterAdopt.length, 1);
    } finally {
      conn.client.close();
    }
  });

  it('upgrades legacy rows without dropping tables referenced by foreign keys', async () => {
    const tmp = createTempDbPath('velacore-fk-upgrade-');
    cleanups.push(tmp.cleanup);

    const conn = await createTursoConnection({ url: tmp.url });
    try {
      for (const tableName of ['categories', 'suppliers', 'products']) {
        const prefix = `CREATE TABLE IF NOT EXISTS \`${tableName}\``;
        const createDdl = SQLITE_BUSINESS_DDL_STATEMENTS.find((statement) =>
          statement.startsWith(prefix)
        );
        assert.ok(createDdl, `Missing current DDL for ${tableName}`);
        const legacyDdl = createDdl
          .replace(/\t`shop_id` integer NOT NULL,\n/, '')
          .replace(
            /\tFOREIGN KEY \(`shop_id`\) REFERENCES `shops`\(`id`\) ON UPDATE no action ON DELETE no action,\n/,
            ''
          )
          .replace(
            /,\n\tFOREIGN KEY \(`shop_id`\) REFERENCES `shops`\(`id`\) ON UPDATE no action ON DELETE no action(?=\n\);)/,
            ''
          );
        await conn.client.execute(legacyDdl);
      }

      await conn.client.batch(
        [
          'CREATE UNIQUE INDEX categories_name_unique ON categories(name)',
          'CREATE UNIQUE INDEX categories_slug_unique ON categories(slug)',
          'CREATE UNIQUE INDEX categories_normalized_name_uidx ON categories(normalized_name)',
          'CREATE UNIQUE INDEX suppliers_code_uidx ON suppliers(supplier_code)',
          'CREATE UNIQUE INDEX suppliers_normalized_name_uidx ON suppliers(normalized_name)',
          'CREATE UNIQUE INDEX products_sku_unique ON products(sku)',
          'CREATE UNIQUE INDEX products_barcode_unique ON products(barcode)',
          'CREATE UNIQUE INDEX products_normalized_sku_uidx ON products(normalized_sku)',
          'CREATE UNIQUE INDEX products_normalized_barcode_uidx ON products(normalized_barcode)',
          "INSERT INTO categories (id, name, slug) VALUES (10, 'Skin', 'skin')",
          "INSERT INTO suppliers (id, supplier_code, name) VALUES (20, 'SUP-020', 'Legacy Supplier')",
          "INSERT INTO products (id, sku, name, category_id, preferred_supplier_id) VALUES (30, 'SKU-030', 'Legacy Product', 10, 20)",
        ],
        'write'
      );

      const migration = await runTursoSchemaMigrations(conn.client, {
        holderLabel: 'legacy-fk-upgrade',
      });
      assert.equal(migration.readiness.ready, true);

      const product = await conn.client.execute(
        'SELECT id, category_id, preferred_supplier_id, shop_id FROM products WHERE id = 30'
      );
      assert.deepEqual(product.rows[0], {
        id: 30,
        category_id: 10,
        preferred_supplier_id: 20,
        shop_id: 1,
      });
      assert.deepEqual((await conn.client.execute('PRAGMA foreign_key_check')).rows, []);

      const rerun = await runTursoSchemaMigrations(conn.client, {
        holderLabel: 'legacy-fk-upgrade-rerun',
      });
      assert.equal(rerun.noop, true);
      assert.equal(rerun.readiness.recordedVersion, EXPECTED_SCHEMA_VERSION);
      assert.equal(rerun.readiness.expectedVersionKey, EXPECTED_SCHEMA_VERSION_KEY);
    } finally {
      conn.client.close();
    }
  });

  it('prevents concurrent deployment processes from applying conflicting migrations via distributed lock lease', async () => {
    const tmp = createTempDbPath('velacore-f1-lock-');
    cleanups.push(tmp.cleanup);

    const connA = await createTursoConnection({ url: tmp.url });
    const connB = await createTursoConnection({ url: tmp.url });

    try {
      // Seed lock table via migration once first
      await runTursoSchemaMigrations(connA.client, { holderLabel: 'setup' });

      // Hold lock actively from connA -> connB with waitForLockMs: 0 must fail closed with TURSO_MIGRATION_LOCKED
      const lockRes = await acquireLockLease(connA.client, {
        lockKey: SCHEMA_MIGRATION_LOCK_KEY,
        ttlMs: 30_000,
        holderLabel: 'active-deployer-a',
      });
      assert.equal(lockRes.acquired, true);
      if (!lockRes.acquired) return;

      await assert.rejects(
        () =>
          runTursoSchemaMigrations(connB.client, {
            holderLabel: 'contender-b',
            waitForLockMs: 0,
          }),
        (err: unknown) =>
          err instanceof TursoMigrationLockError && err.code === 'TURSO_MIGRATION_LOCKED'
      );

      await releaseLockLease(connA.client, {
        lockKey: SCHEMA_MIGRATION_LOCK_KEY,
        ownerToken: lockRes.lease.ownerToken,
      });

      // Now run concurrent migration attempts against a fresh unmigrated DB
      const freshTmp = createTempDbPath('velacore-f1-concurrent-');
      cleanups.push(freshTmp.cleanup);
      const c1 = await createTursoConnection({ url: freshTmp.url });
      const c2 = await createTursoConnection({ url: freshTmp.url });
      try {
        const [r1, r2] = await Promise.all([
          runTursoSchemaMigrations(c1.client, {
            holderLabel: 'concurrent-worker-1',
            waitForLockMs: 10_000,
            pollIntervalMs: 30,
          }),
          runTursoSchemaMigrations(c2.client, {
            holderLabel: 'concurrent-worker-2',
            waitForLockMs: 10_000,
            pollIntervalMs: 30,
          }),
        ]);
        assert.equal(r1.readiness.ready, true);
        assert.equal(r2.readiness.ready, true);
        assert.ok(
          (r1.applied && r2.noop) || (r2.applied && r1.noop),
          'Exactly one concurrent worker should apply DDL and the second should no-op cleanly'
        );
      } finally {
        c1.client.close();
        c2.client.close();
      }
    } finally {
      connA.client.close();
      connB.client.close();
    }
  });

  it('executes <= 5 lightweight read queries (0 DDL) in Next.js instrumentation startup and caches readiness for 0-query warm checks', async () => {
    const restore = saveEnv();
    const tmp = createTempDbPath('velacore-f1-instr-');
    cleanups.push(restore, tmp.cleanup);

    // Migrate out-of-band using deployment command helper first
    const setupConn = await createTursoConnection({ url: tmp.url });
    try {
      await runTursoSchemaMigrations(setupConn.client, { holderLabel: 'pre-deploy' });
    } finally {
      setupConn.client.close();
    }

    process.env.TURSO_DATABASE_URL = tmp.url;
    delete process.env.TURSO_AUTH_TOKEN;
    process.env.NEXT_RUNTIME = 'nodejs';
    delete process.env.NEXT_PHASE;

    const singletonClient = getTursoClient();
    const spy = instrumentClientSql(singletonClient);
    try {
      await registerNextInstrumentation();

      // Local mode adds PRAGMA busy_timeout/journal_mode/synchronous (3) + PRAGMA foreign_keys = ON (1) + 3 readiness reads = <= 7 total;
      // zero DDL (CREATE/DROP/ALTER) and strictly <= 3 readiness SELECT/PRAGMA check queries
      const ddlStatements = spy.statements.filter((s) =>
        /^(CREATE|DROP|ALTER|INSERT|UPDATE|DELETE)\b/i.test(s)
      );
      assert.deepEqual(
        ddlStatements,
        [],
        `Next.js instrumentation register() must execute ZERO DDL/write statements, saw: ${ddlStatements.join(' | ')}`
      );

      const nonLocalPragmaReads = spy.statements.filter(
        (s) => !/^PRAGMA (busy_timeout|journal_mode|synchronous|foreign_keys = ON)/i.test(s)
      );
      assert.ok(
        nonLocalPragmaReads.length <= 3,
        `Expected <= 3 readiness queries (was 234 before Phase F1), got ${nonLocalPragmaReads.length}: ${nonLocalPragmaReads.join(' | ')}`
      );

      // Warm subsequent calls must execute 0 SQL statements
      spy.reset();
      await ensureTursoSchemaReadOnlyReady();
      await ensureRuntimeSchemaReady();
      const warmVerdict = await verifyTursoStartupReadiness();
      assert.equal(warmVerdict.ready, true);
      assert.equal(spy.statements.length, 0, 'Warm readiness checks must execute 0 SQL queries');
    } finally {
      spy.restore();
    }
  });

  it('fails closed with 503 TURSO_SCHEMA_NOT_READY when DB is unmigrated or missing required table/index/version without running DDL', async () => {
    const restore = saveEnv();
    const tmp = createTempDbPath('velacore-f1-failclosed-');
    cleanups.push(restore, tmp.cleanup);

    // 1. Completely blank database (0 tables)
    const blankClient = createClient({ url: tmp.url, concurrency: 1 });
    await configureTursoClientPragmas(blankClient, 'local_file');
    blankClient.close();

    process.env.TURSO_DATABASE_URL = tmp.url;
    delete process.env.TURSO_AUTH_TOKEN;
    process.env.NEXT_RUNTIME = 'nodejs';
    delete process.env.NEXT_PHASE;

    // Startup readiness must fail closed and NEVER create tables
    await registerNextInstrumentation();
    await assert.rejects(
      () => ensureTursoSchemaReadOnlyReady(),
      (err: unknown) =>
        err instanceof TursoSchemaNotReadyError &&
        err.code === 'TURSO_SCHEMA_NOT_READY' &&
        err.statusCode === 503
    );

    const postBlankInspect = await inspectTursoCompleteSchema(getTursoClient());
    assert.equal(postBlankInspect.existingFoundationTables.length, 0);
    assert.equal(postBlankInspect.existingBusinessTables.length, 0);

    // Next.js routes fail closed with 503 TURSO_SCHEMA_NOT_READY / schema_not_ready
    const healthBlank = await nextHealthGet();
    assert.equal(healthBlank.status, 503);
    const healthBlankJson = (await healthBlank.json()) as { status: string; database: { schemaReady: boolean } };
    assert.equal(healthBlankJson.status, 'schema_not_ready');
    assert.equal(healthBlankJson.database.schemaReady, false);

    const bootstrapBlank = await nextBootstrapStatusGet();
    assert.equal(bootstrapBlank.status, 503);
    const bootstrapBlankJson = (await bootstrapBlank.json()) as { error: { code: string } };
    assert.equal(bootstrapBlankJson.error.code, 'TURSO_SCHEMA_NOT_READY');

    const loginBlank = await nextLoginPost(
      makeNextRequest('/api/auth/login', {
        method: 'POST',
        body: { identifier: 'owner', password: 'Password123!' },
      })
    );
    assert.equal(loginBlank.status, 503);
    const loginBlankJson = (await loginBlank.json()) as { error: { code: string } };
    assert.equal(loginBlankJson.error.code, 'TURSO_SCHEMA_NOT_READY');

    const productsBlank = await nextProductsGet(makeNextRequest('/api/products'));
    assert.equal(productsBlank.status, 503);
    const productsBlankJson = (await productsBlank.json()) as { error: { code: string } };
    assert.equal(productsBlankJson.error.code, 'TURSO_SCHEMA_NOT_READY');

    // 2. Partial schema (drop a required table after migrating) -> fails closed without healing DDL
    await closeTursoClient();
    const fixConn = await createTursoConnection({ url: tmp.url });
    try {
      await runTursoSchemaMigrations(fixConn.client, { holderLabel: 'heal-for-partial-test' });
      await fixConn.client.execute('DROP TABLE orders');
    } finally {
      fixConn.client.close();
    }

    invalidateTursoReadinessCache();
    await registerNextInstrumentation();
    await assert.rejects(
      () => ensureRuntimeSchemaReady(),
      (err: unknown) =>
        err instanceof TursoSchemaNotReadyError &&
        err.readiness?.missingTables.includes('orders') === true
    );

    const partialInspect = await inspectTursoCompleteSchema(getTursoClient());
    assert.ok(
      partialInspect.missingBusinessTables.includes('orders'),
      'Readiness check must NEVER silently recreate missing tables'
    );
  });

  it('optimizes ensureAccountingDefaults (1-query cold fast path, 0-query warm cache, bulk insert, preserves user edits)', async () => {
    const tmp = createTempDbPath('velacore-f1-accounting-');
    cleanups.push(tmp.cleanup);

    const conn1 = await createTursoConnection({ url: tmp.url });
    try {
      await runTursoSchemaMigrations(conn1.client, { holderLabel: 'acct-setup' });

      // 1. Cold empty DB: seeds all 33 COA + 12 categories via bulk inserts (far fewer than 48 statements)
      const spy1 = instrumentClientSql(conn1.client);
      await runWithTursoExecution({ client: conn1.client, db: conn1.completeDb }, async () => {
        await ensureAccountingDefaults();
      });
      const initialSeedQueryCount = spy1.statements.length;
      assert.ok(
        initialSeedQueryCount <= 12,
        `Expected bulk seed to run in <= 12 statements (was ~48 before F1), got ${initialSeedQueryCount}`
      );

      // 2. Warm subsequent calls on same client: 0 SQL statements
      spy1.reset();
      await runWithTursoExecution({ client: conn1.client, db: conn1.completeDb }, async () => {
        await ensureAccountingDefaults();
        await ensureAccountingDefaults();
      });
      assert.equal(spy1.statements.length, 0, 'Warm ensureAccountingDefaults must execute 0 queries');
      spy1.restore();

      const coaRows = await conn1.completeDb.select().from(chartOfAccounts);
      const catRows = await conn1.completeDb.select().from(expenseCategories);
      assert.equal(coaRows.length, SYSTEM_CHART_OF_ACCOUNTS.length);
      assert.equal(catRows.length, DEFAULT_EXPENSE_CATEGORIES.length);

      // Modify a seeded account name/description & add custom category -> must NEVER be overwritten
      await conn1.completeDb
        .update(chartOfAccounts)
        .set({
          name: 'Primary Cash Register',
          normalizedName: 'primary cash register',
          description: 'Custom drawer description',
        })
        .where(eq(chartOfAccounts.code, '1000'));

      // Insert an unlinked legacy expense to verify fallback linking still works
      await conn1.completeDb.insert(shops).values({
        id: 1,
        code: 'SHP001',
        name: 'Primary Shop',
        normalizedName: 'primary shop',
        address: 'Karachi',
        status: 'active',
        isPrimary: true,
      });
      const [u] = await conn1.completeDb
        .insert(users)
        .values({ username: 'acct_u', fullName: 'Acct User', role: 'owner' })
        .returning();
      const [unlinkedExp] = await conn1.completeDb
        .insert(expenses)
        .values({
          shopId: 1,
          expenseNumber: 'EXP-LEGACY-1',
          category: 'Shop Rent',
          description: 'Legacy unlinked rent',
          amountPaisa: 100_00,
          paymentMethod: 'cash',
          paidStatus: 'paid',
          status: 'posted',
          paidAmountPaisa: 0,
          createdBy: u.id,
        })
        .returning();

      // 3. Cold new client on already-seeded DB (no unlinked) -> strictly 1 SQL query
      const conn2 = await createTursoConnection({ url: tmp.url });
      try {
        // First link legacy expense explicitly via forceRecheck on conn2
        await runWithTursoExecution({ client: conn2.client, db: conn2.completeDb }, async () => {
          await ensureAccountingDefaults();
        });
        const [relinked] = await conn2.completeDb
          .select()
          .from(expenses)
          .where(eq(expenses.id, unlinkedExp.id));
        assert.ok(relinked.categoryId !== null && relinked.accountId !== null);
        assert.equal(relinked.paidAmountPaisa, 100_00);

        // Fresh cold client when everything is seeded & linked: strictly 1 SQL check query
        const conn3 = await createTursoConnection({ url: tmp.url });
        const spy3 = instrumentClientSql(conn3.client);
        try {
          await runWithTursoExecution({ client: conn3.client, db: conn3.completeDb }, async () => {
            await Promise.all([
              ensureAccountingDefaults(),
              ensureAccountingDefaults(),
              ensureAccountingDefaults(),
            ]);
          });
          assert.equal(
            spy3.statements.length,
            1,
            `Cold container already-seeded ensureAccountingDefaults (even 3x concurrent) must run only 1 SQL query, got ${spy3.statements.length}`
          );

          // Verify user-modified account was NOT overwritten
          const [modAcct] = await conn3.completeDb
            .select()
            .from(chartOfAccounts)
            .where(eq(chartOfAccounts.code, '1000'));
          assert.equal(modAcct.name, 'Primary Cash Register');
          assert.equal(modAcct.description, 'Custom drawer description');
        } finally {
          spy3.restore();
          conn3.client.close();
        }
      } finally {
        conn2.client.close();
      }
    } finally {
      conn1.client.close();
    }
  });

  it('executes deployment migration CLI (turso:migrate and turso:migrate:status) against isolated file DB', async () => {
    const tmp = createTempDbPath('velacore-f1-cli-');
    cleanups.push(tmp.cleanup);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      TURSO_DATABASE_URL: tmp.url,
    };
    delete env.TURSO_AUTH_TOKEN;

    // 1. --status before migration must exit non-zero
    let statusFailedBeforeMigrate = false;
    try {
      await execFileAsync('npx', ['tsx', 'src/server/scripts/migrate-turso.ts', '--status'], {
        cwd: process.cwd(),
        env,
      });
    } catch {
      statusFailedBeforeMigrate = true;
    }
    assert.equal(statusFailedBeforeMigrate, true, '--status must fail closed before migration');

    // 2. Run migration CLI
    const { stdout: migrateOut } = await execFileAsync(
      'npx',
      ['tsx', 'src/server/scripts/migrate-turso.ts'],
      { cwd: process.cwd(), env }
    );
    const migrateJson = JSON.parse(migrateOut) as {
      applied: boolean;
      schemaVersion: number;
      defaultsSeeded: boolean;
      readiness: { ready: boolean };
    };
    assert.equal(migrateJson.applied, true);
    assert.equal(migrateJson.schemaVersion, EXPECTED_SCHEMA_VERSION);
    assert.equal(migrateJson.defaultsSeeded, true);
    assert.equal(migrateJson.readiness.ready, true);

    // 3. --status after migration succeeds (exit 0)
    const { stdout: statusOut } = await execFileAsync(
      'npx',
      ['tsx', 'src/server/scripts/migrate-turso.ts', '--status'],
      { cwd: process.cwd(), env }
    );
    const statusJson = JSON.parse(statusOut) as { ready: boolean; recordedVersion: number };
    assert.equal(statusJson.ready, true);
    assert.equal(statusJson.recordedVersion, EXPECTED_SCHEMA_VERSION);
  });
});
