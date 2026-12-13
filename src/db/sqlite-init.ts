import crypto from 'node:crypto';
import type { Client, Transaction } from '@libsql/client';
import {
  SQLITE_BUSINESS_DDL_STATEMENTS,
  SQLITE_EXPECTED_BUSINESS_INDEXES,
} from './sqlite-ddl.ts';
import { SQLITE_BUSINESS_TABLE_NAMES } from './sqlite-schema.ts';
import {
  TURSO_FOUNDATION_DDL_STATEMENTS,
  TURSO_FOUNDATION_TABLES,
  initializeTursoFoundationSchema,
  inspectTursoFoundationSchema,
  nowUtcIso,
} from './turso-schema.ts';

export const TURSO_EXPECTED_FOUNDATION_INDEXES = [
  'sequence_counters_name_uidx',
  'sequence_counters_prefix_scope_idx',
  'distributed_lock_leases_key_uidx',
  'distributed_lock_leases_expires_idx',
  'migration_metadata_batch_table_uidx',
  'migration_metadata_status_order_idx',
  'maintenance_job_runs_run_key_uidx',
  'maintenance_job_runs_job_status_idx',
] as const;

export const SCHEMA_MIGRATION_BATCH_KEY = 'velacore_schema';
export const EXPECTED_SCHEMA_VERSION = 2;
export const EXPECTED_SCHEMA_VERSION_KEY = 'v002_perf_indexes';

export const ALL_EXPECTED_SCHEMA_TABLES: readonly string[] = [
  ...TURSO_FOUNDATION_TABLES,
  ...SQLITE_BUSINESS_TABLE_NAMES,
];

export const ALL_EXPECTED_SCHEMA_INDEXES: readonly string[] = [
  ...TURSO_EXPECTED_FOUNDATION_INDEXES,
  ...SQLITE_EXPECTED_BUSINESS_INDEXES,
];

export const EXPECTED_SCHEMA_DDL_CHECKSUM = crypto
  .createHash('sha256')
  .update([...TURSO_FOUNDATION_DDL_STATEMENTS, ...SQLITE_BUSINESS_DDL_STATEMENTS].join('\n;\n'))
  .digest('hex');

const DDL_BATCH_CHUNK_SIZE = 75;

export async function executeBatchedDdl(
  client: Client,
  statements: readonly string[]
): Promise<void> {
  for (let i = 0; i < statements.length; i += DDL_BATCH_CHUNK_SIZE) {
    const chunk = statements.slice(i, i + DDL_BATCH_CHUNK_SIZE);
    if (chunk.length > 0) {
      await client.batch([...chunk], 'write');
    }
  }
}

export async function recordSchemaVersionVerified(
  executor: Pick<Client, 'execute'> | Pick<Transaction, 'execute'>,
  options?: { attemptIncrement?: number; startedAt?: string }
): Promise<void> {
  const now = nowUtcIso();
  const startedAt = options?.startedAt ?? now;
  const inc = Math.max(0, Math.floor(options?.attemptIncrement ?? 1));

  await executor.execute({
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
      VALUES (?, ?, ?, 'verified', ?, ?, 1, ?, ?, 1, NULL, ?, ?, ?)
      ON CONFLICT(migration_batch_key, table_name) DO UPDATE SET
        dependency_order = excluded.dependency_order,
        status = 'verified',
        source_row_count = excluded.source_row_count,
        migrated_row_count = excluded.migrated_row_count,
        attempt_count = migration_metadata.attempt_count + ?,
        target_checksum_sha256 = excluded.target_checksum_sha256,
        checksum_verified = 1,
        last_error = NULL,
        started_at = COALESCE(migration_metadata.started_at, excluded.started_at),
        completed_at = excluded.completed_at,
        updated_at = excluded.updated_at
    `,
    args: [
      SCHEMA_MIGRATION_BATCH_KEY,
      EXPECTED_SCHEMA_VERSION_KEY,
      EXPECTED_SCHEMA_VERSION,
      ALL_EXPECTED_SCHEMA_TABLES.length,
      ALL_EXPECTED_SCHEMA_TABLES.length,
      inc,
      EXPECTED_SCHEMA_DDL_CHECKSUM,
      startedAt,
      now,
      now,
      inc,
    ],
  });
}

export class TursoSchemaInitializationError extends Error {
  readonly code: 'TURSO_SCHEMA_INCOMPLETE' | 'TURSO_DATABASE_NOT_EMPTY';
  readonly details: Record<string, unknown>;

  constructor(
    code: 'TURSO_SCHEMA_INCOMPLETE' | 'TURSO_DATABASE_NOT_EMPTY',
    message: string,
    details: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = 'TursoSchemaInitializationError';
    this.code = code;
    this.details = details;
  }
}

export interface TursoCompleteSchemaInspection {
  foreignKeysEnabled: boolean;
  foundationReady: boolean;
  businessReady: boolean;
  allReady: boolean;
  totalFoundationTables: number;
  totalBusinessTables: number;
  existingFoundationTables: string[];
  missingFoundationTables: string[];
  existingBusinessTables: string[];
  missingBusinessTables: string[];
  existingBusinessIndexesCount: number;
  expectedBusinessIndexesCount: number;
  missingBusinessIndexes: string[];
  missingFoundationIndexes: string[];
}

function quoteSqliteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

/**
 * Inspects both Phase B foundation tables (4) and Phase C business tables (48),
 * plus expected indexes and `PRAGMA foreign_keys = ON`.
 */
export async function inspectTursoCompleteSchema(
  client: Client
): Promise<TursoCompleteSchemaInspection> {
  const foundation = await inspectTursoFoundationSchema(client);

  const tablesRes = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
  );
  const existingTableSet = new Set(
    tablesRes.rows
      .map((r) => String((r as Record<string, unknown>).name || ''))
      .filter(Boolean)
  );

  const indexesRes = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'"
  );
  const existingIndexSet = new Set(
    indexesRes.rows
      .map((r) => String((r as Record<string, unknown>).name || ''))
      .filter(Boolean)
  );

  const existingBusinessTables = SQLITE_BUSINESS_TABLE_NAMES.filter((t) =>
    existingTableSet.has(t)
  );
  const missingBusinessTables = SQLITE_BUSINESS_TABLE_NAMES.filter(
    (t) => !existingTableSet.has(t)
  );

  const missingBusinessIndexes = SQLITE_EXPECTED_BUSINESS_INDEXES.filter(
    (idx) => !existingIndexSet.has(idx)
  );
  const missingFoundationIndexes = TURSO_EXPECTED_FOUNDATION_INDEXES.filter(
    (idx) => !existingIndexSet.has(idx)
  );

  const businessReady =
    foundation.foreignKeysEnabled &&
    missingBusinessTables.length === 0 &&
    missingBusinessIndexes.length === 0;

  const foundationReady =
    foundation.allReady && missingFoundationIndexes.length === 0;

  return {
    foreignKeysEnabled: foundation.foreignKeysEnabled,
    foundationReady,
    businessReady,
    allReady: foundationReady && businessReady,
    totalFoundationTables: TURSO_FOUNDATION_TABLES.length,
    totalBusinessTables: SQLITE_BUSINESS_TABLE_NAMES.length,
    existingFoundationTables: foundation.existingTables,
    missingFoundationTables: foundation.missingTables,
    existingBusinessTables,
    missingBusinessTables,
    existingBusinessIndexesCount:
      SQLITE_EXPECTED_BUSINESS_INDEXES.length - missingBusinessIndexes.length,
    expectedBusinessIndexesCount: SQLITE_EXPECTED_BUSINESS_INDEXES.length,
    missingBusinessIndexes,
    missingFoundationIndexes,
  };
}

/**
 * Idempotently initializes all 48 VelaCore business tables and their indexes.
 * Non-destructive: uses `CREATE TABLE IF NOT EXISTS` and `CREATE [UNIQUE] INDEX IF NOT EXISTS`.
 */
export async function initializeTursoBusinessSchema(
  client: Client
): Promise<TursoCompleteSchemaInspection> {
  await client.execute('PRAGMA foreign_keys = ON');
  await executeBatchedDdl(client, SQLITE_BUSINESS_DDL_STATEMENTS);

  const inspection = await inspectTursoCompleteSchema(client);
  if (!inspection.businessReady) {
    throw new TursoSchemaInitializationError(
      'TURSO_SCHEMA_INCOMPLETE',
      `Turso business schema initialization incomplete. foreignKeysEnabled=${inspection.foreignKeysEnabled}, missingTables=${inspection.missingBusinessTables.join(',') || 'none'}, missingIndexes=${inspection.missingBusinessIndexes.join(',') || 'none'}`,
      {
        foreignKeysEnabled: inspection.foreignKeysEnabled,
        missingBusinessTables: inspection.missingBusinessTables,
        missingBusinessIndexes: inspection.missingBusinessIndexes,
      }
    );
  }

  return inspection;
}

/**
 * Idempotently initializes the complete Turso schema:
 * - Foundation tables (4)
 * - Business tables (48)
 * - All constraints, foreign keys, unique indexes, and secondary indexes
 * - Records verified schema version in `migration_metadata`
 *
 * Non-destructive and safe across repeated invocations.
 */
export async function initializeTursoCompleteSchema(
  client: Client
): Promise<TursoCompleteSchemaInspection> {
  await initializeTursoFoundationSchema(client);
  const inspection = await initializeTursoBusinessSchema(client);

  if (!inspection.allReady) {
    throw new TursoSchemaInitializationError(
      'TURSO_SCHEMA_INCOMPLETE',
      `Complete Turso schema initialization incomplete. missingFoundationTables=${inspection.missingFoundationTables.join(',') || 'none'}, missingBusinessTables=${inspection.missingBusinessTables.join(',') || 'none'}, missingFoundationIndexes=${inspection.missingFoundationIndexes.join(',') || 'none'}, missingBusinessIndexes=${inspection.missingBusinessIndexes.join(',') || 'none'}`,
      { ...inspection }
    );
  }

  await recordSchemaVersionVerified(client);
  return inspection;
}

/**
 * Explicitly initializes a clean Turso database with the complete VelaCore schema.
 *
 * By default (`requireNoBusinessData: true`), inspects existing business tables first
 * and refuses if any business rows already exist so a populated database is never
 * assumed to be clean or silently altered destructively.
 */
export async function provisionCleanTursoDatabase(
  client: Client,
  options: {
    requireNoBusinessData?: boolean;
  } = {}
): Promise<{
  inspection: TursoCompleteSchemaInspection;
  nonEmptyBusinessTables: Array<{ tableName: string; rowCount: number }>;
}> {
  const requireNoBusinessData = options.requireNoBusinessData ?? true;

  const preInspection = await inspectTursoCompleteSchema(client);
  const nonEmptyBusinessTables: Array<{ tableName: string; rowCount: number }> = [];

  for (const tableName of preInspection.existingBusinessTables) {
    const countRes = await client.execute(
      `SELECT COUNT(*) AS cnt FROM ${quoteSqliteIdentifier(tableName)}`
    );
    const rowCount = Number((countRes.rows[0] as Record<string, unknown> | undefined)?.cnt ?? 0);
    if (rowCount > 0) {
      nonEmptyBusinessTables.push({ tableName, rowCount });
    }
  }

  if (requireNoBusinessData && nonEmptyBusinessTables.length > 0) {
    throw new TursoSchemaInitializationError(
      'TURSO_DATABASE_NOT_EMPTY',
      `Refusing clean Turso provisioning: ${nonEmptyBusinessTables.length} business table(s) already contain rows (${nonEmptyBusinessTables
        .slice(0, 5)
        .map((t) => `${t.tableName}:${t.rowCount}`)
        .join(', ')}).`,
      { nonEmptyBusinessTables }
    );
  }

  const inspection = await initializeTursoCompleteSchema(client);
  return {
    inspection,
    nonEmptyBusinessTables,
  };
}
