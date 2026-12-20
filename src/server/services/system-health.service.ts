import fs from 'node:fs';
import path from 'node:path';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { sqlCountAllInt, toBool } from '../../db/dialect.ts';
import { executeRawRows, getRuntimeDb, getRuntimeTables } from '../../db/runtime.ts';
import { ensurePlatformDefaults } from '../format.ts';
import { isBackupEncryptionConfigured } from './backup.service.ts';
import { checkR2Connectivity, getStorageStatusSummary } from './image.service.ts';
import { checkTursoHealth } from './turso-health.service.ts';

let cachedAppVersion: string | null = null;
function getAppVersion(): string {
  if (cachedAppVersion) return cachedAppVersion;
  const candidates = [
    path.resolve(process.cwd(), 'package.json'),
    path.resolve(process.cwd(), '../package.json'),
  ];
  for (const pkgPath of candidates) {
    try {
      if (!fs.existsSync(pkgPath)) continue;
      const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
      if (raw.version) {
        cachedAppVersion = raw.version;
        return cachedAppVersion;
      }
    } catch {
      // continue to next candidate
    }
  }
  cachedAppVersion = '1.0.0';
  return cachedAppVersion;
}

export async function getSystemHealthOverview() {
  const db = getRuntimeDb();
  const {
    databaseBackups,
    notifications,
    platformSettings,
    scheduledJobRuns,
    sessions,
  } = getRuntimeTables();
  await ensurePlatformDefaults();
  const dbStart = Date.now();
  let dbConnected = false;
  let dbLatencyMs = 0;
  let dbSizeBytes = 0;
  let recordCounts: Record<string, number> = {};

  try {
    const [pageCountRows, pageSizeRows, countRows] = await Promise.all([
      executeRawRows<{ page_count?: number }>(db, 'PRAGMA page_count'),
      executeRawRows<{ page_size?: number }>(db, 'PRAGMA page_size'),
      executeRawRows<Record<string, string | number>>(
        db,
        sql`
          SELECT
            (SELECT CAST(COUNT(*) AS INTEGER) FROM shops) AS shops_count,
            (SELECT CAST(COUNT(*) AS INTEGER) FROM products) AS products_count,
            (SELECT CAST(COUNT(*) AS INTEGER) FROM orders) AS orders_count,
            (SELECT CAST(COUNT(*) AS INTEGER) FROM invoices) AS invoices_count,
            (SELECT CAST(COUNT(*) AS INTEGER) FROM customers) AS customers_count,
            (SELECT CAST(COUNT(*) AS INTEGER) FROM suppliers) AS suppliers_count,
            (SELECT CAST(COUNT(*) AS INTEGER) FROM inventory_batches) AS batches_count,
            (SELECT CAST(COUNT(*) AS INTEGER) FROM journal_entries) AS journals_count
        `
      ),
    ]);
    dbLatencyMs = Math.max(1, Date.now() - dbStart);
    dbConnected = true;
    dbSizeBytes = Number(pageCountRows[0]?.page_count || 0) * Number(pageSizeRows[0]?.page_size || 0);
    const row = countRows[0];
    recordCounts = {
      shops: Number(row?.shops_count || 0),
      products: Number(row?.products_count || 0),
      orders: Number(row?.orders_count || 0),
      invoices: Number(row?.invoices_count || 0),
      customers: Number(row?.customers_count || 0),
      suppliers: Number(row?.suppliers_count || 0),
      batches: Number(row?.batches_count || 0),
      journalEntries: Number(row?.journals_count || 0),
    };
  } catch {
    dbConnected = false;
    dbLatencyMs = Math.max(1, Date.now() - dbStart);
  }

  const [r2Health, tursoHealth] = await Promise.all([
    checkR2Connectivity(),
    checkTursoHealth(),
  ]);

  const [
    [platformRow],
    storageSummary,
    [lastCompletedBackup],
    [lastVerifiedBackup],
    recentJobRuns,
    recentSystemAlerts,
    [activeSessionsCountRow],
  ] = await Promise.all([
    db.select().from(platformSettings).limit(1),
    getStorageStatusSummary({ r2StatusOverride: r2Health }),
    db
      .select({
        id: databaseBackups.id,
        backupNumber: databaseBackups.backupNumber,
        backupType: databaseBackups.backupType,
        storageLocation: databaseBackups.storageLocation,
        fileSizeBytes: databaseBackups.fileSizeBytes,
        completedAt: databaseBackups.completedAt,
      })
      .from(databaseBackups)
      .where(eq(databaseBackups.backupStatus, 'completed'))
      .orderBy(desc(databaseBackups.completedAt), desc(databaseBackups.id))
      .limit(1),
    db
      .select({
        id: databaseBackups.id,
        backupNumber: databaseBackups.backupNumber,
        verifiedAt: databaseBackups.verifiedAt,
      })
      .from(databaseBackups)
      .where(
        and(
          eq(databaseBackups.backupStatus, 'completed'),
          eq(databaseBackups.verificationStatus, 'verified')
        )
      )
      .orderBy(desc(databaseBackups.verifiedAt), desc(databaseBackups.id))
      .limit(1),
    db
      .select({
        id: scheduledJobRuns.id,
        jobName: scheduledJobRuns.jobName,
        status: scheduledJobRuns.status,
        triggeredBy: scheduledJobRuns.triggeredBy,
        startedAt: scheduledJobRuns.startedAt,
        durationMs: scheduledJobRuns.durationMs,
        errorMessage: scheduledJobRuns.errorMessage,
      })
      .from(scheduledJobRuns)
      .orderBy(desc(scheduledJobRuns.startedAt), desc(scheduledJobRuns.id))
      .limit(10),
    db
      .select({
        id: notifications.id,
        title: notifications.title,
        message: notifications.message,
        severity: notifications.severity,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .where(and(eq(notifications.notificationType, 'system'), eq(notifications.severity, 'critical')))
      .orderBy(desc(notifications.createdAt))
      .limit(5),
    db
      .select({ count: sqlCountAllInt() })
      .from(sessions)
      .where(and(isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date()))),
  ]);

  return {
    application: {
      name: platformRow?.appName || 'VelaCore',
      version: getAppVersion(),
      nodeVersion: process.version,
      environment: process.env.NODE_ENV || 'development',
      timezone: platformRow?.timezone || 'Asia/Karachi',
      currency: platformRow?.currency || 'PKR',
    },
    database: {
      engine: 'Turso (libSQL / SQLite)',
      role: 'active_turso' as const,
      connected: dbConnected,
      latencyMs: dbLatencyMs,
      databaseSizeBytes: dbSizeBytes,
      recordCounts,
    },
    targetDatabase: tursoHealth,
    storage: r2Health,
    storageUsage: storageSummary,
    backups: {
      lastCompletedBackup: lastCompletedBackup || null,
      lastVerifiedBackup: lastVerifiedBackup || null,
      autoBackupEnabled: toBool(platformRow?.autoBackupEnabled),
      autoBackupFrequency: platformRow?.autoBackupFrequency || 'daily',
      backupRetentionDays: platformRow?.backupRetentionDays ?? 30,
    },
    security: {
      activeSessionsCount: activeSessionsCountRow?.count ?? 0,
      sessionTimeoutMinutes: platformRow?.sessionTimeoutMinutes ?? 720,
      maxLoginAttempts: platformRow?.maxLoginAttempts ?? 5,
    },
    configurationReadiness: {
      r2Configured: r2Health.configured,
      tursoConfigured: tursoHealth.configured,
      tursoHealthy: tursoHealth.healthy,
      cronSecretConfigured: Boolean(process.env.CRON_SECRET?.trim()),
      backupEncryptionConfigured: isBackupEncryptionConfigured(),
      ownerBootstrapSecretConfigured: Boolean(process.env.OWNER_BOOTSTRAP_SECRET?.trim()),
      smtpOrResendConfigured: Boolean(
        process.env.SMTP_HOST?.trim() || process.env.RESEND_API_KEY?.trim()
      ),
    },
    recentScheduledJobs: recentJobRuns,
    recentCriticalAlerts: recentSystemAlerts,
  };
}
