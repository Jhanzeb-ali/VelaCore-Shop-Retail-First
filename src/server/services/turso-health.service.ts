import type { Client } from '@libsql/client';
import {
  configureTursoClientPragmas,
  getTursoClient,
  getTursoConfigStatus,
  type TursoUrlMode,
} from '../../db/turso.ts';
import {
  ALL_EXPECTED_SCHEMA_INDEXES,
  ALL_EXPECTED_SCHEMA_TABLES,
  EXPECTED_SCHEMA_VERSION,
} from '../../db/sqlite-init.ts';
import { checkTursoSchemaReadiness } from '../../db/turso-migrations.ts';
import {
  initializeTursoFoundationSchema,
  inspectTursoFoundationSchema,
} from '../../db/turso-schema.ts';

export interface TursoHealthCheckResult {
  engine: 'Turso (libSQL)';
  role: 'primary';
  configured: boolean;
  mode: TursoUrlMode | 'unset' | 'invalid';
  targetHost: string | null;
  connected: boolean;
  healthy: boolean;
  latencyMs: number | null;
  queryCheckPassed: boolean;
  foreignKeysEnabled: boolean;
  transactionCheckPassed: boolean;
  foundationSchemaReady: boolean;
  existingFoundationTables: string[];
  missingFoundationTables: string[];
  schemaReady: boolean;
  schemaVersion: number | null;
  expectedSchemaVersion: number;
  schemaStatus: string | null;
  existingSchemaTablesCount: number;
  expectedSchemaTablesCount: number;
  existingSchemaIndexesCount: number;
  expectedSchemaIndexesCount: number;
  detail: string;
}

/**
 * Runs a non-destructive Turso / libSQL compatibility & health check.
 *
 * Security & Separation Guarantees:
 * - Never exposes `TURSO_DATABASE_URL` or `TURSO_AUTH_TOKEN`.
 * - Reports missing Turso credentials explicitly (`configured: false`) without silent fallback.
 * - Transaction verification runs `BEGIN IMMEDIATE` -> read check -> `ROLLBACK`
 *   so zero rows or DDL are mutated during passive health checks unless `ensureSchema: true`.
 */
export async function checkTursoHealth(options?: {
  clientOverride?: Client;
  modeOverride?: TursoUrlMode;
  ensureSchema?: boolean;
}): Promise<TursoHealthCheckResult> {
  const status = getTursoConfigStatus();

  if (!options?.clientOverride && !status.configured) {
    return {
      engine: 'Turso (libSQL)',
      role: 'primary',
      configured: false,
      mode: status.mode,
      targetHost: status.targetHost,
      connected: false,
      healthy: false,
      latencyMs: null,
      queryCheckPassed: false,
      foreignKeysEnabled: false,
      transactionCheckPassed: false,
      foundationSchemaReady: false,
      existingFoundationTables: [],
      missingFoundationTables: [
        'sequence_counters',
        'distributed_lock_leases',
        'migration_metadata',
        'maintenance_job_runs',
      ],
      schemaReady: false,
      schemaVersion: null,
      expectedSchemaVersion: EXPECTED_SCHEMA_VERSION,
      schemaStatus: null,
      existingSchemaTablesCount: 0,
      expectedSchemaTablesCount: ALL_EXPECTED_SCHEMA_TABLES.length,
      existingSchemaIndexesCount: 0,
      expectedSchemaIndexesCount: ALL_EXPECTED_SCHEMA_INDEXES.length,
      detail:
        status.error ||
        'Turso credentials are not configured (TURSO_DATABASE_URL / TURSO_AUTH_TOKEN missing).',
    };
  }

  const startedAt = Date.now();
  let queryCheckPassed = false;
  let foreignKeysEnabled = false;
  let transactionCheckPassed = false;
  let foundationSchemaReady = false;
  let existingFoundationTables: string[] = [];
  let missingFoundationTables: string[] = [];
  let schemaReady = false;
  let schemaVersion: number | null = null;
  let schemaStatus: string | null = null;
  let existingSchemaTablesCount = 0;
  let expectedSchemaTablesCount = ALL_EXPECTED_SCHEMA_TABLES.length;
  let existingSchemaIndexesCount = 0;
  let expectedSchemaIndexesCount = ALL_EXPECTED_SCHEMA_INDEXES.length;

  try {
    const client = options?.clientOverride ?? getTursoClient();
    const effectiveMode =
      options?.modeOverride ??
      (status.configured ? (status.mode as TursoUrlMode) : 'local_file');

    await configureTursoClientPragmas(client, effectiveMode);

    if (options?.ensureSchema) {
      await initializeTursoFoundationSchema(client);
    }

    // 1. Simple query connectivity check
    const pingRes = await client.execute('SELECT 1 AS ok');
    const pingVal = Number((pingRes.rows[0] as Record<string, unknown> | undefined)?.ok ?? 0);
    queryCheckPassed = pingVal === 1;

    // 2. Foundation schema & PRAGMA foreign_keys inspection
    const schemaInfo = await inspectTursoFoundationSchema(client);
    foreignKeysEnabled = schemaInfo.foreignKeysEnabled;
    foundationSchemaReady = schemaInfo.allReady;
    existingFoundationTables = schemaInfo.existingTables;
    missingFoundationTables = schemaInfo.missingTables;

    // 3. Lightweight versioned schema readiness check (zero DDL)
    const readiness = await checkTursoSchemaReadiness(client, { includeMissingDetails: false });
    schemaReady = readiness.ready;
    schemaVersion = readiness.recordedVersion;
    schemaStatus = readiness.recordedStatus;
    existingSchemaTablesCount = readiness.existingTablesCount;
    expectedSchemaTablesCount = readiness.expectedTablesCount;
    existingSchemaIndexesCount = readiness.existingIndexesCount;
    expectedSchemaIndexesCount = readiness.expectedIndexesCount;

    // 4. Non-destructive BEGIN IMMEDIATE write-tx readiness check (rolled back immediately)
    const tx = await client.transaction('write');
    try {
      const txRes = await tx.execute(
        "SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table'"
      );
      transactionCheckPassed = txRes.rows.length === 1;
      await tx.rollback();
    } finally {
      try {
        tx.close();
      } catch {
        // ignore close errors
      }
    }

    const latencyMs = Math.max(1, Date.now() - startedAt);
    const healthy = queryCheckPassed && foreignKeysEnabled && transactionCheckPassed;

    const detail = healthy
      ? schemaReady
        ? `Connected, foreign_keys=ON, write-transaction verified, and schema v${schemaVersion} ready.`
        : foundationSchemaReady
          ? readiness.reason ||
            'Connected and foundation tables ready; full business schema migration required.'
          : `Connected and transaction verified; missing foundation table(s): ${missingFoundationTables.join(', ')}.`
      : 'Connected to Turso, but one or more compatibility checks did not pass.';

    return {
      engine: 'Turso (libSQL)',
      role: 'primary',
      configured: true,
      mode: effectiveMode,
      targetHost: status.targetHost || (options?.clientOverride ? 'isolated-client' : null),
      connected: true,
      healthy,
      latencyMs,
      queryCheckPassed,
      foreignKeysEnabled,
      transactionCheckPassed,
      foundationSchemaReady,
      existingFoundationTables,
      missingFoundationTables,
      schemaReady,
      schemaVersion,
      expectedSchemaVersion: EXPECTED_SCHEMA_VERSION,
      schemaStatus,
      existingSchemaTablesCount,
      expectedSchemaTablesCount,
      existingSchemaIndexesCount,
      expectedSchemaIndexesCount,
      detail,
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const msg = err instanceof Error ? err.message : 'Unknown Turso connectivity error';
    return {
      engine: 'Turso (libSQL)',
      role: 'primary',
      configured: true,
      mode: status.mode === 'unset' ? 'local_file' : status.mode,
      targetHost: status.targetHost,
      connected: false,
      healthy: false,
      latencyMs,
      queryCheckPassed,
      foreignKeysEnabled,
      transactionCheckPassed,
      foundationSchemaReady,
      existingFoundationTables,
      missingFoundationTables,
      schemaReady,
      schemaVersion,
      expectedSchemaVersion: EXPECTED_SCHEMA_VERSION,
      schemaStatus,
      existingSchemaTablesCount,
      expectedSchemaTablesCount,
      existingSchemaIndexesCount,
      expectedSchemaIndexesCount,
      detail: `Turso target check failed: ${msg.slice(0, 200)}`,
    };
  }
}
