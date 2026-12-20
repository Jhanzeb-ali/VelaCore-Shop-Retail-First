import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { createClient } from '@libsql/client';
import { and, desc, eq, getTableColumns, lte, ne } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/libsql';
import { sqlCountAllInt, toBool, toDateValue } from '../../db/dialect.ts';
import {
  assertNoActiveRuntimeTransaction,
  executeRawRows,
  getRuntimeDb,
  getRuntimeTables,
  getRuntimeTursoClient,
} from '../../db/runtime.ts';
import {
  EXPECTED_SCHEMA_VERSION,
  EXPECTED_SCHEMA_VERSION_KEY,
  initializeTursoCompleteSchema,
} from '../../db/sqlite-init.ts';
import { sqliteBusinessSchema } from '../../db/sqlite-schema.ts';
import { sequenceCounters, tursoFoundationSchema } from '../../db/turso-schema.ts';
import { ensurePlatformDefaults, getKarachiDateParts } from '../format.ts';
import { withLockLease } from '../lib/turso/primitives.ts';
import { writeAuditLog } from '../security.ts';
import {
  R2StorageError,
  deleteR2ObjectStrict,
  downloadR2Object,
  generateSafeStorageKey,
  isR2Configured,
  requireR2Config,
  uploadR2Object,
} from './r2-storage.service.ts';

interface BackupPayload {
  metadata: {
    formatVersion: number;
    schemaVersion?: number;
    schemaVersionKey?: string;
    app: string;
    databaseEngine: string;
    backupNumber: string;
    backupType: string;
    createdAt: string;
    createdBy: string;
    counts: Record<string, number>;
  };
  data: Record<string, unknown[]>;
}

const REQUIRED_BACKUP_TABLES = [
  'sequenceCounters',
  'shops',
  'platformSettings',
  'users',
  'categories',
  'products',
  'inventoryBalances',
  'inventoryBatches',
  'suppliers',
  'customers',
  'orders',
  'orderItems',
  'invoices',
  'returns',
  'returnItems',
  'refunds',
  'payments',
  'paymentReceipts',
  'inventoryMovements',
  'stockPurchases',
  'stockPurchaseItems',
  'purchasePayments',
  'expenses',
  'expenseCategories',
  'expensePayments',
  'chartOfAccounts',
  'journalEntries',
  'journalEntryLines',
  'shopSettings',
  'shopNotificationSettings',
  'userNotificationPreferences',
  'productAlertStates',
] as const;

const RESTORE_TABLE_ORDER = [
  { key: 'sequenceCounters', sqlName: 'sequence_counters', table: sequenceCounters },
  { key: 'shops', sqlName: 'shops', table: sqliteBusinessSchema.shops },
  { key: 'platformSettings', sqlName: 'platform_settings', table: sqliteBusinessSchema.platformSettings },
  { key: 'users', sqlName: 'users', table: sqliteBusinessSchema.users },
  { key: 'categories', sqlName: 'categories', table: sqliteBusinessSchema.categories },
  { key: 'suppliers', sqlName: 'suppliers', table: sqliteBusinessSchema.suppliers },
  { key: 'customers', sqlName: 'customers', table: sqliteBusinessSchema.customers },
  { key: 'chartOfAccounts', sqlName: 'chart_of_accounts', table: sqliteBusinessSchema.chartOfAccounts },
  { key: 'shopSettings', sqlName: 'shop_settings', table: sqliteBusinessSchema.shopSettings },
  { key: 'uploadedAssets', sqlName: 'uploaded_assets', table: sqliteBusinessSchema.uploadedAssets },
  { key: 'products', sqlName: 'products', table: sqliteBusinessSchema.products },
  { key: 'supplierNotes', sqlName: 'supplier_notes', table: sqliteBusinessSchema.supplierNotes },
  { key: 'expenseCategories', sqlName: 'expense_categories', table: sqliteBusinessSchema.expenseCategories },
  { key: 'auditLogs', sqlName: 'audit_logs', table: sqliteBusinessSchema.auditLogs },
  { key: 'notifications', sqlName: 'notifications', table: sqliteBusinessSchema.notifications },
  {
    key: 'shopNotificationSettings',
    sqlName: 'shop_notification_settings',
    table: sqliteBusinessSchema.shopNotificationSettings,
  },
  {
    key: 'userNotificationPreferences',
    sqlName: 'user_notification_preferences',
    table: sqliteBusinessSchema.userNotificationPreferences,
  },
  { key: 'scheduledJobRuns', sqlName: 'scheduled_job_runs', table: sqliteBusinessSchema.scheduledJobRuns },
  { key: 'databaseBackups', sqlName: 'database_backups', table: sqliteBusinessSchema.databaseBackups },
  { key: 'customerNotes', sqlName: 'customer_notes', table: sqliteBusinessSchema.customerNotes },
  { key: 'inventoryBalances', sqlName: 'inventory_balances', table: sqliteBusinessSchema.inventoryBalances },
  { key: 'productPriceHistory', sqlName: 'product_price_history', table: sqliteBusinessSchema.productPriceHistory },
  { key: 'productAlertStates', sqlName: 'product_alert_states', table: sqliteBusinessSchema.productAlertStates },
  {
    key: 'notificationDeliveryLogs',
    sqlName: 'notification_delivery_logs',
    table: sqliteBusinessSchema.notificationDeliveryLogs,
  },
  {
    key: 'databaseRestoreLogs',
    sqlName: 'database_restore_logs',
    table: sqliteBusinessSchema.databaseRestoreLogs,
  },
  { key: 'stockPurchases', sqlName: 'stock_purchases', table: sqliteBusinessSchema.stockPurchases },
  { key: 'stockPurchaseItems', sqlName: 'stock_purchase_items', table: sqliteBusinessSchema.stockPurchaseItems },
  { key: 'purchasePayments', sqlName: 'purchase_payments', table: sqliteBusinessSchema.purchasePayments },
  { key: 'inventoryBatches', sqlName: 'inventory_batches', table: sqliteBusinessSchema.inventoryBatches },
  {
    key: 'stockPurchaseBatchAllocations',
    sqlName: 'stock_purchase_batch_allocations',
    table: sqliteBusinessSchema.stockPurchaseBatchAllocations,
  },
  { key: 'inventoryMovements', sqlName: 'inventory_movements', table: sqliteBusinessSchema.inventoryMovements },
  { key: 'stockCounts', sqlName: 'stock_counts', table: sqliteBusinessSchema.stockCounts },
  { key: 'stockCountItems', sqlName: 'stock_count_items', table: sqliteBusinessSchema.stockCountItems },
  { key: 'orders', sqlName: 'orders', table: sqliteBusinessSchema.orders },
  { key: 'orderItems', sqlName: 'order_items', table: sqliteBusinessSchema.orderItems },
  {
    key: 'saleBatchAllocations',
    sqlName: 'sale_batch_allocations',
    table: sqliteBusinessSchema.saleBatchAllocations,
  },
  { key: 'returns', sqlName: 'returns', table: sqliteBusinessSchema.returns },
  { key: 'returnItems', sqlName: 'return_items', table: sqliteBusinessSchema.returnItems },
  {
    key: 'returnBatchAllocations',
    sqlName: 'return_batch_allocations',
    table: sqliteBusinessSchema.returnBatchAllocations,
  },
  { key: 'refunds', sqlName: 'refunds', table: sqliteBusinessSchema.refunds },
  { key: 'payments', sqlName: 'payments', table: sqliteBusinessSchema.payments },
  { key: 'invoices', sqlName: 'invoices', table: sqliteBusinessSchema.invoices },
  { key: 'paymentReceipts', sqlName: 'payment_receipts', table: sqliteBusinessSchema.paymentReceipts },
  { key: 'expenses', sqlName: 'expenses', table: sqliteBusinessSchema.expenses },
  { key: 'expensePayments', sqlName: 'expense_payments', table: sqliteBusinessSchema.expensePayments },
  { key: 'journalEntries', sqlName: 'journal_entries', table: sqliteBusinessSchema.journalEntries },
  { key: 'journalEntryLines', sqlName: 'journal_entry_lines', table: sqliteBusinessSchema.journalEntryLines },
  {
    key: 'cashAccountMovements',
    sqlName: 'cash_account_movements',
    table: sqliteBusinessSchema.cashAccountMovements,
  },
] as const;

function getBackupEncryptionKey(): Buffer | null {
  const raw = process.env.BACKUP_ENCRYPTION_KEY?.trim() || '';
  if (raw.length < 16) return null;
  return crypto.createHash('sha256').update(raw).digest();
}

export function isBackupEncryptionConfigured(): boolean {
  return getBackupEncryptionKey() !== null;
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export async function generateFullSnapshotPayload(params: {
  backupNumber: string;
  backupType: string;
  createdByUsername: string;
}): Promise<BackupPayload> {
  const db = getRuntimeDb();
  const {
    shops,
    platformSettings,
    users,
    categories,
    products,
    inventoryBalances,
    inventoryBatches,
    suppliers,
    supplierNotes,
    customers,
    customerNotes,
    orders,
    orderItems,
    saleBatchAllocations,
    invoices,
    returns,
    returnItems,
    returnBatchAllocations,
    refunds,
    payments,
    paymentReceipts,
    inventoryMovements,
    stockPurchases,
    stockPurchaseItems,
    stockPurchaseBatchAllocations,
    purchasePayments,
    productPriceHistory,
    stockCounts,
    stockCountItems,
    expenses,
    expenseCategories,
    expensePayments,
    chartOfAccounts,
    journalEntries,
    journalEntryLines,
    cashAccountMovements,
    shopSettings,
    shopNotificationSettings,
    userNotificationPreferences,
    productAlertStates,
    scheduledJobRuns,
    uploadedAssets,
    notifications,
    notificationDeliveryLogs,
    databaseBackups,
    databaseRestoreLogs,
    auditLogs,
  } = getRuntimeTables();

  const [
    seqRows,
    shopRows,
    platformSettingRows,
    userRows,
    catRows,
    supRows,
    custRows,
    coaRows,
    setRows,
    assetRows,
    prodRows,
    supNoteRows,
    expCatRows,
    audRows,
    notifRows,
    notifSetRows,
    userPrefRows,
    jobRunRows,
    dbBackupRows,
    custNoteRows,
    balRows,
    phRows,
    alertStateRows,
    notifDeliveryRows,
    dbRestoreRows,
    purRows,
    piRows,
    purPayRows,
    batchRows,
    purAllocRows,
    movRows,
    scRows,
    sciRows,
    ordRows,
    oiRows,
    saleAllocRows,
    retRows,
    riRows,
    retAllocRows,
    rfdRows,
    payRows,
    invRows,
    rcpRows,
    expRows,
    expPayRows,
    jeRows,
    jelRows,
    cashMovRows,
  ] = await Promise.all([
    db.select().from(sequenceCounters),
    db.select().from(shops),
    db.select().from(platformSettings),
    // Strictly exclude passwordHash & auth credentials from snapshot
    db
      .select({
        id: users.id,
        uid: users.uid,
        username: users.username,
        email: users.email,
        fullName: users.fullName,
        phone: users.phone,
        role: users.role,
        assignedShopId: users.assignedShopId,
        mustChangePassword: users.mustChangePassword,
        isActive: users.isActive,
        lastLoginAt: users.lastLoginAt,
        archivedAt: users.archivedAt,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users),
    db.select().from(categories),
    db.select().from(suppliers),
    db.select().from(customers),
    db.select().from(chartOfAccounts),
    db.select().from(shopSettings),
    db
      .select({
        id: uploadedAssets.id,
        shopId: uploadedAssets.shopId,
        storageKey: uploadedAssets.storageKey,
        fileName: uploadedAssets.fileName,
        mimeType: uploadedAssets.mimeType,
        sizeBytes: uploadedAssets.sizeBytes,
        checksumSha256: uploadedAssets.checksumSha256,
        r2Url: uploadedAssets.r2Url,
        uploadedBy: uploadedAssets.uploadedBy,
        createdAt: uploadedAssets.createdAt,
      })
      .from(uploadedAssets),
    db.select().from(products),
    db.select().from(supplierNotes),
    db.select().from(expenseCategories),
    db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(5000),
    db.select().from(notifications),
    db.select().from(shopNotificationSettings),
    db.select().from(userNotificationPreferences),
    db.select().from(scheduledJobRuns).orderBy(desc(scheduledJobRuns.startedAt)).limit(500),
    db.select().from(databaseBackups),
    db.select().from(customerNotes),
    db.select().from(inventoryBalances),
    db.select().from(productPriceHistory),
    db.select().from(productAlertStates),
    db.select().from(notificationDeliveryLogs),
    db.select().from(databaseRestoreLogs),
    db.select().from(stockPurchases),
    db.select().from(stockPurchaseItems),
    db.select().from(purchasePayments),
    db.select().from(inventoryBatches),
    db.select().from(stockPurchaseBatchAllocations),
    db.select().from(inventoryMovements),
    db.select().from(stockCounts),
    db.select().from(stockCountItems),
    db.select().from(orders),
    db.select().from(orderItems),
    db.select().from(saleBatchAllocations),
    db.select().from(returns),
    db.select().from(returnItems),
    db.select().from(returnBatchAllocations),
    db.select().from(refunds),
    db.select().from(payments),
    db.select().from(invoices),
    db.select().from(paymentReceipts),
    db.select().from(expenses),
    db.select().from(expensePayments),
    db.select().from(journalEntries),
    db.select().from(journalEntryLines),
    db.select().from(cashAccountMovements),
  ]);

  const data: Record<string, unknown[]> = {
    sequenceCounters: seqRows,
    shops: shopRows,
    platformSettings: platformSettingRows,
    users: userRows,
    categories: catRows,
    suppliers: supRows,
    customers: custRows,
    chartOfAccounts: coaRows,
    shopSettings: setRows,
    uploadedAssets: assetRows,
    products: prodRows,
    supplierNotes: supNoteRows,
    expenseCategories: expCatRows,
    auditLogs: audRows,
    notifications: notifRows,
    shopNotificationSettings: notifSetRows,
    userNotificationPreferences: userPrefRows,
    scheduledJobRuns: jobRunRows,
    databaseBackups: dbBackupRows,
    customerNotes: custNoteRows,
    inventoryBalances: balRows,
    productPriceHistory: phRows,
    productAlertStates: alertStateRows,
    notificationDeliveryLogs: notifDeliveryRows,
    databaseRestoreLogs: dbRestoreRows,
    stockPurchases: purRows,
    stockPurchaseItems: piRows,
    purchasePayments: purPayRows,
    inventoryBatches: batchRows,
    stockPurchaseBatchAllocations: purAllocRows,
    inventoryMovements: movRows,
    stockCounts: scRows,
    stockCountItems: sciRows,
    orders: ordRows,
    orderItems: oiRows,
    saleBatchAllocations: saleAllocRows,
    returns: retRows,
    returnItems: riRows,
    returnBatchAllocations: retAllocRows,
    refunds: rfdRows,
    payments: payRows,
    invoices: invRows,
    paymentReceipts: rcpRows,
    expenses: expRows,
    expensePayments: expPayRows,
    journalEntries: jeRows,
    journalEntryLines: jelRows,
    cashAccountMovements: cashMovRows,
  };

  const counts: Record<string, number> = {};
  for (const [k, arr] of Object.entries(data)) {
    counts[k] = arr.length;
  }

  return {
    metadata: {
      formatVersion: 2,
      schemaVersion: EXPECTED_SCHEMA_VERSION,
      schemaVersionKey: EXPECTED_SCHEMA_VERSION_KEY,
      app: 'VelaCore',
      databaseEngine: 'Turso (libSQL)',
      backupNumber: params.backupNumber,
      backupType: params.backupType,
      createdAt: new Date().toISOString(),
      createdBy: params.createdByUsername,
      counts,
    },
    data,
  };
}

function encodeBackupBuffer(jsonStr: string): {
  storedBuffer: Buffer;
  contentEncoding: 'gzip' | 'aes-256-gcm+gzip';
  isEncrypted: boolean;
  ivHex: string | null;
  authTagHex: string | null;
  checksumSha256: string;
  payloadChecksumSha256: string;
} {
  const payloadChecksumSha256 = sha256Hex(jsonStr);
  const gzBuffer = zlib.gzipSync(Buffer.from(jsonStr, 'utf8'), { level: 9 });
  const encKey = getBackupEncryptionKey();

  if (encKey) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
    const encrypted = Buffer.concat([cipher.update(gzBuffer), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const ivHex = iv.toString('hex');
    const authTagHex = authTag.toString('hex');
    const checksumSha256 = sha256Hex(encrypted);
    return {
      storedBuffer: encrypted,
      contentEncoding: 'aes-256-gcm+gzip',
      isEncrypted: true,
      ivHex,
      authTagHex,
      checksumSha256,
      payloadChecksumSha256,
    };
  }

  return {
    storedBuffer: gzBuffer,
    contentEncoding: 'gzip',
    isEncrypted: false,
    ivHex: null,
    authTagHex: null,
    checksumSha256: sha256Hex(gzBuffer),
    payloadChecksumSha256,
  };
}

export function decodeAndVerifyBackupBuffer(params: {
  storedBuffer: Buffer;
  expectedChecksumSha256: string | null;
  expectedPayloadChecksumSha256: string | null;
  expectedFileSizeBytes: number;
  isEncrypted: boolean;
  ivHex: string | null;
  authTagHex: string | null;
  expectedCounts?: Record<string, number> | null;
}):
  | {
      ok: true;
      jsonStr: string;
      payload: BackupPayload;
      checks: {
        sizeMatched: boolean;
        artifactChecksumMatched: boolean;
        payloadChecksumMatched: boolean;
        decompressedBytes: number;
        requiredTablesPresent: boolean;
        tableCountMismatches: string[];
      };
    }
  | { ok: false; code: string; error: string } {
  if (!params.storedBuffer || params.storedBuffer.length === 0) {
    return { ok: false, code: 'EMPTY_BACKUP_ARTIFACT', error: 'Backup artifact is empty' };
  }

  if (params.expectedFileSizeBytes > 0 && params.storedBuffer.length !== params.expectedFileSizeBytes) {
    return {
      ok: false,
      code: 'SIZE_MISMATCH',
      error: `Stored artifact size (${params.storedBuffer.length} bytes) does not match recorded size (${params.expectedFileSizeBytes} bytes)`,
    };
  }

  const actualArtifactSha = sha256Hex(params.storedBuffer);
  if (params.expectedChecksumSha256 && actualArtifactSha !== params.expectedChecksumSha256) {
    return {
      ok: false,
      code: 'CHECKSUM_MISMATCH',
      error: 'Backup artifact SHA-256 integrity check failed (file may be corrupted or tampered)',
    };
  }

  let gzBuffer = params.storedBuffer;
  if (params.isEncrypted) {
    const encKey = getBackupEncryptionKey();
    if (!encKey) {
      return {
        ok: false,
        code: 'ENCRYPTION_KEY_MISSING',
        error: 'BACKUP_ENCRYPTION_KEY is required to decrypt this backup artifact',
      };
    }
    if (!params.ivHex || !params.authTagHex) {
      return {
        ok: false,
        code: 'INVALID_ENCRYPTION_METADATA',
        error: 'Missing encryption IV or authentication tag',
      };
    }
    try {
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        encKey,
        Buffer.from(params.ivHex, 'hex')
      );
      decipher.setAuthTag(Buffer.from(params.authTagHex, 'hex'));
      gzBuffer = Buffer.concat([decipher.update(params.storedBuffer), decipher.final()]);
    } catch {
      return {
        ok: false,
        code: 'DECRYPTION_FAILED',
        error: 'Backup decryption failed (wrong key or tampered ciphertext)',
      };
    }
  }

  let jsonBuffer: Buffer;
  try {
    jsonBuffer = zlib.gunzipSync(gzBuffer);
  } catch {
    return {
      ok: false,
      code: 'CORRUPTED_ARCHIVE',
      error: 'Gzip decompression failed — archive is corrupted',
    };
  }

  const jsonStr = jsonBuffer.toString('utf8');
  const actualPayloadSha = sha256Hex(jsonStr);
  if (params.expectedPayloadChecksumSha256 && actualPayloadSha !== params.expectedPayloadChecksumSha256) {
    return {
      ok: false,
      code: 'PAYLOAD_CHECKSUM_MISMATCH',
      error: 'Uncompressed JSON payload checksum mismatch',
    };
  }

  let parsed: BackupPayload;
  try {
    parsed = JSON.parse(jsonStr) as BackupPayload;
  } catch {
    return {
      ok: false,
      code: 'INVALID_JSON_SNAPSHOT',
      error: 'Backup payload is not valid JSON',
    };
  }

  if (!parsed?.metadata || parsed.metadata.app !== 'VelaCore' || !parsed.data || typeof parsed.data !== 'object') {
    return {
      ok: false,
      code: 'INVALID_BACKUP_STRUCTURE',
      error: 'Backup payload is missing required VelaCore metadata or data object',
    };
  }

  if (
    parsed.metadata.schemaVersion !== undefined &&
    Number(parsed.metadata.schemaVersion) !== EXPECTED_SCHEMA_VERSION
  ) {
    return {
      ok: false,
      code: 'INCOMPATIBLE_SCHEMA_VERSION',
      error: `Backup schema version (${String(parsed.metadata.schemaVersion)}) does not match expected schema version (${EXPECTED_SCHEMA_VERSION})`,
    };
  }

  if (
    parsed.metadata.schemaVersionKey !== undefined &&
    parsed.metadata.schemaVersionKey !== EXPECTED_SCHEMA_VERSION_KEY
  ) {
    return {
      ok: false,
      code: 'INCOMPATIBLE_SCHEMA_VERSION',
      error: `Backup schema version key ("${String(parsed.metadata.schemaVersionKey)}") does not match expected "${EXPECTED_SCHEMA_VERSION_KEY}"`,
    };
  }

  for (const reqTable of REQUIRED_BACKUP_TABLES) {
    if (!Array.isArray(parsed.data[reqTable])) {
      return {
        ok: false,
        code: 'MISSING_REQUIRED_TABLE',
        error: `Backup payload is missing required table array "${reqTable}"`,
      };
    }
  }

  const mismatches: string[] = [];
  if (params.expectedCounts) {
    for (const [table, count] of Object.entries(params.expectedCounts)) {
      const actualLen = Array.isArray(parsed.data[table]) ? parsed.data[table].length : -1;
      if (actualLen !== count) {
        mismatches.push(`${table}: expected ${count}, found ${actualLen}`);
      }
    }
  }

  if (mismatches.length > 0) {
    return {
      ok: false,
      code: 'TABLE_COUNT_MISMATCH',
      error: `Backup table row count mismatch: ${mismatches.slice(0, 3).join('; ')}`,
    };
  }

  return {
    ok: true,
    jsonStr,
    payload: parsed,
    checks: {
      sizeMatched: true,
      artifactChecksumMatched: true,
      payloadChecksumMatched: true,
      decompressedBytes: jsonBuffer.length,
      requiredTablesPresent: true,
      tableCountMismatches: [],
    },
  };
}

async function generateUniqueBackupNumber(): Promise<string> {
  const { ymdCompact } = getKarachiDateParts();
  const rnd = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `BKP-${ymdCompact}-${rnd}`;
}

export async function loadStoredBackupArtifact(record: {
  id: number;
  storageLocation: string;
  objectKey: string | null;
  [key: string]: unknown;
}): Promise<{
  buffer: Buffer | null;
  ivHex: string | null;
  authTagHex: string | null;
  sourceError?: string;
}> {
  if (record.storageLocation !== 'r2') {
    return {
      buffer: null,
      ivHex: null,
      authTagHex: null,
      sourceError: `Unsupported backup storage location "${record.storageLocation}". Backups must be stored in Cloudflare R2.`,
    };
  }

  if (!record.objectKey) {
    return {
      buffer: null,
      ivHex: null,
      authTagHex: null,
      sourceError: 'Backup R2 object key is missing from metadata record',
    };
  }

  try {
    assertNoActiveRuntimeTransaction('R2 backup download');
    const dl = await downloadR2Object({ objectKey: record.objectKey });
    if (!dl.found) {
      return {
        buffer: null,
        ivHex: null,
        authTagHex: null,
        sourceError: 'Backup object not found in Cloudflare R2',
      };
    }
    const raw = dl.buffer;
    try {
      const env = JSON.parse(raw.toString('utf8')) as {
        v?: number;
        ivHex?: string | null;
        authTagHex?: string | null;
        dataBase64?: string;
      };
      if (env?.v === 1 && env.dataBase64) {
        return {
          buffer: Buffer.from(env.dataBase64, 'base64'),
          ivHex: env.ivHex || null,
          authTagHex: env.authTagHex || null,
        };
      }
    } catch {
      // Raw binary artifact if envelope not used
    }
    return { buffer: raw, ivHex: null, authTagHex: null };
  } catch (err) {
    return {
      buffer: null,
      ivHex: null,
      authTagHex: null,
      sourceError:
        err instanceof Error
          ? err.message
          : 'Backup object unreachable in Cloudflare R2',
    };
  }
}

export async function createPersistentBackup(params: {
  actorId?: number | null;
  actorRole: string;
  actorUsername?: string;
  backupType: 'manual' | 'daily' | 'weekly';
  ipAddress?: string | null;
}) {
  // Enforce R2 exclusivity upfront — never fall back to database_backup_blobs
  try {
    requireR2Config();
  } catch (err) {
    return {
      ok: false as const,
      status: 503,
      code: 'R2_NOT_CONFIGURED',
      error:
        err instanceof Error
          ? err.message
          : 'Cloudflare R2 storage is not configured on the server. Persistent backups require R2.',
    };
  }

  assertNoActiveRuntimeTransaction('Create persistent R2 backup');
  await ensurePlatformDefaults();

  const db = getRuntimeDb();
  const { platformSettings, databaseBackups } = getRuntimeTables();

  const executeLockedBackup = async () => {
    const [platformRow] = await db.select().from(platformSettings).limit(1);
    const retentionDays = Math.min(
      365,
      Math.max(7, platformRow?.backupRetentionDays ?? 30)
    );
    const backupNumber = await generateUniqueBackupNumber();
    const expiresAt = new Date(Date.now() + retentionDays * 86_400_000);

    const [createdRecord] = await db
      .insert(databaseBackups)
      .values({
        backupNumber,
        backupType: params.backupType,
        backupStatus: 'creating',
        storageLocation: 'r2',
        expiresAt,
        createdBy: params.actorId ?? null,
      })
      .returning();

    let uploadedObjectKey: string | null = null;
    try {
      const payload = await generateFullSnapshotPayload({
        backupNumber,
        backupType: params.backupType,
        createdByUsername: params.actorUsername || 'system',
      });

      const jsonStr = JSON.stringify(payload);
      const encoded = encodeBackupBuffer(jsonStr);
      const objectKey = generateSafeStorageKey({
        prefix: 'bkp',
        tag: backupNumber.toLowerCase(),
        extension: encoded.isEncrypted ? 'enc' : 'gz',
      });
      uploadedObjectKey = objectKey;

      const envelopeBuffer = Buffer.from(
        JSON.stringify({
          v: 1,
          encoding: encoded.contentEncoding,
          ivHex: encoded.ivHex,
          authTagHex: encoded.authTagHex,
          dataBase64: encoded.storedBuffer.toString('base64'),
        }),
        'utf8'
      );

      // Upload & verify checksum/size in R2 OUTSIDE any DB transaction
      assertNoActiveRuntimeTransaction('R2 backup upload');
      const uploadRes = await uploadR2Object({
        objectKey,
        body: envelopeBuffer,
        contentType: 'application/octet-stream',
        verifyChecksum: true,
        verifyAfterUpload: true,
      });

      if (!uploadRes.verified) {
        throw new R2StorageError(
          'R2_VERIFICATION_FAILED',
          'Backup upload to Cloudflare R2 did not complete verification.'
        );
      }

      const [completedRecord] = await db
        .update(databaseBackups)
        .set({
          backupStatus: 'completed',
          storageLocation: 'r2',
          objectKey,
          fileSizeBytes: encoded.storedBuffer.length,
          checksumSha256: encoded.checksumSha256,
          payloadChecksumSha256: encoded.payloadChecksumSha256,
          isEncrypted: encoded.isEncrypted,
          tableCountsJson: payload.metadata.counts,
          completedAt: new Date(),
        })
        .where(eq(databaseBackups.id, createdRecord.id))
        .returning();

      await writeAuditLog({
        userId: params.actorId ?? null,
        userRole: params.actorRole,
        action: 'BACKUP_CREATED',
        entityType: 'backup',
        entityId: completedRecord.id,
        newValues: {
          backupNumber: completedRecord.backupNumber,
          backupType: completedRecord.backupType,
          storageLocation: 'r2',
          objectKey,
          fileSizeBytes: completedRecord.fileSizeBytes,
          checksumSha256: completedRecord.checksumSha256,
          isEncrypted: toBool(completedRecord.isEncrypted),
          tableCounts: completedRecord.tableCountsJson,
        },
        ipAddress: params.ipAddress || null,
      });

      return {
        ok: true as const,
        status: 201 as const,
        backup: completedRecord,
      };
    } catch (err) {
      if (uploadedObjectKey) {
        await deleteR2ObjectStrict(uploadedObjectKey).catch(() => {});
      }
      const msg = err instanceof Error ? err.message.slice(0, 500) : 'Backup creation failed';
      await db
        .update(databaseBackups)
        .set({
          backupStatus: 'failed',
          errorMessage: msg,
          completedAt: new Date(),
        })
        .where(eq(databaseBackups.id, createdRecord.id));

      return {
        ok: false as const,
        status: err instanceof R2StorageError ? err.statusCode : 500,
        code: err instanceof R2StorageError ? err.code : 'BACKUP_CREATION_FAILED',
        error: msg,
      };
    }
  };

  const tursoClient = getRuntimeTursoClient();
  const lockRes = await withLockLease(
    tursoClient,
    {
      lockKey: 'velacore_backup_op',
      ttlMs: 10 * 60_000,
      holderLabel: `backup:${params.backupType}`,
    },
    async () => executeLockedBackup()
  );
  if (!lockRes.acquired) {
    return {
      ok: false as const,
      status: 409,
      code: 'BACKUP_IN_PROGRESS',
      error: 'Another backup operation is already running. Please try again shortly.',
    };
  }
  return lockRes.result;
}

export async function listBackupsAndRestoreLogs() {
  const db = getRuntimeDb();
  const { databaseBackups, databaseRestoreLogs, users } = getRuntimeTables();
  const [backups, restoreLogs] = await Promise.all([
    db
      .select({
        id: databaseBackups.id,
        backupNumber: databaseBackups.backupNumber,
        backupType: databaseBackups.backupType,
        backupStatus: databaseBackups.backupStatus,
        storageLocation: databaseBackups.storageLocation,
        objectKey: databaseBackups.objectKey,
        fileSizeBytes: databaseBackups.fileSizeBytes,
        checksumSha256: databaseBackups.checksumSha256,
        payloadChecksumSha256: databaseBackups.payloadChecksumSha256,
        isEncrypted: databaseBackups.isEncrypted,
        tableCountsJson: databaseBackups.tableCountsJson,
        verificationStatus: databaseBackups.verificationStatus,
        verifiedAt: databaseBackups.verifiedAt,
        verificationDetailsJson: databaseBackups.verificationDetailsJson,
        errorMessage: databaseBackups.errorMessage,
        expiresAt: databaseBackups.expiresAt,
        createdAt: databaseBackups.createdAt,
        completedAt: databaseBackups.completedAt,
        createdByName: users.fullName,
      })
      .from(databaseBackups)
      .leftJoin(users, eq(databaseBackups.createdBy, users.id))
      .orderBy(desc(databaseBackups.createdAt), desc(databaseBackups.id))
      .limit(50),
    db
      .select({
        id: databaseRestoreLogs.id,
        backupId: databaseRestoreLogs.backupId,
        backupNumberSnapshot: databaseRestoreLogs.backupNumberSnapshot,
        restoreMode: databaseRestoreLogs.restoreMode,
        status: databaseRestoreLogs.status,
        verificationSummaryJson: databaseRestoreLogs.verificationSummaryJson,
        errorMessage: databaseRestoreLogs.errorMessage,
        startedAt: databaseRestoreLogs.startedAt,
        completedAt: databaseRestoreLogs.completedAt,
        initiatedByName: users.fullName,
      })
      .from(databaseRestoreLogs)
      .leftJoin(users, eq(databaseRestoreLogs.initiatedBy, users.id))
      .orderBy(desc(databaseRestoreLogs.startedAt), desc(databaseRestoreLogs.id))
      .limit(30),
  ]);

  return {
    backups,
    restoreLogs,
    r2Configured: isR2Configured(),
    encryptionConfigured: isBackupEncryptionConfigured(),
  };
}

export async function verifyBackupById(params: {
  backupId: number;
  actor: { id: number; role: string };
  ipAddress?: string | null;
}) {
  const db = getRuntimeDb();
  const { databaseBackups, journalEntries } = getRuntimeTables();
  const [record] = await db
    .select()
    .from(databaseBackups)
    .where(eq(databaseBackups.id, params.backupId))
    .limit(1);

  if (!record) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Backup record not found' };
  }

  if (record.backupStatus !== 'completed') {
    return {
      ok: false as const,
      status: 400,
      code: 'BACKUP_NOT_COMPLETED',
      error: `Cannot verify backup with status "${record.backupStatus}"`,
    };
  }

  const loaded = await loadStoredBackupArtifact(record);
  if (!loaded.buffer) {
    await db
      .update(databaseBackups)
      .set({
        verificationStatus: 'failed',
        verifiedAt: new Date(),
        verificationDetailsJson: { error: loaded.sourceError || 'Artifact missing' },
      })
      .where(eq(databaseBackups.id, record.id));

    return {
      ok: false as const,
      status: 422,
      code: 'ARTIFACT_UNAVAILABLE',
      error: loaded.sourceError || 'Backup artifact missing',
    };
  }

  const verified = decodeAndVerifyBackupBuffer({
    storedBuffer: loaded.buffer,
    expectedChecksumSha256: record.checksumSha256,
    expectedPayloadChecksumSha256: record.payloadChecksumSha256,
    expectedFileSizeBytes: Number(record.fileSizeBytes || 0),
    isEncrypted: toBool(record.isEncrypted),
    ivHex: loaded.ivHex,
    authTagHex: loaded.authTagHex,
    expectedCounts: record.tableCountsJson,
  });

  if (!verified.ok) {
    await db
      .update(databaseBackups)
      .set({
        verificationStatus: 'failed',
        verifiedAt: new Date(),
        verificationDetailsJson: { code: verified.code, error: verified.error },
      })
      .where(eq(databaseBackups.id, record.id));

    await writeAuditLog({
      userId: params.actor.id,
      userRole: params.actor.role,
      action: 'BACKUP_VERIFICATION_FAILED',
      entityType: 'backup',
      entityId: record.id,
      newValues: { backupNumber: record.backupNumber, code: verified.code, error: verified.error },
      ipAddress: params.ipAddress || null,
    });

    return {
      ok: false as const,
      status: 422,
      code: verified.code,
      error: verified.error,
    };
  }

  const [pageCountRows, pageSizeRows, unbalancedRows] = await Promise.all([
    executeRawRows<{ page_count?: number }>(db, 'PRAGMA page_count'),
    executeRawRows<{ page_size?: number }>(db, 'PRAGMA page_size'),
    db
      .select({ unbalancedJournals: sqlCountAllInt() })
      .from(journalEntries)
      .where(
        and(
          eq(journalEntries.status, 'posted'),
          ne(journalEntries.totalDebitPaisa, journalEntries.totalCreditPaisa)
        )
      ),
  ]);
  const pageCount = Number(pageCountRows[0]?.page_count || 0);
  const pageSize = Number(pageSizeRows[0]?.page_size || 0);
  const liveDbSizeBytes = pageCount * pageSize;
  const liveUnbalancedJournals = Number(unbalancedRows[0]?.unbalancedJournals || 0);

  const details = {
    ...verified.checks,
    tableCountSummary: Object.keys(verified.payload.data).length,
    liveDbSizeBytes,
    liveUnbalancedJournals,
    verifiedAtIso: new Date().toISOString(),
  };

  const [updated] = await db
    .update(databaseBackups)
    .set({
      verificationStatus: 'verified',
      verifiedAt: new Date(),
      verificationDetailsJson: details,
    })
    .where(eq(databaseBackups.id, record.id))
    .returning();

  await writeAuditLog({
    userId: params.actor.id,
    userRole: params.actor.role,
    action: 'BACKUP_VERIFIED',
    entityType: 'backup',
    entityId: record.id,
    newValues: {
      backupNumber: record.backupNumber,
      storageLocation: record.storageLocation,
      details,
    },
    ipAddress: params.ipAddress || null,
  });

  return {
    ok: true as const,
    backup: updated,
    verificationDetails: details,
  };
}

export async function getBackupDownloadArtifact(params: {
  backupId: number;
  actor: { id: number; role: string };
  ipAddress?: string | null;
}) {
  const verifyRes = await verifyBackupById(params);
  if (!verifyRes.ok) {
    return verifyRes;
  }

  const loaded = await loadStoredBackupArtifact(verifyRes.backup);
  if (!loaded.buffer) {
    return {
      ok: false as const,
      status: 404,
      code: 'ARTIFACT_MISSING',
      error: 'Backup artifact missing',
    };
  }

  const decoded = decodeAndVerifyBackupBuffer({
    storedBuffer: loaded.buffer,
    expectedChecksumSha256: verifyRes.backup.checksumSha256,
    expectedPayloadChecksumSha256: verifyRes.backup.payloadChecksumSha256,
    expectedFileSizeBytes: Number(verifyRes.backup.fileSizeBytes || 0),
    isEncrypted: toBool(verifyRes.backup.isEncrypted),
    ivHex: loaded.ivHex,
    authTagHex: loaded.authTagHex,
    expectedCounts: verifyRes.backup.tableCountsJson,
  });

  if (!decoded.ok) {
    return {
      ok: false as const,
      status: 422,
      code: decoded.code,
      error: decoded.error,
    };
  }

  await writeAuditLog({
    userId: params.actor.id,
    userRole: params.actor.role,
    action: 'BACKUP_DOWNLOADED',
    entityType: 'backup',
    entityId: verifyRes.backup.id,
    newValues: {
      backupNumber: verifyRes.backup.backupNumber,
      payloadChecksumSha256: verifyRes.backup.payloadChecksumSha256,
    },
    ipAddress: params.ipAddress || null,
  });

  return {
    ok: true as const,
    filename: `velacore-${verifyRes.backup.backupNumber}.json`,
    jsonStr: decoded.jsonStr,
    checksumSha256: verifyRes.backup.payloadChecksumSha256 || sha256Hex(decoded.jsonStr),
    backup: verifyRes.backup,
  };
}

export async function executeBackupRestoreWorkflow(params: {
  backupId: number;
  mode: 'dry_run' | 'isolated_schema_verify' | 'controlled_apply';
  confirmationPhrase?: string;
  actor: { id: number; role: string };
  ipAddress?: string | null;
}) {
  const db = getRuntimeDb();
  const { databaseBackups, databaseRestoreLogs, products, orders, invoices, journalEntries } = getRuntimeTables();
  const [record] = await db
    .select()
    .from(databaseBackups)
    .where(eq(databaseBackups.id, params.backupId))
    .limit(1);

  if (!record) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Backup not found' };
  }

  if (record.backupStatus !== 'completed') {
    return {
      ok: false as const,
      status: 400,
      code: 'BACKUP_NOT_COMPLETED',
      error: 'Only completed backups can be tested or restored',
    };
  }

  // Enforce explicit confirmation phrase for isolated_schema_verify & controlled_apply
  if (params.mode === 'isolated_schema_verify') {
    const expectedPhrase = `VERIFY RESTORE ${record.backupNumber}`;
    if (params.confirmationPhrase !== expectedPhrase) {
      await db.insert(databaseRestoreLogs).values({
        backupId: record.id,
        backupNumberSnapshot: record.backupNumber,
        restoreMode: params.mode,
        status: 'rejected',
        confirmationPhraseUsed: params.confirmationPhrase || null,
        errorMessage: `Confirmation phrase mismatch. Required: ${expectedPhrase}`,
        initiatedBy: params.actor.id,
        completedAt: new Date(),
      });
      return {
        ok: false as const,
        status: 400,
        code: 'CONFIRMATION_REQUIRED',
        error: `Type exact confirmation phrase: ${expectedPhrase}`,
      };
    }
  }

  if (params.mode === 'controlled_apply') {
    const expectedPhrase = `RESTORE LIVE ${record.backupNumber}`;
    if (params.confirmationPhrase !== expectedPhrase) {
      await db.insert(databaseRestoreLogs).values({
        backupId: record.id,
        backupNumberSnapshot: record.backupNumber,
        restoreMode: params.mode,
        status: 'rejected',
        confirmationPhraseUsed: params.confirmationPhrase || null,
        errorMessage: `Confirmation phrase mismatch. Required: ${expectedPhrase}`,
        initiatedBy: params.actor.id,
        completedAt: new Date(),
      });
      return {
        ok: false as const,
        status: 400,
        code: 'CONFIRMATION_REQUIRED',
        error: `Type exact confirmation phrase: ${expectedPhrase}`,
      };
    }
  }

  const loaded = await loadStoredBackupArtifact(record);
  if (!loaded.buffer) {
    return {
      ok: false as const,
      status: 422,
      code: 'ARTIFACT_UNAVAILABLE',
      error: loaded.sourceError || 'Backup artifact missing',
    };
  }

  const verified = decodeAndVerifyBackupBuffer({
    storedBuffer: loaded.buffer,
    expectedChecksumSha256: record.checksumSha256,
    expectedPayloadChecksumSha256: record.payloadChecksumSha256,
    expectedFileSizeBytes: Number(record.fileSizeBytes || 0),
    isEncrypted: toBool(record.isEncrypted),
    ivHex: loaded.ivHex,
    authTagHex: loaded.authTagHex,
    expectedCounts: record.tableCountsJson,
  });

  if (!verified.ok) {
    await db.insert(databaseRestoreLogs).values({
      backupId: record.id,
      backupNumberSnapshot: record.backupNumber,
      restoreMode: params.mode,
      status: 'failed',
      confirmationPhraseUsed: params.confirmationPhrase || null,
      errorMessage: verified.error,
      initiatedBy: params.actor.id,
      completedAt: new Date(),
    });
    return {
      ok: false as const,
      status: 422,
      code: verified.code,
      error: verified.error,
    };
  }

  // Dry run: validate compatibility + compare live vs snapshot row counts without DB writes
  if (params.mode === 'dry_run') {
    const [liveProducts, liveOrders, liveInvoices, liveJournals] = await Promise.all([
      db.select({ c: sqlCountAllInt() }).from(products),
      db.select({ c: sqlCountAllInt() }).from(orders),
      db.select({ c: sqlCountAllInt() }).from(invoices),
      db.select({ c: sqlCountAllInt() }).from(journalEntries),
    ]);

    const summary = {
      backupNumber: record.backupNumber,
      backupCreatedAt: toDateValue(record.createdAt).toISOString(),
      snapshotCounts: verified.payload.metadata.counts,
      liveCountsComparison: {
        products: {
          snapshot: verified.payload.data.products?.length ?? 0,
          live: liveProducts[0]?.c ?? 0,
        },
        orders: {
          snapshot: verified.payload.data.orders?.length ?? 0,
          live: liveOrders[0]?.c ?? 0,
        },
        invoices: {
          snapshot: verified.payload.data.invoices?.length ?? 0,
          live: liveInvoices[0]?.c ?? 0,
        },
        journalEntries: {
          snapshot: verified.payload.data.journalEntries?.length ?? 0,
          live: liveJournals[0]?.c ?? 0,
        },
      },
      checks: verified.checks,
      productionOverwritten: false,
    };

    const [logRow] = await db
      .insert(databaseRestoreLogs)
      .values({
        backupId: record.id,
        backupNumberSnapshot: record.backupNumber,
        restoreMode: 'dry_run',
        status: 'completed',
        verificationSummaryJson: summary,
        initiatedBy: params.actor.id,
        completedAt: new Date(),
      })
      .returning();

    await writeAuditLog({
      userId: params.actor.id,
      userRole: params.actor.role,
      action: 'BACKUP_RESTORE_DRY_RUN',
      entityType: 'backup',
      entityId: record.id,
      newValues: { backupNumber: record.backupNumber, restoreLogId: logRow.id },
      ipAddress: params.ipAddress || null,
    });

    return {
      ok: true as const,
      restoreLog: logRow,
      summary,
    };
  }

  // Controlled apply guardrail: never blindly wipe production DB during live shift
  if (params.mode === 'controlled_apply') {
    const reason =
      'Live in-place overwrite of active Turso production tables is disabled via web requests to protect historical financial & inventory ledgers. Use the verified Isolated Schema Restore Test to validate payload loading, then execute the documented Maintenance Window Restore Runbook.';
    const [logRow] = await db
      .insert(databaseRestoreLogs)
      .values({
        backupId: record.id,
        backupNumberSnapshot: record.backupNumber,
        restoreMode: 'controlled_apply',
        status: 'rejected',
        confirmationPhraseUsed: params.confirmationPhrase || null,
        verificationSummaryJson: {
          verifiedSnapshotValid: true,
          productionOverwritten: false,
          runbookRequired: true,
        },
        errorMessage: reason,
        initiatedBy: params.actor.id,
        completedAt: new Date(),
      })
      .returning();

    await writeAuditLog({
      userId: params.actor.id,
      userRole: params.actor.role,
      action: 'BACKUP_LIVE_RESTORE_BLOCKED_SAFEGUARD',
      entityType: 'backup',
      entityId: record.id,
      newValues: { backupNumber: record.backupNumber, restoreLogId: logRow.id },
      ipAddress: params.ipAddress || null,
    });

    return {
      ok: false as const,
      status: 409,
      code: 'MAINTENANCE_RUNBOOK_REQUIRED',
      error: reason,
      restoreLog: logRow,
    };
  }

  // isolated_schema_verify: Load & verify backup payload rows into real topological Turso/SQLite tables
  // with PRAGMA foreign_keys = ON, row parity, and double-entry accounting checks (zero production DB writes)
  const scratchClient = createClient({ url: ':memory:' });
  const scratchName = `velacore_restore_sqlite_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
  try {
    const schemaInspection = await initializeTursoCompleteSchema(scratchClient);
    // PRAGMA foreign_keys must be enabled outside a transaction on the connection
    await scratchClient.execute('PRAGMA foreign_keys = ON');
    const fkPragmaRes = await scratchClient.execute('PRAGMA foreign_keys');
    const fkEnabled = Number((fkPragmaRes.rows[0] as Record<string, unknown>)?.foreign_keys ?? 0) === 1;
    if (!fkEnabled) {
      throw new Error('Could not enable SQLite PRAGMA foreign_keys for isolated verification');
    }

    const scratchSchema = { ...tursoFoundationSchema, ...sqliteBusinessSchema };
    const scratchDb = drizzle(scratchClient, { schema: scratchSchema });

    const coerceRowForTable = (
      table: (typeof RESTORE_TABLE_ORDER)[number]['table'],
      rawRow: Record<string, unknown>
    ) => {
      const cols = getTableColumns(table);
      const out: Record<string, unknown> = {};
      for (const [colKey, colDef] of Object.entries(cols)) {
        if (!(colKey in rawRow)) continue;
        const val = rawRow[colKey];
        if (val === undefined) continue;
        if (val === null) {
          out[colKey] = null;
          continue;
        }
        const dt = (colDef as { dataType?: string }).dataType;
        if (dt === 'date') {
          out[colKey] = val instanceof Date ? val : new Date(val as string | number);
        } else if (dt === 'boolean') {
          out[colKey] = typeof val === 'boolean' ? val : Number(val) === 1 || val === 'true';
        } else if (dt === 'json' && typeof val === 'string') {
          try {
            out[colKey] = JSON.parse(val);
          } catch {
            out[colKey] = val;
          }
        } else {
          out[colKey] = val;
        }
      }
      return out;
    };

    const loadedCounts: Record<string, number> = {};
    const RESTORE_CHUNK_SIZE = 50;

    await scratchDb.transaction(async (tx) => {
      for (const spec of RESTORE_TABLE_ORDER) {
        const rawRows = verified.payload.data[spec.key];
        if (!Array.isArray(rawRows)) continue;
        if (rawRows.length === 0) {
          loadedCounts[spec.key] = 0;
          continue;
        }
        const preparedRows = rawRows.map((r) =>
          coerceRowForTable(spec.table, (r ?? {}) as Record<string, unknown>)
        );
        for (let i = 0; i < preparedRows.length; i += RESTORE_CHUNK_SIZE) {
          const chunk = preparedRows.slice(i, i + RESTORE_CHUNK_SIZE);
          await tx.insert(spec.table as never).values(chunk as never);
        }
        loadedCounts[spec.key] = preparedRows.length;
      }
    });

    // 1. Verify zero foreign-key violations across all restored tables
    const fkCheckRes = await scratchClient.execute('PRAGMA foreign_key_check');
    if (fkCheckRes.rows.length > 0) {
      throw new Error(
        `Isolated foreign_key_check failed with ${fkCheckRes.rows.length} violation(s)`
      );
    }

    // 2. Verify row count parity per relational table
    const verifiedScratchCounts: Record<string, number> = {};
    for (const spec of RESTORE_TABLE_ORDER) {
      if (!(spec.key in loadedCounts)) continue;
      const countRes = await scratchClient.execute(
        `SELECT CAST(COUNT(*) AS INTEGER) AS row_count FROM "${spec.sqlName}"`
      );
      verifiedScratchCounts[spec.key] = Number(
        (countRes.rows[0] as Record<string, unknown>)?.row_count ?? 0
      );
      if (verifiedScratchCounts[spec.key] !== loadedCounts[spec.key]) {
        throw new Error(
          `Isolated SQLite row parity mismatch for ${spec.key}: expected ${loadedCounts[spec.key]}, found ${verifiedScratchCounts[spec.key]}`
        );
      }
    }

    // 3. Verify double-entry accounting balance in restored journal entries & lines
    const unbalancedHeaderRes = await scratchClient.execute(
      `SELECT CAST(COUNT(*) AS INTEGER) AS c FROM journal_entries WHERE status = 'posted' AND total_debit_paisa != total_credit_paisa`
    );
    const unbalancedJournalHeaders = Number(
      (unbalancedHeaderRes.rows[0] as Record<string, unknown>)?.c ?? 0
    );
    if (unbalancedJournalHeaders > 0) {
      throw new Error(
        `Restored journal_entries integrity failed: ${unbalancedJournalHeaders} unbalanced posted entry(ies)`
      );
    }

    const unbalancedLinesRes = await scratchClient.execute(`
      SELECT CAST(COUNT(*) AS INTEGER) AS c
      FROM (
        SELECT journal_entry_id, SUM(debit_paisa) AS d, SUM(credit_paisa) AS cr
        FROM journal_entry_lines
        GROUP BY journal_entry_id
        HAVING d != cr
      )
    `);
    const unbalancedJournalLineGroups = Number(
      (unbalancedLinesRes.rows[0] as Record<string, unknown>)?.c ?? 0
    );
    if (unbalancedJournalLineGroups > 0) {
      throw new Error(
        `Restored journal_entry_lines integrity failed: ${unbalancedJournalLineGroups} unbalanced journal entry line group(s)`
      );
    }

    // 4. Verify multi-shop tenant assignment integrity (every non-owner has a valid assigned_shop_id)
    const unassignedSellersRes = await scratchClient.execute(
      `SELECT CAST(COUNT(*) AS INTEGER) AS c FROM users WHERE role != 'owner' AND assigned_shop_id IS NULL`
    );
    const unassignedNonOwners = Number(
      (unassignedSellersRes.rows[0] as Record<string, unknown>)?.c ?? 0
    );
    if (unassignedNonOwners > 0) {
      throw new Error(
        `Restored users integrity failed: ${unassignedNonOwners} shopkeeper(s) missing assigned_shop_id`
      );
    }

    const summary = {
      scratchSchema: scratchName,
      isolationMethod: 'sqlite_in_memory_relational_fk' as const,
      schemaVersion: verified.payload.metadata.schemaVersion ?? EXPECTED_SCHEMA_VERSION,
      schemaTablesVerified: schemaInspection.existingBusinessTables.length,
      foreignKeysEnforced: true,
      foreignKeyViolations: 0,
      unbalancedJournalHeaders: 0,
      unbalancedJournalLineGroups: 0,
      unassignedNonOwners: 0,
      accountingBalanced: true,
      scratchCleanedUp: true,
      productionOverwritten: false,
      parityMatched: true,
      tablesVerified: Object.keys(loadedCounts).length,
      totalRowsLoadedAndVerified: Object.values(loadedCounts).reduce((a, b) => a + b, 0),
      counts: verifiedScratchCounts,
    };

    const [logRow] = await db
      .insert(databaseRestoreLogs)
      .values({
        backupId: record.id,
        backupNumberSnapshot: record.backupNumber,
        restoreMode: 'isolated_schema_verify',
        status: 'completed',
        confirmationPhraseUsed: params.confirmationPhrase || null,
        verificationSummaryJson: summary,
        initiatedBy: params.actor.id,
        completedAt: new Date(),
      })
      .returning();

    await writeAuditLog({
      userId: params.actor.id,
      userRole: params.actor.role,
      action: 'BACKUP_ISOLATED_RESTORE_VERIFIED',
      entityType: 'backup',
      entityId: record.id,
      newValues: {
        backupNumber: record.backupNumber,
        isolationMethod: summary.isolationMethod,
        tablesVerified: summary.tablesVerified,
        totalRowsLoadedAndVerified: summary.totalRowsLoadedAndVerified,
        foreignKeyViolations: 0,
        accountingBalanced: true,
      },
      ipAddress: params.ipAddress || null,
    });

    return {
      ok: true as const,
      restoreLog: logRow,
      summary,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Isolated schema verification failed';
    await db.insert(databaseRestoreLogs).values({
      backupId: record.id,
      backupNumberSnapshot: record.backupNumber,
      restoreMode: 'isolated_schema_verify',
      status: 'failed',
      confirmationPhraseUsed: params.confirmationPhrase || null,
      errorMessage: msg.slice(0, 500),
      initiatedBy: params.actor.id,
      completedAt: new Date(),
    });
    return {
      ok: false as const,
      status: 500,
      code: 'ISOLATED_VERIFY_FAILED',
      error: msg,
    };
  } finally {
    try {
      scratchClient.close();
    } catch {
      // ignore close errors
    }
  }
}

export async function deleteBackupById(params: {
  backupId: number;
  actor: { id: number; role: string };
  ipAddress?: string | null;
}) {
  const db = getRuntimeDb();
  const { databaseBackups } = getRuntimeTables();
  const [record] = await db
    .select()
    .from(databaseBackups)
    .where(eq(databaseBackups.id, params.backupId))
    .limit(1);

  if (!record) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Backup record not found' };
  }

  if (record.backupStatus === 'creating') {
    return {
      ok: false as const,
      status: 409,
      code: 'BACKUP_IN_PROGRESS',
      error: 'Cannot delete a backup that is currently being created.',
    };
  }

  if (record.backupStatus === 'deleted') {
    return { ok: true as const, alreadyDeleted: true, backup: record };
  }

  if (record.storageLocation === 'r2' && record.objectKey) {
    assertNoActiveRuntimeTransaction('Delete R2 backup');
    await deleteR2ObjectStrict(record.objectKey);
  }

  const [updated] = await db
    .update(databaseBackups)
    .set({
      backupStatus: 'deleted',
      errorMessage: 'Deleted by shop owner',
    })
    .where(eq(databaseBackups.id, record.id))
    .returning();

  await writeAuditLog({
    userId: params.actor.id,
    userRole: params.actor.role,
    action: 'BACKUP_DELETED',
    entityType: 'backup',
    entityId: record.id,
    newValues: {
      backupNumber: record.backupNumber,
      storageLocation: record.storageLocation,
      objectKey: record.objectKey,
    },
    ipAddress: params.ipAddress || null,
  });

  return { ok: true as const, alreadyDeleted: false, backup: updated };
}

export async function cleanupExpiredBackups(params: {
  actorId?: number | null;
  actorRole: string;
  ipAddress?: string | null;
}) {
  assertNoActiveRuntimeTransaction('Cleanup expired R2 backups');
  const db = getRuntimeDb();
  const { databaseBackups } = getRuntimeTables();
  const now = new Date();
  const completedBackups = await db
    .select()
    .from(databaseBackups)
    .where(eq(databaseBackups.backupStatus, 'completed'))
    .orderBy(desc(databaseBackups.createdAt), desc(databaseBackups.id));

  // Keep at least the 3 newest completed backups regardless of expiry date
  const protectedIds = new Set(completedBackups.slice(0, 3).map((b) => b.id));
  const expiredCandidates = completedBackups.filter(
    (b) => !protectedIds.has(b.id) && b.expiresAt && toDateValue(b.expiresAt) <= now
  );

  let deletedCount = 0;
  let failedDeletions = 0;
  for (const b of expiredCandidates) {
    try {
      if (b.storageLocation === 'r2' && b.objectKey) {
        await deleteR2ObjectStrict(b.objectKey);
      }
      await db
        .update(databaseBackups)
        .set({
          backupStatus: 'deleted',
          errorMessage: 'Deleted by automated retention policy',
        })
        .where(and(eq(databaseBackups.id, b.id), lte(databaseBackups.expiresAt, now)));
      deletedCount += 1;
    } catch (err) {
      failedDeletions += 1;
      console.error(`Failed deleting expired backup ${b.backupNumber}:`, err);
    }
  }

  await writeAuditLog({
    userId: params.actorId ?? null,
    userRole: params.actorRole,
    action: 'BACKUP_RETENTION_CLEANUP',
    entityType: 'backup',
    entityId: 'retention',
    newValues: {
      totalCompletedScanned: completedBackups.length,
      protectedRecentCount: protectedIds.size,
      deletedCount,
      failedDeletions,
    },
    ipAddress: params.ipAddress || null,
  });

  return {
    scanned: completedBackups.length,
    protectedRecent: protectedIds.size,
    deletedCount,
    failedDeletions,
  };
}
