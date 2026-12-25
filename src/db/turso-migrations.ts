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
    description: `Complete VelaCore Multi-Shop Turso schema (${ALL_EXPECTED_SCHEMA_TABLES.length} tables, ${ALL_EXPECTED_SCHEMA_INDEXES.length} indexes)`,
    ddlStatements: [...TURSO_FOUNDATION_DDL_STATEMENTS, ...SQLITE_BUSINESS_DDL_STATEMENTS],
    expectedTables: ALL_EXPECTED_SCHEMA_TABLES,
    expectedIndexes: ALL_EXPECTED_SCHEMA_INDEXES,
    checksumSha256: EXPECTED_SCHEMA_DDL_CHECKSUM,
  },
];

export const SCHEMA_MIGRATION_LOCK_KEY = 'schema_migration:velacore_schema';

const REBUILD_FOR_SHOP_UNIQUE_TABLES = [
  'categories',
  'suppliers',
  'customers',
  'shop_settings',
  'products',
  'expense_categories',
  'shop_notification_settings',
] as const;

const LEGACY_GLOBAL_UNIQUE_INDEXES_BY_TABLE: Record<string, readonly string[]> = {
  categories: ['categories_name_unique', 'categories_slug_unique', 'categories_normalized_name_uidx'],
  suppliers: ['suppliers_code_uidx', 'suppliers_normalized_name_uidx'],
  customers: ['customers_code_uidx', 'customers_normalized_phone_uidx'],
  products: [
    'products_sku_unique',
    'products_barcode_unique',
    'products_normalized_sku_uidx',
    'products_normalized_barcode_uidx',
  ],
  expense_categories: ['expense_categories_normalized_name_unique'],
};

const ALTER_ADD_SHOP_ID_TABLES = [
  'inventory_balances',
  'product_price_history',
  'stock_purchases',
  'purchase_payments',
  'inventory_batches',
  'inventory_movements',
  'stock_counts',
  'orders',
  'returns',
  'refunds',
  'payments',
  'invoices',
  'payment_receipts',
  'expenses',
  'expense_payments',
  'journal_entries',
  'cash_account_movements',
] as const;

const NULLABLE_SHOP_ID_TABLES = ['uploaded_assets', 'audit_logs', 'notifications'] as const;

function quoteSqlIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function findCreateTableDdl(tableName: string): string {
  const prefix = `CREATE TABLE IF NOT EXISTS \`${tableName}\``;
  const stmt = SQLITE_BUSINESS_DDL_STATEMENTS.find((s) => s.startsWith(prefix));
  if (!stmt) {
    throw new Error(`Missing DDL statement for table "${tableName}" in SQLITE_BUSINESS_DDL_STATEMENTS.`);
  }
  return stmt;
}

function findIndexDdlsForTable(tableName: string): string[] {
  const needle = ` ON \`${tableName}\` `;
  return SQLITE_BUSINESS_DDL_STATEMENTS.filter((s) => s.includes(needle));
}

async function getTableColumnsSet(client: Client, tableName: string): Promise<Set<string>> {
  const res = await client.execute(`PRAGMA table_info(${quoteSqlIdent(tableName)})`);
  const cols = new Set<string>();
  for (const row of res.rows) {
    const rec = row as Record<string, unknown>;
    if (rec.name) cols.add(String(rec.name));
  }
  return cols;
}

async function getExistingTableSet(client: Client): Promise<Set<string>> {
  const res = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
  );
  const set = new Set<string>();
  for (const row of res.rows) {
    const name = String((row as Record<string, unknown>).name || '');
    if (name) set.add(name);
  }
  return set;
}

async function getExistingIndexSet(client: Client): Promise<Set<string>> {
  const res = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'"
  );
  const set = new Set<string>();
  for (const row of res.rows) {
    const name = String((row as Record<string, unknown>).name || '');
    if (name) set.add(name);
  }
  return set;
}

/**
 * Safely upgrades an existing v1/v2 single-shop Turso database to v3 (`v003_multi_shop`)
 * preserving all rows, IDs, accounting entries, and settings while creating Primary Shop #1
 * (`SHP-001`) and `platform_settings`, adding shop ownership in place, and replacing global
 * UNIQUE indexes with shop-scoped indexes.
 */
async function upgradeLegacySingleShopToMultiShopV3(client: Client): Promise<boolean> {
  const existingTables = await getExistingTableSet(client);
  const hasLegacyBusinessTables =
    existingTables.has('users') || existingTables.has('shop_settings') || existingTables.has('products');

  if (!hasLegacyBusinessTables) {
    return false;
  }

  const existingIndexes = await getExistingIndexSet(client);
  let needsUpgrade = !existingTables.has('shops') || !existingTables.has('platform_settings');

  if (!needsUpgrade) {
    for (const t of [...REBUILD_FOR_SHOP_UNIQUE_TABLES, ...ALTER_ADD_SHOP_ID_TABLES]) {
      if (existingTables.has(t)) {
        const cols = await getTableColumnsSet(client, t);
        if (!cols.has('shop_id')) {
          needsUpgrade = true;
          break;
        }
      }
    }
  }
  if (!needsUpgrade) {
    for (const legacyIdxs of Object.values(LEGACY_GLOBAL_UNIQUE_INDEXES_BY_TABLE)) {
      if (legacyIdxs.some((idx) => existingIndexes.has(idx))) {
        needsUpgrade = true;
        break;
      }
    }
  }

  if (!needsUpgrade) {
    return false;
  }

  // Ensure new v3 root/security tables exist first
  await client.execute(findCreateTableDdl('shops'));
  for (const idxStmt of findIndexDdlsForTable('shops')) {
    await client.execute(idxStmt);
  }
  await client.execute(findCreateTableDdl('platform_settings'));
  await client.execute(findCreateTableDdl('owner_action_confirmations'));
  for (const idxStmt of findIndexDdlsForTable('owner_action_confirmations')) {
    await client.execute(idxStmt);
  }

  // Seed Primary Shop #1 and Platform Settings from existing shop_settings row if shops is empty
  const existingShopRes = await client.execute('SELECT id FROM shops WHERE id = 1 LIMIT 1');
  let legacySettingsRow: Record<string, unknown> | undefined;
  if (existingTables.has('shop_settings')) {
    const sRes = await client.execute('SELECT * FROM shop_settings ORDER BY id ASC LIMIT 1');
    legacySettingsRow = sRes.rows[0] as Record<string, unknown> | undefined;
  }

  if (existingShopRes.rows.length === 0) {
    const shopName = String(legacySettingsRow?.shop_name || 'Main Store').trim() || 'Main Store';
    const normalizedShopName = shopName.toLowerCase().replace(/\s+/g, ' ');
    const shopAddress = String(legacySettingsRow?.shop_address || 'Karachi, Pakistan');
    const shopPhone = legacySettingsRow?.contact_number ? String(legacySettingsRow.contact_number) : null;
    const shopEmail = legacySettingsRow?.shop_email ? String(legacySettingsRow.shop_email) : null;
    const nowMs = Date.now();

    await client.execute({
      sql: `
        INSERT INTO shops (
          id, code, name, normalized_name, city, area, address, phone, email,
          status, is_primary, notes, created_at, updated_at
        )
        VALUES (1, 'SHP-001', ?, ?, NULL, NULL, ?, ?, ?, 'active', 1, 'Migrated Primary Shop', ?, ?)
      `,
      args: [shopName, normalizedShopName, shopAddress, shopPhone, shopEmail, nowMs, nowMs],
    });
  }

  const existingPlatformRes = await client.execute('SELECT id FROM platform_settings LIMIT 1');
  if (existingPlatformRes.rows.length === 0) {
    const nowMs = Date.now();
    await client.execute({
      sql: `
        INSERT INTO platform_settings (
          id, app_name, login_welcome_subtitle, currency, timezone, currency_display_format,
          date_format, theme_preference, default_dashboard_preset, session_timeout_minutes,
          max_login_attempts, auto_backup_enabled, auto_backup_frequency, backup_retention_days, updated_at
        )
        VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      args: [
        String(legacySettingsRow?.app_name || 'VelaCore'),
        legacySettingsRow?.login_welcome_subtitle ? String(legacySettingsRow.login_welcome_subtitle) : null,
        String(legacySettingsRow?.currency || 'PKR'),
        String(legacySettingsRow?.timezone || 'Asia/Karachi'),
        String(legacySettingsRow?.currency_display_format || 'Rs.'),
        String(legacySettingsRow?.date_format || 'DD MMM YYYY'),
        String(legacySettingsRow?.theme_preference || 'light'),
        String(legacySettingsRow?.default_dashboard_preset || 'today'),
        Number(legacySettingsRow?.session_timeout_minutes ?? 720),
        Number(legacySettingsRow?.max_login_attempts ?? 5),
        Number(legacySettingsRow?.auto_backup_enabled ?? 0),
        String(legacySettingsRow?.auto_backup_frequency || 'daily'),
        Number(legacySettingsRow?.backup_retention_days ?? 30),
        nowMs,
      ],
    });
  }

  // 1. Update users table
  if (existingTables.has('users')) {
    const userCols = await getTableColumnsSet(client, 'users');
    if (!userCols.has('assigned_shop_id')) {
      await client.execute('ALTER TABLE `users` ADD COLUMN `assigned_shop_id` integer REFERENCES `shops`(`id`)');
    }
    if (!userCols.has('archived_at')) {
      await client.execute('ALTER TABLE `users` ADD COLUMN `archived_at` integer');
    }
    await client.execute("UPDATE `users` SET `assigned_shop_id` = 1 WHERE `role` != 'owner' AND `assigned_shop_id` IS NULL");
  }

  // 2. Update sessions
  if (existingTables.has('sessions')) {
    const sessCols = await getTableColumnsSet(client, 'sessions');
    if (!sessCols.has('active_shop_id')) {
      await client.execute('ALTER TABLE `sessions` ADD COLUMN `active_shop_id` integer REFERENCES `shops`(`id`)');
    }
  }

  // 3. Add shop scope in place so child rows keep their existing foreign-key targets.
  for (const tableName of REBUILD_FOR_SHOP_UNIQUE_TABLES) {
    if (!existingTables.has(tableName)) continue;
    const cols = await getTableColumnsSet(client, tableName);
    if (!cols.has('shop_id')) {
      await client.execute(
        `ALTER TABLE ${quoteSqlIdent(tableName)} ADD COLUMN \`shop_id\` integer REFERENCES \`shops\`(\`id\`)`
      );
    }
    if (tableName !== 'expense_categories') {
      await client.execute(
        `UPDATE ${quoteSqlIdent(tableName)} SET \`shop_id\` = 1 WHERE \`shop_id\` IS NULL`
      );
    }

    for (const legacyIndex of LEGACY_GLOBAL_UNIQUE_INDEXES_BY_TABLE[tableName] ?? []) {
      if (existingIndexes.has(legacyIndex)) {
        await client.execute(`DROP INDEX IF EXISTS ${quoteSqlIdent(legacyIndex)}`);
      }
    }
  }

  // 4. Add nullable shop_id + action_result where needed and backfill existing single-shop rows to shop 1
  for (const tableName of NULLABLE_SHOP_ID_TABLES) {
    if (!existingTables.has(tableName)) continue;
    const cols = await getTableColumnsSet(client, tableName);
    if (!cols.has('shop_id')) {
      await client.execute(
        `ALTER TABLE ${quoteSqlIdent(tableName)} ADD COLUMN \`shop_id\` integer REFERENCES \`shops\`(\`id\`)`
      );
    }
    if (tableName === 'audit_logs' && !cols.has('action_result')) {
      await client.execute(
        "ALTER TABLE `audit_logs` ADD COLUMN `action_result` text DEFAULT 'allowed' NOT NULL"
      );
    }
    await client.execute(`UPDATE ${quoteSqlIdent(tableName)} SET \`shop_id\` = 1 WHERE \`shop_id\` IS NULL`);
  }

  // 5. Add shop ownership to remaining tables and backfill their legacy rows.
  for (const tableName of ALTER_ADD_SHOP_ID_TABLES) {
    if (!existingTables.has(tableName)) continue;
    const cols = await getTableColumnsSet(client, tableName);
    if (!cols.has('shop_id')) {
      await client.execute(
        `ALTER TABLE ${quoteSqlIdent(tableName)} ADD COLUMN \`shop_id\` integer REFERENCES \`shops\`(\`id\`)`
      );
    }
    await client.execute(`UPDATE ${quoteSqlIdent(tableName)} SET \`shop_id\` = 1 WHERE \`shop_id\` IS NULL`);
  }

  return true;
}

const UDHAR_COLUMN_ADDITIONS: ReadonlyArray<{
  table: 'platform_settings' | 'customers' | 'orders' | 'payments';
  column: string;
  definitionSql: string;
}> = [
  {
    table: 'platform_settings',
    column: 'udhar_late_charge_enabled',
    definitionSql: 'integer DEFAULT 1 NOT NULL',
  },
  {
    table: 'platform_settings',
    column: 'udhar_grace_days',
    definitionSql: 'integer DEFAULT 15 NOT NULL',
  },
  {
    table: 'platform_settings',
    column: 'udhar_charge_frequency',
    definitionSql: "text DEFAULT 'weekly' NOT NULL",
  },
  {
    table: 'platform_settings',
    column: 'udhar_charge_rate_bps',
    definitionSql: 'integer DEFAULT 500 NOT NULL',
  },
  {
    table: 'customers',
    column: 'cnic',
    definitionSql: 'text',
  },
  {
    table: 'customers',
    column: 'normalized_cnic',
    definitionSql: 'text',
  },
  {
    table: 'orders',
    column: 'customer_cnic_snapshot',
    definitionSql: 'text',
  },
  {
    table: 'orders',
    column: 'udhar_fee_charged_paisa',
    definitionSql: 'integer DEFAULT 0 NOT NULL',
  },
  {
    table: 'orders',
    column: 'udhar_fee_paid_paisa',
    definitionSql: 'integer DEFAULT 0 NOT NULL',
  },
  {
    table: 'orders',
    column: 'udhar_fee_waived_paisa',
    definitionSql: 'integer DEFAULT 0 NOT NULL',
  },
  {
    table: 'payments',
    column: 'late_fee_portion_paisa',
    definitionSql: 'integer DEFAULT 0 NOT NULL',
  },
];

async function upgradeUdharAndCnicColumnsV3(client: Client): Promise<boolean> {
  const existingTables = await getExistingTableSet(client);
  const colsCache = new Map<string, Set<string>>();
  let altered = false;

  for (const spec of UDHAR_COLUMN_ADDITIONS) {
    if (!existingTables.has(spec.table)) continue;
    let cols = colsCache.get(spec.table);
    if (!cols) {
      cols = await getTableColumnsSet(client, spec.table);
      colsCache.set(spec.table, cols);
    }
    if (!cols.has(spec.column)) {
      await client.execute(
        `ALTER TABLE ${quoteSqlIdent(spec.table)} ADD COLUMN ${quoteSqlIdent(spec.column)} ${spec.definitionSql}`
      );
      cols.add(spec.column);
      altered = true;
    }
  }

  return altered;
}

async function verifyMultiShopIntegrity(client: Client): Promise<void> {
  const fkCheck = await client.execute('PRAGMA foreign_key_check');
  if (fkCheck.rows.length > 0) {
    throw new TursoSchemaInitializationError(
      'TURSO_SCHEMA_INCOMPLETE',
      `Foreign key check failed after multi-shop migration (${fkCheck.rows.length} violations).`,
      { foreignKeyViolations: fkCheck.rows.slice(0, 10) }
    );
  }

  const requiredShopTables = [...REBUILD_FOR_SHOP_UNIQUE_TABLES.filter((t) => t !== 'expense_categories'), ...ALTER_ADD_SHOP_ID_TABLES];
  for (const tableName of requiredShopTables) {
    const nullRes = await client.execute(
      `SELECT COUNT(*) AS cnt FROM ${quoteSqlIdent(tableName)} WHERE shop_id IS NULL`
    );
    const cnt = Number((nullRes.rows[0] as Record<string, unknown> | undefined)?.cnt ?? 0);
    if (cnt > 0) {
      throw new TursoSchemaInitializationError(
        'TURSO_SCHEMA_INCOMPLETE',
        `Table "${tableName}" contains ${cnt} row(s) with NULL shop_id after v003_multi_shop migration.`,
        { tableName, nullShopIdCount: cnt }
      );
    }
  }

  const orphanSellersRes = await client.execute(
    "SELECT COUNT(*) AS cnt FROM users WHERE role != 'owner' AND assigned_shop_id IS NULL"
  );
  const orphanSellers = Number((orphanSellersRes.rows[0] as Record<string, unknown> | undefined)?.cnt ?? 0);
  if (orphanSellers > 0) {
    throw new TursoSchemaInitializationError(
      'TURSO_SCHEMA_INCOMPLETE',
      `Found ${orphanSellers} non-owner user(s) without assigned_shop_id after v003_multi_shop migration.`,
      { orphanSellers }
    );
  }

  const glRes = await client.execute(
    'SELECT COALESCE(SUM(debit_paisa), 0) - COALESCE(SUM(credit_paisa), 0) AS diff FROM journal_entry_lines'
  );
  const glDiff = Number((glRes.rows[0] as Record<string, unknown> | undefined)?.diff ?? 0);
  if (glDiff !== 0) {
    throw new TursoSchemaInitializationError(
      'TURSO_SCHEMA_INCOMPLETE',
      `Journal entry debit/credit imbalance detected after migration: diff=${glDiff}.`,
      { glDiff }
    );
  }
}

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
          const upgradedLegacy = await upgradeLegacySingleShopToMultiShopV3(client);
          const upgradedUdhar = await upgradeUdharAndCnicColumnsV3(client);

          if (
            upgradedLegacy ||
            upgradedUdhar ||
            !preCheck.tablesReady ||
            !preCheck.indexesReady ||
            options.forceReapplyDdl
          ) {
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

          await verifyMultiShopIntegrity(client);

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