import type { Client } from '@libsql/client';
import {
  ALL_EXPECTED_SCHEMA_INDEXES,
  ALL_EXPECTED_SCHEMA_TABLES,
  EXPECTED_SCHEMA_DDL_CHECKSUM,
  EXPECTED_SCHEMA_VERSION,
  EXPECTED_SCHEMA_VERSION_KEY,
  SCHEMA_MIGRATION_BATCH_KEY,
  TursoSchemaInitializationError,
  executeBatchedDdl,
  inspectTursoCompleteSchema,
  recordSchemaVersionVerified,
  type TursoCompleteSchemaInspection,
} from './sqlite-init.ts';
import { SQLITE_BUSINESS_DDL_STATEMENTS } from './sqlite-ddl.ts';
import {
  TURSO_FOUNDATION_DDL_STATEMENTS,
  nowUtcIso,
} from './turso-schema.ts';
import { withLockLease, type DistributedLockLease } from '../server/lib/turso/primitives.ts';
import {
  withSqliteBusyRetry,
  withTursoImmediateTransaction,
} from '../server/lib/turso/transactions.ts';

/**
 * VelaCore Versioned Turso Schema Lifecycle & Lightweight Readiness Check
 *
 * Guarantees:
 * - Zero DDL statements run during serverless cold-start readiness checks (`checkTursoSchemaReadiness`).
 * - Deployment-time migrations (`runTursoSchemaMigrations`) are versioned, idempotent,
 *   checksum-verified, non-destructive, and serialized across concurrent deployers via
 *   `distributed_lock_leases` (`schema_migration:velacore_schema`).
 */

export interface TursoSchemaMigrationDefinition {
  version: number;
  versionKey: string;
  description: string;
  ddlStatements: readonly string[];
  expectedTables: readonly string[];
  expectedIndexes: readonly string[];
  checksumSha256: string;
}

export const TURSO_SCHEMA_MIGRATIONS: readonly TursoSchemaMigrationDefinition[] = [
  {
    version: EXPECTED_SCHEMA_VERSION,
    versionKey: EXPECTED_SCHEMA_VERSION_KEY,
    description: `Complete VelaCore Turso schema (${ALL_EXPECTED_SCHEMA_TABLES.length} tables, ${ALL_EXPECTED_SCHEMA_INDEXES.length} indexes)`,
    ddlStatements: [...TURSO_FOUNDATION_DDL_STATEMENTS, ...SQLITE_BUSINESS_DDL_STATEMENTS],
    expectedTables: ALL_EXPECTED_SCHEMA_TABLES,
    expectedIndexes: ALL_EXPECTED_SCHEMA_INDEXES,
    checksumSha256: EXPECTED_SCHEMA_DDL_CHECKSUM,
  },
];

export const SCHEMA_MIGRATION_LOCK_KEY = 'schema_migration:velacore_schema';

function quoteSqlLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

const EXPECTED_TABLES_SQL_LIST = ALL_EXPECTED_SCHEMA_TABLES.map(quoteSqlLiteral).join(', ');
const EXPECTED_INDEXES_SQL_LIST = ALL_EXPECTED_SCHEMA_INDEXES.map(quoteSqlLiteral).join(', ');

const SQLITE_MASTER_READINESS_SQL = `
  SELECT
    COALESCE(SUM(CASE WHEN type = 'table' AND name IN (${EXPECTED_TABLES_SQL_LIST}) THEN 1 ELSE 0 END), 0) AS table_count,
    COALESCE(SUM(CASE WHEN type = 'index' AND name IN (${EXPECTED_INDEXES_SQL_LIST}) THEN 1 ELSE 0 END), 0) AS index_count,
    COALESCE(MAX(CASE WHEN type = 'table' AND name = 'migration_metadata' THEN 1 ELSE 0 END), 0) AS has_migration_meta
  FROM sqlite_master
  WHERE type IN ('table', 'index') AND name NOT LIKE 'sqlite_%'
`.trim();

// Minimal foundation statements required to acquire distributed locks and track migration versions
const MIGRATION_LOCK_AND_META_BOOTSTRAP_DDL: readonly string[] = [
  ...TURSO_FOUNDATION_DDL_STATEMENTS.slice(3, 9), // distributed_lock_leases (3) + migration_metadata (3)
];

export class TursoMigrationLockError extends Error {
  readonly code = 'TURSO_MIGRATION_LOCKED' as const;
  readonly lockKey: string;
  readonly expiresAt: string | null;

  constructor(lockKey: string, expiresAt: string | null, message?: string) {
    super(
      message ||
        `Another schema migration currently holds lock "${lockKey}"${expiresAt ? ` (expires at ${expiresAt})` : ''}. Retry once the active deployment completes.`
    );
    this.name = 'TursoMigrationLockError';
    this.lockKey = lockKey;
    this.expiresAt = expiresAt;
  }
}

export interface TursoSchemaReadiness {
  ready: boolean;
  checkedAt: string;
  foreignKeysEnabled: boolean;
  expectedVersion: number;
  expectedVersionKey: string;
  recordedVersion: number | null;
  recordedStatus: string | null;
  checksumVerified: boolean;
  checksumMatched: boolean;
  expectedTablesCount: number;
  existingTablesCount: number;
  expectedIndexesCount: number;
  existingIndexesCount: number;
  tablesReady: boolean;
  indexesReady: boolean;
  versionVerified: boolean;
  missingTables: string[];
  missingIndexes: string[];
  reason: string | null;
}

/**
 * Lightweight read-only schema readiness check for serverless cold starts.
 * Executes 2–3 read queries (0 DDL, 0 writes) to verify:
 * 1. `PRAGMA foreign_keys = ON`
 * 2. Exact presence of all expected tables and indexes (ALL_EXPECTED_SCHEMA_TABLES / ALL_EXPECTED_SCHEMA_INDEXES)
 * 3. Applied, checksum-verified expected schema version row in `migration_metadata`
 */
export async function checkTursoSchemaReadiness(
  client: Client,
  options?: { includeMissingDetails?: boolean }
): Promise<TursoSchemaReadiness> {
  const checkedAt = nowUtcIso();
  const expectedTablesCount = ALL_EXPECTED_SCHEMA_TABLES.length;
  const expectedIndexesCount = ALL_EXPECTED_SCHEMA_INDEXES.length;

  const fkRes = await client.execute('PRAGMA foreign_keys');
  const foreignKeysEnabled =
    Number((fkRes.rows[0] as Record<string, unknown> | undefined)?.foreign_keys ?? 0) === 1;

  const masterRes = await client.execute(SQLITE_MASTER_READINESS_SQL);
  const masterRow = (masterRes.rows[0] ?? {}) as Record<string, unknown>;
  const existingTablesCount = Number(masterRow.table_count ?? 0);
  const existingIndexesCount = Number(masterRow.index_count ?? 0);
  const hasMigrationMeta = Number(masterRow.has_migration_meta ?? 0) === 1;

  let recordedVersion: number | null = null;
  let recordedStatus: string | null = null;
  let checksumVerified = false;
  let checksumMatched = false;

  if (hasMigrationMeta) {
    const versionRes = await client.execute({
      sql: `
        SELECT dependency_order, status, target_checksum_sha256, checksum_verified
        FROM migration_metadata
        WHERE migration_batch_key = ? AND table_name = ?
        LIMIT 1
      `,
      args: [SCHEMA_MIGRATION_BATCH_KEY, EXPECTED_SCHEMA_VERSION_KEY],
    });
    const versionRow = versionRes.rows[0] as Record<string, unknown> | undefined;
    if (versionRow) {
      recordedVersion = Number(versionRow.dependency_order ?? 0);
      recordedStatus = versionRow.status ? String(versionRow.status) : null;
      checksumVerified = Number(versionRow.checksum_verified ?? 0) === 1;
      checksumMatched =
        String(versionRow.target_checksum_sha256 || '') === EXPECTED_SCHEMA_DDL_CHECKSUM;
    }
  }

  const tablesReady = existingTablesCount === expectedTablesCount;
  const indexesReady = existingIndexesCount === expectedIndexesCount;
  const versionVerified =
    recordedVersion === EXPECTED_SCHEMA_VERSION &&
    recordedStatus === 'verified' &&
    checksumVerified &&
    checksumMatched;

  let missingTables: string[] = [];
  let missingIndexes: string[] = [];

  if (options?.includeMissingDetails !== false && (!tablesReady || !indexesReady)) {
    if (existingTablesCount === 0 && existingIndexesCount === 0) {
      missingTables = [...ALL_EXPECTED_SCHEMA_TABLES];
      missingIndexes = [...ALL_EXPECTED_SCHEMA_INDEXES];
    } else {
      const detailRes = await client.execute(
        "SELECT type, name FROM sqlite_master WHERE type IN ('table', 'index') AND name NOT LIKE 'sqlite_%'"
      );
      const foundTables = new Set<string>();
      const foundIndexes = new Set<string>();
      for (const row of detailRes.rows) {
        const rec = row as Record<string, unknown>;
        const name = String(rec.name || '');
        if (!name) continue;
        if (rec.type === 'table') foundTables.add(name);
        else if (rec.type === 'index') foundIndexes.add(name);
      }
      missingTables = ALL_EXPECTED_SCHEMA_TABLES.filter((t) => !foundTables.has(t));
      missingIndexes = ALL_EXPECTED_SCHEMA_INDEXES.filter((idx) => !foundIndexes.has(idx));
    }
  }

  const reasons: string[] = [];
  if (!foreignKeysEnabled) {
    reasons.push('PRAGMA foreign_keys is OFF');
  }
  if (!tablesReady) {
    reasons.push(
      `missing ${expectedTablesCount - existingTablesCount} of ${expectedTablesCount} required tables${
        missingTables.length > 0 ? ` (${missingTables.slice(0, 6).join(', ')})` : ''
      }`
    );
  }
  if (!indexesReady) {
    reasons.push(
      `missing ${expectedIndexesCount - existingIndexesCount} of ${expectedIndexesCount} required indexes${
        missingIndexes.length > 0 ? ` (${missingIndexes.slice(0, 6).join(', ')})` : ''
      }`
    );
  }
  if (!versionVerified) {
    if (!hasMigrationMeta || recordedVersion === null) {
      reasons.push(
        `expected schema version ${EXPECTED_SCHEMA_VERSION_KEY} (v${EXPECTED_SCHEMA_VERSION}) is not recorded`
      );
    } else if (recordedStatus !== 'verified') {
      reasons.push(
        `schema version ${EXPECTED_SCHEMA_VERSION_KEY} status is "${recordedStatus ?? 'unknown'}" (expected "verified")`
      );
    } else if (!checksumVerified || !checksumMatched) {
      reasons.push(
        `schema version ${EXPECTED_SCHEMA_VERSION_KEY} checksum mismatch or unverified`
      );
    } else {
      reasons.push(
        `recorded schema version ${recordedVersion} does not match expected v${EXPECTED_SCHEMA_VERSION}`
      );
    }
  }

  const ready = foreignKeysEnabled && tablesReady && indexesReady && versionVerified;

  return {
    ready,
    checkedAt,
    foreignKeysEnabled,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    expectedVersionKey: EXPECTED_SCHEMA_VERSION_KEY,
    recordedVersion,
    recordedStatus,
    checksumVerified,
    checksumMatched,
    expectedTablesCount,
    existingTablesCount,
    expectedIndexesCount,
    existingIndexesCount,
    tablesReady,
    indexesReady,
    versionVerified,
    missingTables,
    missingIndexes,
    reason: ready
      ? null
      : `Turso database schema is not ready (${reasons.join('; ')}). Run \`npm run turso:migrate\` before starting or deploying the application.`,
  };
}

export interface RunTursoMigrationsOptions {
  holderLabel?: string;
  lockTtlMs?: number;
  waitForLockMs?: number;
  pollIntervalMs?: number;
  forceReapplyDdl?: boolean;
}

export interface RunTursoMigrationsResult {
  applied: boolean;
  noop: boolean;
  schemaVersion: number;
  versionKey: string;
  checksumSha256: string;
  lockKey: string;
  fencingToken: number;
  readiness: TursoSchemaReadiness;
  inspection?: TursoCompleteSchemaInspection;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function markMigrationVersionInProgress(client: Client, startedAt: string): Promise<void> {
  const now = nowUtcIso();
  await withTursoImmediateTransaction(
    client,
    async (tx) => {
      await tx.execute({
        sql: `
          INSERT INTO migration_metadata (
            migration_batch_key,
            table_name,
            dependency_order,
            status,
            source_row_count,
            migrated_row_count,
            batch_size,
            attempt_count,
            target_checksum_sha256,
            checksum_verified,
            last_error,
            started_at,
            completed_at,
            updated_at
          )
          VALUES (?, ?, ?, 'in_progress', ?, 0, 1, 1, ?, 0, NULL, ?, NULL, ?)
          ON CONFLICT(migration_batch_key, table_name) DO UPDATE SET
            dependency_order = excluded.dependency_order,
            status = 'in_progress',
            attempt_count = migration_metadata.attempt_count + 1,
            checksum_verified = 0,
            last_error = NULL,
            started_at = excluded.started_at,
            updated_at = excluded.updated_at
        `,
        args: [
          SCHEMA_MIGRATION_BATCH_KEY,
          EXPECTED_SCHEMA_VERSION_KEY,
          EXPECTED_SCHEMA_VERSION,
          ALL_EXPECTED_SCHEMA_TABLES.length,
          EXPECTED_SCHEMA_DDL_CHECKSUM,
          startedAt,
          now,
        ],
      });
    },
    { operationName: 'mark_schema_migration_in_progress' }
  );
}

async function markMigrationVersionFailed(client: Client, errorMessage: string): Promise<void> {
  const now = nowUtcIso();
  await withTursoImmediateTransaction(
    client,
    async (tx) => {
      await tx.execute({
        sql: `
          UPDATE migration_metadata
          SET status = 'failed',
              checksum_verified = 0,
              last_error = ?,
              updated_at = ?
          WHERE migration_batch_key = ? AND table_name = ?
        `,
        args: [
          errorMessage.slice(0, 1000),
          now,
          SCHEMA_MIGRATION_BATCH_KEY,
          EXPECTED_SCHEMA_VERSION_KEY,
        ],
      });
    },
    { operationName: 'mark_schema_migration_failed' }
  ).catch(() => {});
}

/**
 * Safe, idempotent, lock-protected deployment-time schema migration command.
 *
 * - Enables `PRAGMA foreign_keys = ON`
 * - Ensures lock + migration tracking tables exist without touching business tables/data
 * - Acquires a distributed lease on `schema_migration:velacore_schema` (prevents concurrent
 *   deployment processes from applying conflicting migrations)
 * - Short-circuits cleanly (`noop: true`) if the expected version + tables + indexes + checksum
 *   are already verified
 * - Otherwise applies non-destructive `CREATE ... IF NOT EXISTS` DDL batches, verifies all
 *   expected tables and indexes, and stamps the current schema version key as `verified`
 */
export async function runTursoSchemaMigrations(
  client: Client,
  options: RunTursoMigrationsOptions = {}
): Promise<RunTursoMigrationsResult> {
  const lockTtlMs = options.lockTtlMs ?? 120_000;
  const waitForLockMs = Math.max(0, options.waitForLockMs ?? 15_000);
  const pollIntervalMs = Math.max(25, Math.min(2_000, options.pollIntervalMs ?? 200));
  const holderLabel = options.holderLabel ?? `velacore-migrate:${process.pid}`;

  await client.execute('PRAGMA foreign_keys = ON');

  // Ensure distributed_lock_leases & migration_metadata exist idempotently before acquiring lease
  await withSqliteBusyRetry(
    async () => {
      await client.batch([...MIGRATION_LOCK_AND_META_BOOTSTRAP_DDL], 'write');
    },
    { operationName: 'bootstrap_migration_lock_tables', maxAttempts: 6 }
  );

  const deadline = Date.now() + waitForLockMs;
  let lastExpiresAt: string | null = null;

  while (true) {
    let capturedLease: DistributedLockLease | null = null;

    const leaseRes = await withLockLease(
      client,
      {
        lockKey: SCHEMA_MIGRATION_LOCK_KEY,
        ttlMs: lockTtlMs,
        holderLabel,
      },
      async (lease) => {
        capturedLease = lease;
        const preCheck = await checkTursoSchemaReadiness(client, {
          includeMissingDetails: false,
        });

        if (preCheck.ready && !options.forceReapplyDdl) {
          return {
            applied: false,
            noop: true,
            schemaVersion: EXPECTED_SCHEMA_VERSION,
            versionKey: EXPECTED_SCHEMA_VERSION_KEY,
            checksumSha256: EXPECTED_SCHEMA_DDL_CHECKSUM,
            lockKey: SCHEMA_MIGRATION_LOCK_KEY,
            fencingToken: lease.fencingToken,
            readiness: preCheck,
          } satisfies RunTursoMigrationsResult;
        }

        const startedAt = nowUtcIso();
        await markMigrationVersionInProgress(client, startedAt);

        try {
          if (!preCheck.tablesReady || !preCheck.indexesReady || options.forceReapplyDdl) {
            await withSqliteBusyRetry(
              async () => {
                await executeBatchedDdl(client, TURSO_FOUNDATION_DDL_STATEMENTS);
                await executeBatchedDdl(client, SQLITE_BUSINESS_DDL_STATEMENTS);
              },
              { operationName: 'apply_velacore_schema_ddl', maxAttempts: 6 }
            );
          }

          const inspection = await inspectTursoCompleteSchema(client);
          if (!inspection.allReady) {
            throw new TursoSchemaInitializationError(
              'TURSO_SCHEMA_INCOMPLETE',
              `Schema migration incomplete after DDL execution. foreignKeysEnabled=${inspection.foreignKeysEnabled}, missingFoundationTables=${inspection.missingFoundationTables.join(',') || 'none'}, missingBusinessTables=${inspection.missingBusinessTables.join(',') || 'none'}, missingFoundationIndexes=${inspection.missingFoundationIndexes.join(',') || 'none'}, missingBusinessIndexes=${inspection.missingBusinessIndexes.join(',') || 'none'}`,
              { ...inspection }
            );
          }

          await withTursoImmediateTransaction(
            client,
            async (tx) => {
              await recordSchemaVersionVerified(tx, {
                attemptIncrement: 0,
                startedAt,
              });
            },
            { operationName: 'record_schema_version_verified' }
          );

          const postCheck = await checkTursoSchemaReadiness(client);
          if (!postCheck.ready) {
            throw new TursoSchemaInitializationError(
              'TURSO_SCHEMA_INCOMPLETE',
              postCheck.reason || 'Schema readiness check failed after applying migration.',
              { ...postCheck }
            );
          }

          return {
            applied: true,
            noop: false,
            schemaVersion: EXPECTED_SCHEMA_VERSION,
            versionKey: EXPECTED_SCHEMA_VERSION_KEY,
            checksumSha256: EXPECTED_SCHEMA_DDL_CHECKSUM,
            lockKey: SCHEMA_MIGRATION_LOCK_KEY,
            fencingToken: lease.fencingToken,
            readiness: postCheck,
            inspection,
          } satisfies RunTursoMigrationsResult;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await markMigrationVersionFailed(client, msg);
          throw err;
        }
      }
    );

    if (leaseRes.acquired) {
      return leaseRes.result;
    }

    lastExpiresAt = leaseRes.expiresAt;
    if (Date.now() >= deadline) {
      throw new TursoMigrationLockError(
        SCHEMA_MIGRATION_LOCK_KEY,
        lastExpiresAt ?? (capturedLease as DistributedLockLease | null)?.expiresAt ?? null
      );
    }

    await sleep(Math.min(pollIntervalMs, Math.max(10, deadline - Date.now())));
  }
}
