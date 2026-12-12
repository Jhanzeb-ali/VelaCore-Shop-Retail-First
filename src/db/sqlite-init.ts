import type { Client } from '@libsql/client';
import {
  SQLITE_BUSINESS_DDL_STATEMENTS,
  SQLITE_EXPECTED_BUSINESS_INDEXES,
} from './sqlite-ddl.ts';
import { SQLITE_BUSINESS_TABLE_NAMES } from './sqlite-schema.ts';
import {
  TURSO_FOUNDATION_TABLES,
  initializeTursoFoundationSchema,
  inspectTursoFoundationSchema,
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
  for (const statement of SQLITE_BUSINESS_DDL_STATEMENTS) {
    await client.execute(statement);
  }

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
 * - Phase B foundation tables (4)
 * - Phase C business tables (48)
 * - All constraints, foreign keys, unique indexes, and secondary indexes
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
