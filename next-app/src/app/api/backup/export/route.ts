import type { NextRequest } from 'next/server';
import crypto from 'node:crypto';
import { desc } from 'drizzle-orm';
import { getRuntimeDb, getRuntimeTables } from '@velacore/db/runtime.ts';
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
      expenseCategories,
      expensePayments,
      expenses,
      inventoryBalances,
      inventoryBatches,
      inventoryMovements,
      invoices,
      journalEntries,
      journalEntryLines,
      orderItems,
      orders,
      paymentReceipts,
      payments,
      productPriceHistory,
      products,
      purchasePayments,
      refunds,
      returnBatchAllocations,
      returnItems,
      returns,
      saleBatchAllocations,
      shopSettings,
      stockCountItems,
      stockCounts,
      stockPurchaseBatchAllocations,
      stockPurchaseItems,
      stockPurchases,
      supplierNotes,
      suppliers,
    } = getRuntimeTables();

    const [
      catRows,
      prodRows,
      balRows,
      batchRows,
      supRows,
      supNoteRows,
      custRows,
      custNoteRows,
      ordRows,
      oiRows,
      saleAllocRows,
      invRows,
      retRows,
      riRows,
      retAllocRows,
      rfdRows,
      payRows,
      rcpRows,
      movRows,
      purRows,
      piRows,
      purAllocRows,
      purPayRows,
      phRows,
      scRows,
      sciRows,
      expRows,
      expCatRows,
      expPayRows,
      coaRows,
      jeRows,
      jelRows,
      cashMovRows,
      setRows,
      audRows,
    ] = await Promise.all([
      db.select().from(categories),
      db.select().from(products),
      db.select().from(inventoryBalances),
      db.select().from(inventoryBatches),
      db.select().from(suppliers),
      db.select().from(supplierNotes),
      db.select().from(customers),
      db.select().from(customerNotes),
      db.select().from(orders),
      db.select().from(orderItems),
      db.select().from(saleBatchAllocations),
      db.select().from(invoices),
      db.select().from(returns),
      db.select().from(returnItems),
      db.select().from(returnBatchAllocations),
      db.select().from(refunds),
      db.select().from(payments),
      db.select().from(paymentReceipts),
      db.select().from(inventoryMovements),
      db.select().from(stockPurchases),
      db.select().from(stockPurchaseItems),
      db.select().from(stockPurchaseBatchAllocations),
      db.select().from(purchasePayments),
      db.select().from(productPriceHistory),
      db.select().from(stockCounts),
      db.select().from(stockCountItems),
      db.select().from(expenses),
      db.select().from(expenseCategories),
      db.select().from(expensePayments),
      db.select().from(chartOfAccounts),
      db.select().from(journalEntries),
      db.select().from(journalEntryLines),
      db.select().from(cashAccountMovements),
      db.select().from(shopSettings),
      db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(2000),
    ]);

    const payload = {
      metadata: {
        app: 'VelaCore',
        databaseEngine: 'Turso (libSQL)',
        exportedAt: new Date().toISOString(),
        exportedBy: auth.auth.user.username,
        counts: {
          categories: catRows.length,
          products: prodRows.length,
          inventoryBalances: balRows.length,
          inventoryBatches: batchRows.length,
          suppliers: supRows.length,
          supplierNotes: supNoteRows.length,
          customers: custRows.length,
          customerNotes: custNoteRows.length,
          orders: ordRows.length,
          orderItems: oiRows.length,
          saleBatchAllocations: saleAllocRows.length,
          invoices: invRows.length,
          returns: retRows.length,
          returnItems: riRows.length,
          returnBatchAllocations: retAllocRows.length,
          refunds: rfdRows.length,
          payments: payRows.length,
          paymentReceipts: rcpRows.length,
          inventoryMovements: movRows.length,
          stockPurchases: purRows.length,
          stockPurchaseItems: piRows.length,
          stockPurchaseBatchAllocations: purAllocRows.length,
          purchasePayments: purPayRows.length,
          productPriceHistory: phRows.length,
          stockCounts: scRows.length,
          stockCountItems: sciRows.length,
          expenses: expRows.length,
          expenseCategories: expCatRows.length,
          expensePayments: expPayRows.length,
          chartOfAccounts: coaRows.length,
          journalEntries: jeRows.length,
          journalEntryLines: jelRows.length,
          cashAccountMovements: cashMovRows.length,
          auditLogs: audRows.length,
        },
      },
      data: {
        categories: catRows,
        products: prodRows,
        inventoryBalances: balRows,
        inventoryBatches: batchRows,
        suppliers: supRows,
        supplierNotes: supNoteRows,
        customers: custRows,
        customerNotes: custNoteRows,
        orders: ordRows,
        orderItems: oiRows,
        saleBatchAllocations: saleAllocRows,
        invoices: invRows,
        returns: retRows,
        returnItems: riRows,
        returnBatchAllocations: retAllocRows,
        refunds: rfdRows,
        payments: payRows,
        paymentReceipts: rcpRows,
        inventoryMovements: movRows,
        stockPurchases: purRows,
        stockPurchaseItems: piRows,
        stockPurchaseBatchAllocations: purAllocRows,
        purchasePayments: purPayRows,
        productPriceHistory: phRows,
        stockCounts: scRows,
        stockCountItems: sciRows,
        expenses: expRows,
        expenseCategories: expCatRows,
        expensePayments: expPayRows,
        chartOfAccounts: coaRows,
        journalEntries: jeRows,
        journalEntryLines: jelRows,
        cashAccountMovements: cashMovRows,
        shopSettings: setRows,
        auditLogs: audRows,
      },
    };

    const jsonStr = JSON.stringify(payload, null, 2);
    const sha256 = crypto.createHash('sha256').update(jsonStr).digest('hex');

    await writeAuditLog({
      userId: auth.auth.user.id,
      userRole: auth.auth.user.role,
      action: 'DATABASE_BACKUP_EXPORTED',
      entityType: 'backup',
      entityId: sha256.slice(0, 16),
      newValues: { counts: payload.metadata.counts, sha256 },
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
