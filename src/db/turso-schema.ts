import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import type { Client } from '@libsql/client';

/**
 * VelaCore — Turso / libSQL Foundation Infrastructure Schema
 *
 * Defines Turso infrastructure tables (`sequence_counters`,
 * `distributed_lock_leases`, `migration_metadata`, `maintenance_job_runs`)
 * paired with the 48 operational business tables in `src/db/sqlite-schema.ts`.
 */

export function nowUtcIso(): string {
  return new Date().toISOString();
}

// 1. Atomic Sequence Counters (serialized document & entity code generation)
export const sequenceCounters = sqliteTable(
  'sequence_counters',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sequenceName: text('sequence_name').notNull(),
    prefix: text('prefix').notNull(),
    scopeKey: text('scope_key').notNull().default('global'),
    currentValue: integer('current_value').notNull().default(0),
    minSeedValue: integer('min_seed_value').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('sequence_counters_name_uidx').on(table.sequenceName),
    index('sequence_counters_prefix_scope_idx').on(table.prefix, table.scopeKey),
  ]
);

// 2. Distributed Lock Leases (cron, backup, and startup coordination locks)
export const distributedLockLeases = sqliteTable(
  'distributed_lock_leases',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    lockKey: text('lock_key').notNull(),
    ownerToken: text('owner_token').notNull(),
    holderLabel: text('holder_label'),
    fencingToken: integer('fencing_token').notNull().default(1),
    acquiredAtMs: integer('acquired_at_ms').notNull(),
    expiresAtMs: integer('expires_at_ms').notNull(),
    acquiredAt: text('acquired_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('distributed_lock_leases_key_uidx').on(table.lockKey),
    index('distributed_lock_leases_expires_idx').on(table.expiresAtMs),
  ]
);

// 3. Schema & Maintenance Run Tracking Metadata
export const migrationMetadata = sqliteTable(
  'migration_metadata',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    migrationBatchKey: text('migration_batch_key').notNull().default('pg_to_turso_v1'),
    tableName: text('table_name').notNull(),
    dependencyOrder: integer('dependency_order').notNull().default(0),
    status: text('status').notNull().default('pending'), // 'pending' | 'in_progress' | 'completed' | 'failed' | 'verified'
    sourceRowCount: integer('source_row_count'),
    migratedRowCount: integer('migrated_row_count').notNull().default(0),
    lastCursor: text('last_cursor'),
    batchSize: integer('batch_size').notNull().default(500),
    attemptCount: integer('attempt_count').notNull().default(0),
    sourceChecksumSha256: text('source_checksum_sha256'),
    targetChecksumSha256: text('target_checksum_sha256'),
    checksumVerified: integer('checksum_verified', { mode: 'boolean' }).notNull().default(false),
    lastError: text('last_error'),
    startedAt: text('started_at'),
    completedAt: text('completed_at'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('migration_metadata_batch_table_uidx').on(table.migrationBatchKey, table.tableName),
    index('migration_metadata_status_order_idx').on(
      table.migrationBatchKey,
      table.status,
      table.dependencyOrder
    ),
  ]
);

// 4. Explicit Maintenance Job Runs (tracks accounting backfill & future Phase C/D maintenance scripts)
export const maintenanceJobRuns = sqliteTable(
  'maintenance_job_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    jobName: text('job_name').notNull(),
    runKey: text('run_key').notNull(),
    status: text('status').notNull().default('running'), // 'running' | 'completed' | 'failed'
    triggeredBy: text('triggered_by').notNull(), // 'cli' | 'owner_api' | 'manual'
    actorUserId: integer('actor_user_id'),
    lastCursor: text('last_cursor'),
    processedCount: integer('processed_count').notNull().default(0),
    createdEntriesCount: integer('created_entries_count').notNull().default(0),
    summaryJson: text('summary_json'),
    errorMessage: text('error_message'),
    startedAt: text('started_at').notNull(),
    completedAt: text('completed_at'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('maintenance_job_runs_run_key_uidx').on(table.runKey),
    index('maintenance_job_runs_job_status_idx').on(table.jobName, table.status),
  ]
);

export const tursoFoundationSchema = {
  sequenceCounters,
  distributedLockLeases,
  migrationMetadata,
  maintenanceJobRuns,
};

export const TURSO_FOUNDATION_TABLES = [
  'sequence_counters',
  'distributed_lock_leases',
  'migration_metadata',
  'maintenance_job_runs',
] as const;

export const TURSO_FOUNDATION_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS sequence_counters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sequence_name TEXT NOT NULL,
    prefix TEXT NOT NULL,
    scope_key TEXT NOT NULL DEFAULT 'global',
    current_value INTEGER NOT NULL DEFAULT 0 CHECK (current_value >= 0),
    min_seed_value INTEGER NOT NULL DEFAULT 0 CHECK (min_seed_value >= 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS sequence_counters_name_uidx ON sequence_counters (sequence_name)`,
  `CREATE INDEX IF NOT EXISTS sequence_counters_prefix_scope_idx ON sequence_counters (prefix, scope_key)`,

  `CREATE TABLE IF NOT EXISTS distributed_lock_leases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lock_key TEXT NOT NULL,
    owner_token TEXT NOT NULL,
    holder_label TEXT,
    fencing_token INTEGER NOT NULL DEFAULT 1 CHECK (fencing_token >= 1),
    acquired_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL,
    acquired_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS distributed_lock_leases_key_uidx ON distributed_lock_leases (lock_key)`,
  `CREATE INDEX IF NOT EXISTS distributed_lock_leases_expires_idx ON distributed_lock_leases (expires_at_ms)`,

  `CREATE TABLE IF NOT EXISTS migration_metadata (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    migration_batch_key TEXT NOT NULL DEFAULT 'pg_to_turso_v1',
    table_name TEXT NOT NULL,
    dependency_order INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    source_row_count INTEGER,
    migrated_row_count INTEGER NOT NULL DEFAULT 0 CHECK (migrated_row_count >= 0),
    last_cursor TEXT,
    batch_size INTEGER NOT NULL DEFAULT 500 CHECK (batch_size > 0),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    source_checksum_sha256 TEXT,
    target_checksum_sha256 TEXT,
    checksum_verified INTEGER NOT NULL DEFAULT 0 CHECK (checksum_verified IN (0, 1)),
    last_error TEXT,
    started_at TEXT,
    completed_at TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS migration_metadata_batch_table_uidx ON migration_metadata (migration_batch_key, table_name)`,
  `CREATE INDEX IF NOT EXISTS migration_metadata_status_order_idx ON migration_metadata (migration_batch_key, status, dependency_order)`,

  `CREATE TABLE IF NOT EXISTS maintenance_job_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_name TEXT NOT NULL,
    run_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',
    triggered_by TEXT NOT NULL,
    actor_user_id INTEGER,
    last_cursor TEXT,
    processed_count INTEGER NOT NULL DEFAULT 0 CHECK (processed_count >= 0),
    created_entries_count INTEGER NOT NULL DEFAULT 0 CHECK (created_entries_count >= 0),
    summary_json TEXT,
    error_message TEXT,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS maintenance_job_runs_run_key_uidx ON maintenance_job_runs (run_key)`,
  `CREATE INDEX IF NOT EXISTS maintenance_job_runs_job_status_idx ON maintenance_job_runs (job_name, status)`,
];

/**
 * Idempotently initializes the Phase B foundation tables and enables SQLite foreign keys.
 * Safe to call repeatedly across startups, health checks, and isolated tests.
 */
export async function initializeTursoFoundationSchema(client: Client): Promise<void> {
  await client.execute('PRAGMA foreign_keys = ON');
  for (const stmt of TURSO_FOUNDATION_DDL_STATEMENTS) {
    await client.execute(stmt);
  }
}

export async function inspectTursoFoundationSchema(client: Client): Promise<{
  foreignKeysEnabled: boolean;
  existingTables: string[];
  missingTables: string[];
  allReady: boolean;
}> {
  const fkRes = await client.execute('PRAGMA foreign_keys');
  const fkVal = Number((fkRes.rows[0] as Record<string, unknown> | undefined)?.foreign_keys ?? 0);
  const foreignKeysEnabled = fkVal === 1;

  const tablesRes = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('sequence_counters', 'distributed_lock_leases', 'migration_metadata', 'maintenance_job_runs')"
  );
  const existingSet = new Set(
    tablesRes.rows
      .map((r) => String((r as Record<string, unknown>).name || ''))
      .filter(Boolean)
  );
  const existingTables = TURSO_FOUNDATION_TABLES.filter((t) => existingSet.has(t));
  const missingTables = TURSO_FOUNDATION_TABLES.filter((t) => !existingSet.has(t));

  return {
    foreignKeysEnabled,
    existingTables,
    missingTables,
    allReady: foreignKeysEnabled && missingTables.length === 0,
  };
}
