import type { NextRequest } from 'next/server';
import crypto from 'node:crypto';
import { desc } from 'drizzle-orm';
import { getRuntimeDb, getRuntimeTables } from '@velacore/db/runtime.ts';
import {
  EXPECTED_SCHEMA_VERSION,
  EXPECTED_SCHEMA_VERSION_KEY,
} from '@velacore/db/sqlite-init.ts';
import { sequenceCounters } from '@velacore/db/turso-schema.ts';
import { writeAuditLog } from '@velacore/server/security.ts';
import { createSystemFailureNotification } from '@velacore/server/services/automation.service.ts';
import {
  authenticateRequest,
  getClientIp,
  handleApiError,
  streamTextResponse,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  let actorUsername = 'owner';
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'backups:export',
    });
    if (!auth.ok) return auth.response;

    actorUsername = auth.auth.user.username;

    const db = getRuntimeDb();
    const {
      auditLogs,
      cashAccountMovements,
      categories,
      chartOfAccounts,
      customerNotes,
      customers,
      databaseBackups,
      databaseRestoreLogs,
      expenseCategories,
      expensePayments,
      expenses,
      inventoryBalances,
      inventoryBatches,
      inventoryMovements,
      invoices,
      journalEntries,
      journalEntryLines,
      notificationDeliveryLogs,
      notifications,
      orderItems,
      orders,
      paymentReceipts,
      payments,
      platformSettings,
      productAlertStates,
      productPriceHistory,
      products,
      purchasePayments,
      refunds,
      returnBatchAllocations,
      returnItems,
      returns,
      saleBatchAllocations,
      scheduledJobRuns,
      shopNotificationSettings,
      shopSettings,
      shops,
      stockCountItems,
      stockCounts,
      stockPurchaseBatchAllocations,
      stockPurchaseItems,
      stockPurchases,
      supplierNotes,
      suppliers,
      uploadedAssets,
      userNotificationPreferences,
      users,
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
      shopNotifRows,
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
      // Strictly exclude passwordHash & auth credentials from operational export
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
      // Asset metadata only (R2 storage keys & checksums; exclude legacy base64 blobs)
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
      db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(2000),
      db.select().from(notifications).orderBy(desc(notifications.createdAt)).limit(2000),
      db.select().from(shopNotificationSettings),
      db.select().from(userNotificationPreferences),
      db.select().from(scheduledJobRuns).orderBy(desc(scheduledJobRuns.startedAt)).limit(500),
      db.select().from(databaseBackups).orderBy(desc(databaseBackups.createdAt)).limit(500),
      db.select().from(customerNotes),
      db.select().from(inventoryBalances),
      db.select().from(productPriceHistory),
      db.select().from(productAlertStates),
      db
        .select()
        .from(notificationDeliveryLogs)
        .orderBy(desc(notificationDeliveryLogs.attemptedAt))
        .limit(2000),
      db.select().from(databaseRestoreLogs).orderBy(desc(databaseRestoreLogs.startedAt)).limit(500),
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

    const data = {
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
      shopNotificationSettings: shopNotifRows,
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
    for (const [key, rows] of Object.entries(data)) {
      counts[key] = rows.length;
    }

    const payload = {
      metadata: {
        formatVersion: 2,
        schemaVersion: EXPECTED_SCHEMA_VERSION,
        schemaVersionKey: EXPECTED_SCHEMA_VERSION_KEY,
        app: 'VelaCore',
        databaseEngine: 'Turso (libSQL)',
        exportedAt: new Date().toISOString(),
        exportedBy: auth.auth.user.username,
        counts,
      },
      data,
    };

    const jsonStr = JSON.stringify(payload, null, 2);
    const sha256 = crypto.createHash('sha256').update(jsonStr).digest('hex');

    await writeAuditLog({
      shopId: null,
      userId: auth.auth.user.id,
      userRole: auth.auth.user.role,
      action: 'DATABASE_BACKUP_EXPORTED',
      entityType: 'backup',
      entityId: sha256.slice(0, 16),
      newValues: {
        formatVersion: 2,
        schemaVersion: EXPECTED_SCHEMA_VERSION,
        counts,
        sha256,
      },
      ipAddress: getClientIp(req),
    });

    return streamTextResponse(jsonStr, 'application/json; charset=utf-8', {
      disposition: 'attachment',
      filename: `velacore-backup-${new Date().toISOString().slice(0, 10)}.json`,
      cacheControl: 'no-store',
      extraHeaders: {
        'X-Backup-SHA256': sha256,
      },
    });
  } catch (error) {
    try {
      await createSystemFailureNotification({
        title: 'Database Backup Generation Failed',
        message: `Backup export triggered by ${actorUsername} failed: ${
          error instanceof Error ? error.message.slice(0, 200) : 'Unexpected error'
        }`,
        entityType: 'backup',
        dedupKey: `backup-fail:${Math.floor(Date.now() / 60_000)}`,
      });
    } catch (notifErr) {
      console.error('Non-fatal backup alert failure:', notifErr);
    }

    return handleApiError('Next.js GET /api/backup/export error:', error, {
      fallbackMessage: 'Backup verification failed — database snapshot could not be generated',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
