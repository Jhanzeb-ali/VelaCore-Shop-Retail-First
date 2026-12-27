import crypto from 'node:crypto';
import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { sqlCastInt, sqlCountAllInt, sqlGreatestZero, toBool, toDateValue } from '../../db/dialect.ts';
import {
  executeRawRows,
  getRuntimeDb,
  getRuntimeTables,
  getRuntimeTursoClient,
} from '../../db/runtime.ts';
import { formatQty, type AutomationJobName } from '../../shared/catalog.ts';
import { withLockLease } from '../lib/turso/primitives.ts';
import {
  diffKarachiDays,
  getDateRangeBounds,
  getKarachiDateParts,
  getKarachiDayBounds,
  shiftKarachiDays,
  todayKarachiYmd,
} from '../format.ts';
import { writeAuditLog } from '../security.ts';
import { getProductStockBreakdownMap } from './batch.service.ts';
import {
  cleanupNotifications,
  createNotification,
  ensureShopNotificationDefaults,
  evaluateProductStockNotifications,
  notifyOwners,
} from './notification.service.ts';
import {
  cleanupExpiredBackups,
  createPersistentBackup,
} from './backup.service.ts';

function formatPkrCompact(paisa: number): string {
  const rupees = paisa / 100;
  return `Rs. ${rupees.toLocaleString('en-PK', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function timingSafeEqualSecret(provided: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

async function getActiveAutomationShops(): Promise<
  Array<{ id: number; name: string; code: string }>
> {
  const db = getRuntimeDb();
  const { shops } = getRuntimeTables();
  return db
    .select({ id: shops.id, name: shops.name, code: shops.code })
    .from(shops)
    .where(eq(shops.status, 'active'));
}

export function verifyCronRequestSecret(headers: {
  authorization?: string;
  xCronSecret?: string;
}):
  | { ok: true }
  | { ok: false; status: number; code: string; error: string } {
  const expected = process.env.CRON_SECRET?.trim() || '';
  if (!expected) {
    return {
      ok: false,
      status: 503,
      code: 'CRON_SECRET_NOT_CONFIGURED',
      error: 'CRON_SECRET environment variable is not configured on the server',
    };
  }

  let provided = '';
  if (headers.xCronSecret?.trim()) {
    provided = headers.xCronSecret.trim();
  } else if (headers.authorization?.startsWith('Bearer ')) {
    provided = headers.authorization.slice('Bearer '.length).trim();
  }

  if (!provided || !timingSafeEqualSecret(provided, expected)) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED_CRON',
      error: 'Valid CRON_SECRET credentials are required to execute scheduled jobs',
    };
  }

  return { ok: true };
}

export async function runLowStockScan() {
  const db = getRuntimeDb();
  const { products, shops } = getRuntimeTables();
  const activeProducts = await db
    .select({ id: products.id, shopId: products.shopId })
    .from(products)
    .innerJoin(shops, eq(products.shopId, shops.id))
    .where(and(eq(products.status, 'active'), eq(shops.status, 'active')));

  let lowStockTriggered = 0;
  let outOfStockTriggered = 0;
  let recovered = 0;
  const scannedShopIds = new Set<number>();
  const shopErrors: Array<{ shopId: number; productId?: number; error: string }> = [];

  for (const p of activeProducts) {
    scannedShopIds.add(p.shopId);
    try {
      const res = await evaluateProductStockNotifications(p.id);
      if (res.action === 'low_stock_alert') lowStockTriggered += 1;
      else if (res.action === 'out_of_stock_alert') outOfStockTriggered += 1;
      else if (res.action === 'recovered') recovered += 1;
    } catch (err) {
      shopErrors.push({
        shopId: p.shopId,
        productId: p.id,
        error: err instanceof Error ? err.message.slice(0, 200) : 'Stock evaluation error',
      });
    }
  }

  return {
    scannedShops: scannedShopIds.size,
    scannedProducts: activeProducts.length,
    lowStockTriggered,
    outOfStockTriggered,
    recovered,
    ...(shopErrors.length > 0 ? { shopErrors } : {}),
  };
}

export async function runExpiryScan() {
  const db = getRuntimeDb();
  const { inventoryBatches, products } = getRuntimeTables();
  const activeShops = await getActiveAutomationShops();
  const todayYmd = todayKarachiYmd();

  let scannedShops = 0;
  let scannedBatches = 0;
  let expiredAlerts = 0;
  let expiringAlerts = 0;
  let missingExpiryAlerts = 0;
  let skippedShops = 0;
  const shopErrors: Array<{ shopId: number; shopName: string; error: string }> = [];

  for (const shop of activeShops) {
    try {
      const shopCfg = await ensureShopNotificationDefaults(undefined, shop.id);
      if (!shopCfg.expiryAlertsEnabled) {
        skippedShops += 1;
        continue;
      }
      scannedShops += 1;

    const windows = Array.from(new Set(shopCfg.expiryAlertDaysJson || [7, 30, 60, 90]))
      .filter((d) => Number.isInteger(d) && d > 0)
      .sort((a, b) => a - b);

    const batchRows = await db
      .select({
        id: inventoryBatches.id,
        batchNumber: inventoryBatches.batchNumber,
        productId: inventoryBatches.productId,
        productName: products.name,
        sku: products.sku,
        unit: products.unit,
        expiryDate: inventoryBatches.expiryDate,
        remainingQuantity: inventoryBatches.remainingQuantity,
        status: inventoryBatches.status,
        expiryTrackingEnabled: products.expiryTrackingEnabled,
      })
      .from(inventoryBatches)
      .innerJoin(products, eq(inventoryBatches.productId, products.id))
      .where(
        and(
          eq(inventoryBatches.shopId, shop.id),
          eq(products.status, 'active'),
          sql`${inventoryBatches.remainingQuantity} > 0`,
          inArray(inventoryBatches.status, ['active', 'expired'])
        )
      );

    scannedBatches += batchRows.length;

    for (const b of batchRows) {
      if (!b.expiryDate) {
        if (toBool(b.expiryTrackingEnabled)) {
          const res = await notifyOwners(() => ({
            shopId: shop.id,
            title: `[${shop.name}] Missing Expiry Date: ${b.productName}`,
            message: `Active batch ${b.batchNumber} (${b.sku}) in ${shop.name} has ${b.remainingQuantity} ${b.unit}(s) on hand with no expiry date recorded.`,
            notificationType: 'expiry',
            severity: 'warning',
            relatedEntityType: 'inventory_batch',
            relatedEntityId: b.id,
            actionUrl: '/owner/inventory/expiry?window=missing',
            metadataJson: {
              shopId: shop.id,
              shopName: shop.name,
              shopCode: shop.code,
              batchId: b.id,
              batchNumber: b.batchNumber,
              productId: b.productId,
              sku: b.sku,
              remainingQuantity: b.remainingQuantity,
              window: 'missing',
            },
            deduplicationKey: `expiry-missing:b${b.id}`,
          }));
          if (res.createdCount > 0) missingExpiryAlerts += 1;
        }
        continue;
      }

      const daysLeft = diffKarachiDays(todayYmd, b.expiryDate);
      if (daysLeft < 0) {
        const res = await notifyOwners(() => ({
          shopId: shop.id,
          title: `[${shop.name}] Expired Stock On Hand: ${b.productName}`,
          message: `Batch ${b.batchNumber} (${b.sku}) in ${shop.name} expired on ${b.expiryDate} (${Math.abs(daysLeft)} day(s) ago) with ${b.remainingQuantity} ${b.unit}(s) remaining. Remove or write off promptly.`,
          notificationType: 'expiry',
          severity: 'critical',
          relatedEntityType: 'inventory_batch',
          relatedEntityId: b.id,
          actionUrl: '/owner/inventory/expiry?window=expired',
          metadataJson: {
            shopId: shop.id,
            shopName: shop.name,
            shopCode: shop.code,
            batchId: b.id,
            batchNumber: b.batchNumber,
            productId: b.productId,
            sku: b.sku,
            expiryDate: b.expiryDate,
            daysLeft,
            remainingQuantity: b.remainingQuantity,
            window: 'expired',
          },
          deduplicationKey: `expiry:b${b.id}:expired`,
        }));
        if (res.createdCount > 0) expiredAlerts += 1;
        continue;
      }

      const matchedWindow = windows.find((w) => daysLeft <= w);
      if (matchedWindow !== undefined) {
        const severity = daysLeft <= 7 ? 'critical' : daysLeft <= 30 ? 'warning' : 'info';
        const whenLabel = daysLeft === 0 ? 'today' : `in ${daysLeft} day(s)`;
        const res = await notifyOwners(() => ({
          shopId: shop.id,
          title: `[${shop.name}] Expiring Within ${matchedWindow} Days: ${b.productName}`,
          message: `Batch ${b.batchNumber} (${b.sku}) in ${shop.name} expires ${whenLabel} (${b.expiryDate}) with ${b.remainingQuantity} ${b.unit}(s) remaining.`,
          notificationType: 'expiry',
          severity,
          relatedEntityType: 'inventory_batch',
          relatedEntityId: b.id,
          actionUrl: `/owner/inventory/expiry?window=${matchedWindow}`,
          metadataJson: {
            shopId: shop.id,
            shopName: shop.name,
            shopCode: shop.code,
            batchId: b.id,
            batchNumber: b.batchNumber,
            productId: b.productId,
            sku: b.sku,
            expiryDate: b.expiryDate,
            daysLeft,
            window: matchedWindow,
            remainingQuantity: b.remainingQuantity,
          },
          deduplicationKey: `expiry:b${b.id}:w${matchedWindow}`,
          }));
          if (res.createdCount > 0) expiringAlerts += 1;
        }
      }
    } catch (err) {
      shopErrors.push({
        shopId: shop.id,
        shopName: shop.name,
        error: err instanceof Error ? err.message.slice(0, 200) : 'Expiry scan error',
      });
    }
  }

  if (scannedShops === 0 && skippedShops > 0 && shopErrors.length === 0) {
    return {
      skipped: true,
      reason: 'Expiry alerts are disabled in all active shop notification settings',
      scannedShops: 0,
      scannedBatches: 0,
      expiredAlerts: 0,
      expiringAlerts: 0,
      missingExpiryAlerts: 0,
    };
  }

  return {
    scannedShops,
    scannedBatches,
    expiredAlerts,
    expiringAlerts,
    missingExpiryAlerts,
    ...(shopErrors.length > 0 ? { shopErrors } : {}),
  };
}

export async function runPendingRefundsScan() {
  const db = getRuntimeDb();
  const { returns, orders, customers } = getRuntimeTables();
  const activeShops = await getActiveAutomationShops();
  const todayYmd = todayKarachiYmd();

  let scannedShops = 0;
  let skippedShops = 0;
  let overdueReturnsCount = 0;
  let notificationsCreated = 0;
  const shopErrors: Array<{ shopId: number; shopName: string; error: string }> = [];

  for (const shop of activeShops) {
    try {
      const shopCfg = await ensureShopNotificationDefaults(undefined, shop.id);
      if (!shopCfg.pendingRefundAlertsEnabled) {
        skippedShops += 1;
        continue;
      }
      scannedShops += 1;

    const cutoff = new Date(Date.now() - shopCfg.pendingRefundAlertHours * 3_600_000);
    const openReturns = await db
      .select({
        id: returns.id,
        returnNumber: returns.returnNumber,
        invoiceNumber: returns.invoiceNumber,
        sellerId: returns.sellerId,
        customerName: sql<string>`coalesce(${orders.customerNameSnapshot}, ${customers.name})`,
        refundStatus: returns.refundStatus,
        totalRefundPaisa: returns.totalRefundPaisa,
        refundedAmountPaisa: returns.refundedAmountPaisa,
        createdAt: returns.createdAt,
      })
      .from(returns)
      .innerJoin(orders, eq(returns.orderId, orders.id))
      .innerJoin(customers, eq(returns.customerId, customers.id))
      .where(
        and(
          eq(returns.shopId, shop.id),
          inArray(returns.refundStatus, ['pending', 'partial']),
          lte(returns.createdAt, cutoff)
        )
      );

    overdueReturnsCount += openReturns.length;

    for (const r of openReturns) {
      const remainingPaisa = Math.max(0, r.totalRefundPaisa - r.refundedAmountPaisa);
      if (remainingPaisa <= 0) continue;

      const ageHours = Math.max(1, Math.round((Date.now() - toDateValue(r.createdAt).getTime()) / 3_600_000));
      const dedupKey = `pending-refund:r${r.id}:${todayYmd}`;

      const ownerRes = await notifyOwners(() => ({
        shopId: shop.id,
        title: `[${shop.name}] Pending Refund Overdue: ${r.returnNumber}`,
        message: `Return ${r.returnNumber} (${r.invoiceNumber}, ${r.customerName}) in ${shop.name} still has ${formatPkrCompact(remainingPaisa)} awaiting refund payout after ${ageHours} hour(s).`,
        notificationType: 'refunds',
        severity: ageHours >= shopCfg.pendingRefundAlertHours * 2 ? 'critical' : 'warning',
        relatedEntityType: 'return',
        relatedEntityId: r.id,
        actionUrl: `/owner/returns/${r.id}`,
        metadataJson: {
          shopId: shop.id,
          shopName: shop.name,
          shopCode: shop.code,
          returnId: r.id,
          returnNumber: r.returnNumber,
          invoiceNumber: r.invoiceNumber,
          refundStatus: r.refundStatus,
          remainingPaisa,
          ageHours,
        },
        deduplicationKey: dedupKey,
      }));
      notificationsCreated += ownerRes.createdCount;

      // Originating shopkeeper receives scoped operational reminder only for their own return
      const sellerRes = await createNotification({
        recipientUserId: r.sellerId,
        shopId: shop.id,
        title: `Pending Refund Reminder: ${r.returnNumber}`,
        message: `Your return ${r.returnNumber} (${r.invoiceNumber}) has ${formatPkrCompact(remainingPaisa)} remaining in ${r.refundStatus} refund status (${ageHours}h old).`,
        notificationType: 'refunds',
        severity: 'warning',
        relatedEntityType: 'return',
        relatedEntityId: r.id,
        actionUrl: `/seller/returns/${r.id}`,
        metadataJson: {
          shopId: shop.id,
          shopName: shop.name,
          returnId: r.id,
          returnNumber: r.returnNumber,
          remainingPaisa,
          ageHours,
        },
        deduplicationKey: dedupKey,
      });
      if (sellerRes.created) notificationsCreated += 1;
      }
    } catch (err) {
      shopErrors.push({
        shopId: shop.id,
        shopName: shop.name,
        error: err instanceof Error ? err.message.slice(0, 200) : 'Pending refund scan error',
      });
    }
  }

  if (scannedShops === 0 && skippedShops > 0 && shopErrors.length === 0) {
    return {
      skipped: true,
      reason: 'Pending refund alerts are disabled in all active shop notification settings',
      scannedShops: 0,
      overdueReturnsCount: 0,
      notificationsCreated: 0,
    };
  }

  return {
    scannedShops,
    overdueReturnsCount,
    notificationsCreated,
    ...(shopErrors.length > 0 ? { shopErrors } : {}),
  };
}

export async function runOutstandingBalancesScan() {
  const db = getRuntimeDb();
  const { orders, customers, stockPurchases, suppliers } = getRuntimeTables();
  const activeShops = await getActiveAutomationShops();
  const todayYmd = todayKarachiYmd();

  let customerAlerts = 0;
  let supplierAlerts = 0;
  const shopErrors: Array<{ shopId: number; shopName: string; error: string }> = [];

  for (const shop of activeShops) {
    try {
      const shopCfg = await ensureShopNotificationDefaults(undefined, shop.id);

    if (shopCfg.customerBalanceAlertsEnabled) {
      const unpaidOrders = await db
        .select({
          customerId: orders.customerId,
          customerName: customers.name,
          customerPhone: customers.phone,
          grandTotalPaisa: orders.grandTotalPaisa,
          returnedAmountPaisa: orders.returnedAmountPaisa,
          paidAmountPaisa: orders.paidAmountPaisa,
          soldAt: orders.soldAt,
        })
        .from(orders)
        .innerJoin(customers, eq(orders.customerId, customers.id))
        .where(
          and(
            eq(orders.shopId, shop.id),
            eq(orders.orderStatus, 'completed'),
            eq(customers.isWalkIn, false),
            sql`${sqlGreatestZero(sql`${orders.grandTotalPaisa} - ${orders.returnedAmountPaisa} - ${orders.paidAmountPaisa}`)} > 0`
          )
        );

      const byCustomer = new Map<
        number,
        {
          customerName: string;
          customerPhone: string | null;
          totalOutstandingPaisa: number;
          unpaidOrderCount: number;
          oldestSoldAt: Date;
        }
      >();

      for (const o of unpaidOrders) {
        const rem = Math.max(0, o.grandTotalPaisa - o.returnedAmountPaisa - o.paidAmountPaisa);
        if (rem <= 0) continue;
        const soldAt = toDateValue(o.soldAt);
        const existing = byCustomer.get(o.customerId);
        if (!existing) {
          byCustomer.set(o.customerId, {
            customerName: o.customerName,
            customerPhone: o.customerPhone,
            totalOutstandingPaisa: rem,
            unpaidOrderCount: 1,
            oldestSoldAt: soldAt,
          });
        } else {
          existing.totalOutstandingPaisa += rem;
          existing.unpaidOrderCount += 1;
          if (soldAt < existing.oldestSoldAt) {
            existing.oldestSoldAt = soldAt;
          }
        }
      }

      for (const [customerId, summary] of byCustomer.entries()) {
        const oldestYmd = getKarachiDateParts(summary.oldestSoldAt).ymdDashed;
        const daysOverdue = diffKarachiDays(oldestYmd, todayYmd);
        const exceedsThreshold =
          summary.totalOutstandingPaisa >= shopCfg.customerBalanceThresholdPaisa;
        const exceedsDays = daysOverdue >= shopCfg.customerOverdueDays;

        if (exceedsThreshold || exceedsDays) {
          const res = await notifyOwners(() => ({
            shopId: shop.id,
            title: `[${shop.name}] Customer Balance Alert: ${summary.customerName}`,
            message: `${summary.customerName} (${shop.name}) has ${formatPkrCompact(summary.totalOutstandingPaisa)} outstanding across ${summary.unpaidOrderCount} order(s) (oldest invoice: ${daysOverdue} day(s) ago).`,
            notificationType: 'customers',
            severity: exceedsDays && exceedsThreshold ? 'critical' : 'warning',
            relatedEntityType: 'customer',
            relatedEntityId: customerId,
            actionUrl: '/owner/customers',
            metadataJson: {
              shopId: shop.id,
              shopName: shop.name,
              shopCode: shop.code,
              customerId,
              totalOutstandingPaisa: summary.totalOutstandingPaisa,
              unpaidOrderCount: summary.unpaidOrderCount,
              daysOverdue,
            },
            deduplicationKey: `customer-due:s${shop.id}:c${customerId}:${todayYmd}`,
          }));
          customerAlerts += res.createdCount;
        }
      }
    }

    if (shopCfg.supplierAlertsEnabled) {
      const unpaidPurchases = await db
        .select({
          purchaseId: stockPurchases.id,
          purchaseNumber: stockPurchases.purchaseNumber,
          supplierId: stockPurchases.supplierId,
          supplierName: sql<string>`coalesce(${suppliers.name}, ${stockPurchases.supplierName}, 'Supplier')`,
          totalAmountPaisa: stockPurchases.totalAmountPaisa,
          paidAmountPaisa: stockPurchases.paidAmountPaisa,
          receivedAt: stockPurchases.receivedAt,
          purchaseDate: stockPurchases.purchaseDate,
        })
        .from(stockPurchases)
        .leftJoin(suppliers, eq(stockPurchases.supplierId, suppliers.id))
        .where(
          and(
            eq(stockPurchases.shopId, shop.id),
            eq(stockPurchases.purchaseStatus, 'received'),
            sql`${sqlGreatestZero(sql`${stockPurchases.totalAmountPaisa} - ${stockPurchases.paidAmountPaisa}`)} > 0`
          )
        );

      const bySupplierKey = new Map<
        string,
        {
          supplierId: number | null;
          supplierName: string;
          totalPayablePaisa: number;
          unpaidPurchaseCount: number;
          oldestDate: Date;
        }
      >();

      for (const p of unpaidPurchases) {
        const rem = Math.max(0, p.totalAmountPaisa - p.paidAmountPaisa);
        if (rem <= 0) continue;
        const key = p.supplierId ? `s${p.supplierId}` : `p${p.purchaseId}`;
        const effectiveDate = toDateValue(p.receivedAt ?? p.purchaseDate);
        const existing = bySupplierKey.get(key);
        if (!existing) {
          bySupplierKey.set(key, {
            supplierId: p.supplierId,
            supplierName: p.supplierName,
            totalPayablePaisa: rem,
            unpaidPurchaseCount: 1,
            oldestDate: effectiveDate,
          });
        } else {
          existing.totalPayablePaisa += rem;
          existing.unpaidPurchaseCount += 1;
          if (effectiveDate < existing.oldestDate) {
            existing.oldestDate = effectiveDate;
          }
        }
      }

      for (const [key, summary] of bySupplierKey.entries()) {
        const oldestYmd = getKarachiDateParts(summary.oldestDate).ymdDashed;
        const daysPending = diffKarachiDays(oldestYmd, todayYmd);
        const exceedsThreshold =
          summary.totalPayablePaisa >= shopCfg.supplierBalanceThresholdPaisa;
        const exceedsDays = daysPending >= shopCfg.supplierPaymentAlertDays;

        if (exceedsThreshold || exceedsDays) {
          const res = await notifyOwners(() => ({
            shopId: shop.id,
            title: `[${shop.name}] Supplier Payable Due: ${summary.supplierName}`,
            message: `Outstanding payable to ${summary.supplierName} (${shop.name}) is ${formatPkrCompact(summary.totalPayablePaisa)} across ${summary.unpaidPurchaseCount} received purchase(s) (oldest: ${daysPending} day(s) ago).`,
            notificationType: 'suppliers',
            severity: exceedsDays && exceedsThreshold ? 'critical' : 'warning',
            relatedEntityType: summary.supplierId ? 'supplier' : 'stock_purchase',
            relatedEntityId: summary.supplierId ?? key,
            actionUrl: '/owner/suppliers',
            metadataJson: {
              shopId: shop.id,
              shopName: shop.name,
              shopCode: shop.code,
              supplierId: summary.supplierId,
              totalPayablePaisa: summary.totalPayablePaisa,
              unpaidPurchaseCount: summary.unpaidPurchaseCount,
              daysPending,
            },
            deduplicationKey: `supplier-due:s${shop.id}:${key}:${todayYmd}`,
          }));
          supplierAlerts += res.createdCount;
        }
      }
    }
    } catch (err) {
      shopErrors.push({
        shopId: shop.id,
        shopName: shop.name,
        error: err instanceof Error ? err.message.slice(0, 200) : 'Balance scan error',
      });
    }
  }

  return {
    scannedShops: activeShops.length,
    customerAlerts,
    supplierAlerts,
    ...(shopErrors.length > 0 ? { shopErrors } : {}),
  };
}

export async function generateDailySummary() {
  const db = getRuntimeDb();
  const { orders, returns, payments, stockPurchases, products, inventoryBalances } = getRuntimeTables();
  const activeShops = await getActiveAutomationShops();
  const todayYmd = todayKarachiYmd();
  const { start, end } = getKarachiDayBounds(todayYmd);
  const plus30 = shiftKarachiDays(todayYmd, 30);

  let notificationsCreated = 0;
  let deduplicated = 0;
  let skippedShops = 0;
  const shopSummaries: Array<Record<string, unknown>> = [];
  const shopErrors: Array<{ shopId: number; shopName: string; error: string }> = [];

  for (const shop of activeShops) {
    try {
      const shopCfg = await ensureShopNotificationDefaults(undefined, shop.id);
      if (!shopCfg.dailySummaryEnabled) {
        skippedShops += 1;
        continue;
      }

    const [
      [salesRow],
      [returnsRow],
      [collectionsRow],
      [pendingRefundsRow],
      [custReceivablesRow],
      [supPayablesRow],
      activeProds,
      breakdownMap,
      batchAlertsRow,
    ] = await Promise.all([
      db
        .select({
          orderCount: sqlCountAllInt(),
          grossSalesPaisa: sqlCastInt(sql`coalesce(sum(${orders.grandTotalPaisa}), 0)`),
        })
        .from(orders)
        .where(
          and(
            eq(orders.shopId, shop.id),
            eq(orders.orderStatus, 'completed'),
            gte(orders.soldAt, start),
            lte(orders.soldAt, end)
          )
        ),
      db
        .select({
          returnCount: sqlCountAllInt(),
          returnsPaisa: sqlCastInt(sql`coalesce(sum(${returns.totalRefundPaisa}), 0)`),
        })
        .from(returns)
        .where(
          and(
            eq(returns.shopId, shop.id),
            gte(returns.createdAt, start),
            lte(returns.createdAt, end)
          )
        ),
      db
        .select({
          collectionsPaisa: sqlCastInt(sql`coalesce(sum(${payments.amountPaisa}), 0)`),
        })
        .from(payments)
        .where(
          and(
            eq(payments.shopId, shop.id),
            gte(payments.receivedAt, start),
            lte(payments.receivedAt, end),
            eq(payments.entryType, 'payment'),
            inArray(payments.transactionType, ['sale_payment', 'partial_payment'])
          )
        ),
      db
        .select({
          count: sqlCountAllInt(),
          remainingPaisa: sqlCastInt(
            sql`coalesce(sum(${sqlGreatestZero(sql`${returns.totalRefundPaisa} - ${returns.refundedAmountPaisa}`)}), 0)`
          ),
        })
        .from(returns)
        .where(and(eq(returns.shopId, shop.id), inArray(returns.refundStatus, ['pending', 'partial']))),
      db
        .select({
          receivablesPaisa: sqlCastInt(
            sql`coalesce(sum(${sqlGreatestZero(sql`${orders.grandTotalPaisa} - ${orders.returnedAmountPaisa} - ${orders.paidAmountPaisa}`)}), 0)`
          ),
        })
        .from(orders)
        .where(and(eq(orders.shopId, shop.id), eq(orders.orderStatus, 'completed'))),
      db
        .select({
          payablesPaisa: sqlCastInt(
            sql`coalesce(sum(${sqlGreatestZero(sql`${stockPurchases.totalAmountPaisa} - ${stockPurchases.paidAmountPaisa}`)}), 0)`
          ),
        })
        .from(stockPurchases)
        .where(and(eq(stockPurchases.shopId, shop.id), eq(stockPurchases.purchaseStatus, 'received'))),
      db
        .select({
          id: products.id,
          minStockLevel: products.minStockLevel,
          balanceQty: inventoryBalances.quantityOnHand,
          currentQty: products.currentQty,
        })
        .from(products)
        .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
        .where(and(eq(products.shopId, shop.id), eq(products.status, 'active'))),
      getProductStockBreakdownMap(db, undefined, { shopId: shop.id }),
      executeRawRows<{ expired_batches?: number; expiring_30d_batches?: number }>(
        db,
        sql`
          SELECT
            CAST(COUNT(*) FILTER (
              WHERE remaining_quantity > 0
                AND ((status = 'expired') OR (status = 'active' AND expiry_date IS NOT NULL AND expiry_date < ${todayYmd}))
            ) AS INTEGER) AS expired_batches,
            CAST(COUNT(*) FILTER (
              WHERE status = 'active' AND remaining_quantity > 0
                AND expiry_date IS NOT NULL AND expiry_date >= ${todayYmd} AND expiry_date <= ${plus30}
            ) AS INTEGER) AS expiring_30d_batches
          FROM inventory_batches
          WHERE shop_id = ${shop.id}
        `
      ).then((rows) => rows[0]),
    ]);

    let lowStockCount = 0;
    let outOfStockCount = 0;
    for (const p of activeProds) {
      const qty = breakdownMap.get(p.id)?.saleableQty ?? Math.max(0, p.balanceQty ?? p.currentQty);
      const threshold =
        shopCfg.lowStockThresholdOverride !== null && shopCfg.lowStockThresholdOverride !== undefined
          ? shopCfg.lowStockThresholdOverride
          : p.minStockLevel;
      if (qty <= 0) outOfStockCount += 1;
      else if (threshold > 0 && qty <= threshold) lowStockCount += 1;
    }

    const grossSalesPaisa = Number(salesRow?.grossSalesPaisa || 0);
    const returnsPaisa = Number(returnsRow?.returnsPaisa || 0);
    const netSalesPaisa = grossSalesPaisa - returnsPaisa;
    const collectionsPaisa = Number(collectionsRow?.collectionsPaisa || 0);
    const pendingRefundsCount = Number(pendingRefundsRow?.count || 0);
    const pendingRefundsPaisa = Number(pendingRefundsRow?.remainingPaisa || 0);
    const customerReceivablesPaisa = Number(custReceivablesRow?.receivablesPaisa || 0);
    const supplierPayablesPaisa = Number(supPayablesRow?.payablesPaisa || 0);
    const expiredBatchesCount = Number(batchAlertsRow?.expired_batches || 0);
    const expiring30dCount = Number(batchAlertsRow?.expiring_30d_batches || 0);

    const summaryPayload = {
      shopId: shop.id,
      shopName: shop.name,
      shopCode: shop.code,
      dateKarachi: todayYmd,
      orderCount: salesRow?.orderCount || 0,
      grossSalesPaisa,
      returnCount: returnsRow?.returnCount || 0,
      returnsPaisa,
      netSalesPaisa,
      collectionsPaisa,
      pendingRefundsCount,
      pendingRefundsPaisa,
      lowStockCount,
      outOfStockCount,
      expiredBatchesCount,
      expiring30dCount,
      customerReceivablesPaisa,
      supplierPayablesPaisa,
    };

    const res = await notifyOwners(() => ({
      shopId: shop.id,
      title: `[${shop.name}] Daily Business Summary (${todayYmd})`,
      message:
        `Orders: ${summaryPayload.orderCount} · Gross Sales: ${formatPkrCompact(grossSalesPaisa)} · ` +
        `Returns: ${formatPkrCompact(returnsPaisa)} · Net Sales: ${formatPkrCompact(netSalesPaisa)} · ` +
        `Collections: ${formatPkrCompact(collectionsPaisa)} · Pending Refunds: ${pendingRefundsCount} (${formatPkrCompact(pendingRefundsPaisa)}) · ` +
        `Low/Out Stock: ${lowStockCount}/${outOfStockCount} · Expiry Risk (<=30d/Exp): ${expiring30dCount}/${expiredBatchesCount} · ` +
        `Receivables: ${formatPkrCompact(customerReceivablesPaisa)} · Supplier Payables: ${formatPkrCompact(supplierPayablesPaisa)}.`,
      notificationType: 'accounting',
      severity: 'info',
      relatedEntityType: 'daily_summary',
      relatedEntityId: `${shop.code}:${todayYmd}`,
      actionUrl: '/owner/dashboard',
      metadataJson: summaryPayload,
      summaryKind: 'daily',
      deduplicationKey: `daily-summary:s${shop.id}:${todayYmd}`,
    }));

    notificationsCreated += res.createdCount;
    deduplicated += res.deduplicatedCount;
    shopSummaries.push(summaryPayload);
    } catch (err) {
      shopErrors.push({
        shopId: shop.id,
        shopName: shop.name,
        error: err instanceof Error ? err.message.slice(0, 200) : 'Daily summary error',
      });
    }
  }

  if (shopSummaries.length === 0 && skippedShops > 0 && shopErrors.length === 0) {
    return {
      skipped: true,
      reason: 'Daily summary is disabled in all active shop notification settings',
    };
  }

  return {
    dateKarachi: todayYmd,
    shopsProcessed: shopSummaries.length,
    notificationsCreated,
    deduplicated,
    shops: shopSummaries,
    ...(shopErrors.length > 0 ? { shopErrors } : {}),
  };
}

export async function generateWeeklySummary() {
  const db = getRuntimeDb();
  const { orders, returns, payments, orderItems, stockPurchases, products, inventoryBalances } = getRuntimeTables();
  const activeShops = await getActiveAutomationShops();
  const bounds = getDateRangeBounds('last7days');
  const todayYmd = bounds.endYmd;
  const plus30 = shiftKarachiDays(todayYmd, 30);

  let notificationsCreated = 0;
  let deduplicated = 0;
  let skippedShops = 0;
  const shopSummaries: Array<Record<string, unknown>> = [];
  const shopErrors: Array<{ shopId: number; shopName: string; error: string }> = [];

  for (const shop of activeShops) {
    try {
      const shopCfg = await ensureShopNotificationDefaults(undefined, shop.id);
      if (!shopCfg.weeklySummaryEnabled) {
        skippedShops += 1;
        continue;
      }

    const [
      [salesRow],
      [returnsRow],
      [collectionsRow],
      topProducts,
      [custReceivablesRow],
      [supPayablesRow],
      activeProds,
      breakdownMap,
      batchAlertsRow,
    ] = await Promise.all([
      db
        .select({
          orderCount: sqlCountAllInt(),
          grossSalesPaisa: sqlCastInt(sql`coalesce(sum(${orders.grandTotalPaisa}), 0)`),
        })
        .from(orders)
        .where(
          and(
            eq(orders.shopId, shop.id),
            eq(orders.orderStatus, 'completed'),
            gte(orders.soldAt, bounds.start),
            lte(orders.soldAt, bounds.end)
          )
        ),
      db
        .select({
          returnCount: sqlCountAllInt(),
          returnsPaisa: sqlCastInt(sql`coalesce(sum(${returns.totalRefundPaisa}), 0)`),
        })
        .from(returns)
        .where(
          and(
            eq(returns.shopId, shop.id),
            gte(returns.createdAt, bounds.start),
            lte(returns.createdAt, bounds.end)
          )
        ),
      db
        .select({
          collectionsPaisa: sqlCastInt(sql`coalesce(sum(${payments.amountPaisa}), 0)`),
        })
        .from(payments)
        .where(
          and(
            eq(payments.shopId, shop.id),
            gte(payments.receivedAt, bounds.start),
            lte(payments.receivedAt, bounds.end),
            eq(payments.entryType, 'payment'),
            inArray(payments.transactionType, ['sale_payment', 'partial_payment'])
          )
        ),
      db
        .select({
          productName: orderItems.productNameSnapshot,
          unitsSold: sql<number>`ROUND(coalesce(sum(${orderItems.quantity}), 0), 3)`,
          revenuePaisa: sqlCastInt(sql`coalesce(sum(${orderItems.netLineTotalPaisa}), 0)`),
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(
          and(
            eq(orders.shopId, shop.id),
            eq(orders.orderStatus, 'completed'),
            gte(orders.soldAt, bounds.start),
            lte(orders.soldAt, bounds.end)
          )
        )
        .groupBy(orderItems.productId, orderItems.productNameSnapshot)
        .orderBy(desc(sql`coalesce(sum(${orderItems.netLineTotalPaisa}), 0)`))
        .limit(3),
      db
        .select({
          receivablesPaisa: sqlCastInt(
            sql`coalesce(sum(${sqlGreatestZero(sql`${orders.grandTotalPaisa} - ${orders.returnedAmountPaisa} - ${orders.paidAmountPaisa}`)}), 0)`
          ),
        })
        .from(orders)
        .where(and(eq(orders.shopId, shop.id), eq(orders.orderStatus, 'completed'))),
      db
        .select({
          payablesPaisa: sqlCastInt(
            sql`coalesce(sum(${sqlGreatestZero(sql`${stockPurchases.totalAmountPaisa} - ${stockPurchases.paidAmountPaisa}`)}), 0)`
          ),
        })
        .from(stockPurchases)
        .where(and(eq(stockPurchases.shopId, shop.id), eq(stockPurchases.purchaseStatus, 'received'))),
      db
        .select({
          id: products.id,
          minStockLevel: products.minStockLevel,
          balanceQty: inventoryBalances.quantityOnHand,
          currentQty: products.currentQty,
        })
        .from(products)
        .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
        .where(and(eq(products.shopId, shop.id), eq(products.status, 'active'))),
      getProductStockBreakdownMap(db, undefined, { shopId: shop.id }),
      executeRawRows<{ expired_batches?: number; expiring_30d_batches?: number }>(
        db,
        sql`
          SELECT
            CAST(COUNT(*) FILTER (
              WHERE remaining_quantity > 0
                AND ((status = 'expired') OR (status = 'active' AND expiry_date IS NOT NULL AND expiry_date < ${todayYmd}))
            ) AS INTEGER) AS expired_batches,
            CAST(COUNT(*) FILTER (
              WHERE status = 'active' AND remaining_quantity > 0
                AND expiry_date IS NOT NULL AND expiry_date >= ${todayYmd} AND expiry_date <= ${plus30}
            ) AS INTEGER) AS expiring_30d_batches
          FROM inventory_batches
          WHERE shop_id = ${shop.id}
        `
      ).then((rows) => rows[0]),
    ]);

    let lowStockCount = 0;
    let outOfStockCount = 0;
    for (const p of activeProds) {
      const qty = breakdownMap.get(p.id)?.saleableQty ?? Math.max(0, p.balanceQty ?? p.currentQty);
      const threshold =
        shopCfg.lowStockThresholdOverride !== null && shopCfg.lowStockThresholdOverride !== undefined
          ? shopCfg.lowStockThresholdOverride
          : p.minStockLevel;
      if (qty <= 0) outOfStockCount += 1;
      else if (threshold > 0 && qty <= threshold) lowStockCount += 1;
    }

    const grossSalesPaisa = Number(salesRow?.grossSalesPaisa || 0);
    const returnsPaisa = Number(returnsRow?.returnsPaisa || 0);
    const netSalesPaisa = grossSalesPaisa - returnsPaisa;
    const collectionsPaisa = Number(collectionsRow?.collectionsPaisa || 0);
    const customerReceivablesPaisa = Number(custReceivablesRow?.receivablesPaisa || 0);
    const supplierPayablesPaisa = Number(supPayablesRow?.payablesPaisa || 0);
    const bestSellersText =
      topProducts.length > 0
        ? topProducts.map((t) => `${t.productName} (${formatQty(t.unitsSold)}u)`).join(', ')
        : 'None';

    const summaryPayload = {
      shopId: shop.id,
      shopName: shop.name,
      shopCode: shop.code,
      startYmd: bounds.startYmd,
      endYmd: bounds.endYmd,
      orderCount: salesRow?.orderCount || 0,
      grossSalesPaisa,
      returnCount: returnsRow?.returnCount || 0,
      returnsPaisa,
      netSalesPaisa,
      collectionsPaisa,
      topProducts: topProducts.map((t) => ({
        productName: t.productName,
        unitsSold: t.unitsSold,
        revenuePaisa: Number(t.revenuePaisa || 0),
      })),
      lowStockCount,
      outOfStockCount,
      expiredBatchesCount: Number(batchAlertsRow?.expired_batches || 0),
      expiring30dCount: Number(batchAlertsRow?.expiring_30d_batches || 0),
      customerReceivablesPaisa,
      supplierPayablesPaisa,
    };

    const res = await notifyOwners(() => ({
      shopId: shop.id,
      title: `[${shop.name}] Weekly Summary (${bounds.startYmd} to ${bounds.endYmd})`,
      message:
        `7-Day Orders: ${summaryPayload.orderCount} · Gross: ${formatPkrCompact(grossSalesPaisa)} · ` +
        `Returns: ${formatPkrCompact(returnsPaisa)} · Net Sales: ${formatPkrCompact(netSalesPaisa)} · ` +
        `Collections: ${formatPkrCompact(collectionsPaisa)} · Top Products: ${bestSellersText} · ` +
        `Stock Alerts (Low/Out): ${lowStockCount}/${outOfStockCount} · Receivables: ${formatPkrCompact(customerReceivablesPaisa)} · ` +
        `Payables: ${formatPkrCompact(supplierPayablesPaisa)}.`,
      notificationType: 'accounting',
      severity: 'info',
      relatedEntityType: 'weekly_summary',
      relatedEntityId: `${shop.code}:${bounds.startYmd}_${bounds.endYmd}`,
      actionUrl: '/owner/dashboard',
      metadataJson: summaryPayload,
      summaryKind: 'weekly',
      deduplicationKey: `weekly-summary:s${shop.id}:${bounds.endYmd}`,
    }));

    notificationsCreated += res.createdCount;
    deduplicated += res.deduplicatedCount;
    shopSummaries.push(summaryPayload);
    } catch (err) {
      shopErrors.push({
        shopId: shop.id,
        shopName: shop.name,
        error: err instanceof Error ? err.message.slice(0, 200) : 'Weekly summary error',
      });
    }
  }

  if (shopSummaries.length === 0 && skippedShops > 0 && shopErrors.length === 0) {
    return {
      skipped: true,
      reason: 'Weekly summary is disabled in all active shop notification settings',
    };
  }

  return {
    startYmd: bounds.startYmd,
    endYmd: bounds.endYmd,
    shopsProcessed: shopSummaries.length,
    notificationsCreated,
    deduplicated,
    shops: shopSummaries,
    ...(shopErrors.length > 0 ? { shopErrors } : {}),
  };
}

export async function runScheduledJob(
  jobName: AutomationJobName,
  options: {
    triggeredBy: 'cron' | 'manual';
    triggeredByUserId?: number | null;
    ipAddress?: string | null;
    force?: boolean;
  }
) {
  const db = getRuntimeDb();
  const { scheduledJobRuns, platformSettings } = getRuntimeTables();
  const lockKey = `velacore_job:${jobName}`;
  const runKey = `${jobName}:${todayKarachiYmd()}:${crypto.randomUUID().slice(0, 8)}`;
  const startedAt = new Date();

  const recordSkippedLocked = async () => {
    const [skippedRow] = await db
      .insert(scheduledJobRuns)
      .values({
        jobName,
        runKey,
        status: 'skipped_locked',
        triggeredBy: options.triggeredBy,
        triggeredByUserId: options.triggeredByUserId ?? null,
        startedAt,
        completedAt: new Date(),
        durationMs: 0,
        summaryJson: { reason: 'Another execution of this job is already running' },
      })
      .returning();

    return {
      ok: true as const,
      status: 200 as const,
      skippedLocked: true,
      jobRun: skippedRow,
      summary: skippedRow.summaryJson,
    };
  };

  const executeLockedScheduledJob = async () => {
    const [jobRow] = await db
      .insert(scheduledJobRuns)
      .values({
        jobName,
        runKey,
        status: 'running',
        triggeredBy: options.triggeredBy,
        triggeredByUserId: options.triggeredByUserId ?? null,
        startedAt,
      })
      .returning();

    await writeAuditLog({
      userId: options.triggeredByUserId ?? null,
      userRole: options.triggeredBy === 'manual' ? 'owner' : 'system',
      action: 'SCHEDULED_JOB_STARTED',
      entityType: 'scheduled_job',
      entityId: jobRow.id,
      newValues: { jobName, runKey, triggeredBy: options.triggeredBy },
      ipAddress: options.ipAddress ?? null,
    });

    try {
      let summary: Record<string, unknown> = {};

      if (jobName === 'daily-scan') {
        const lowStock = await runLowStockScan();
        const expiry = await runExpiryScan();
        const pendingRefunds = await runPendingRefundsScan();
        const balances = await runOutstandingBalancesScan();
        const dailySummary = await generateDailySummary();
        summary = {
          lowStock,
          expiry,
          pendingRefunds,
          balances,
          dailySummary,
        };
      } else if (jobName === 'weekly-summary') {
        summary = await generateWeeklySummary();
      } else if (jobName === 'expiry-scan') {
        summary = await runExpiryScan();
      } else if (jobName === 'outstanding-balances') {
        const pendingRefunds = await runPendingRefundsScan();
        const balances = await runOutstandingBalancesScan();
        summary = { pendingRefunds, balances };
      } else if (jobName === 'notification-cleanup') {
        const expiredRes = await cleanupNotifications({
          mode: 'expired',
          scope: 'global',
          triggeredBy: options.triggeredBy,
          ipAddress: options.ipAddress ?? null,
        });
        const oldReadRes = await cleanupNotifications({
          mode: 'read_older',
          scope: 'global',
          triggeredBy: options.triggeredBy,
          ipAddress: options.ipAddress ?? null,
        });
        summary = {
          expiredDeleted: expiredRes.deletedCount,
          oldReadDeleted: oldReadRes.deletedCount,
          totalDeleted: expiredRes.deletedCount + oldReadRes.deletedCount,
        };
      } else if (jobName === 'daily-backup') {
        const [settingsRow] = await db.select().from(platformSettings).limit(1);
        if (options.triggeredBy === 'cron' && !options.force) {
          if (!toBool(settingsRow?.autoBackupEnabled)) {
            summary = {
              skipped: true,
              reason: 'Automatic backups are disabled in system settings',
            };
          } else if (settingsRow.autoBackupFrequency === 'weekly') {
            summary = {
              skipped: true,
              reason: 'Automatic backup schedule is set to weekly',
            };
          } else {
            const bkpRes = await createPersistentBackup({
              actorId: options.triggeredByUserId ?? null,
              actorRole: 'system',
              actorUsername: 'cron-scheduler',
              backupType: 'daily',
              ipAddress: options.ipAddress ?? null,
            });
            if (!bkpRes.ok) {
              throw new Error(bkpRes.error);
            }
            summary = {
              skipped: false,
              backupId: bkpRes.backup.id,
              backupNumber: bkpRes.backup.backupNumber,
              storageLocation: bkpRes.backup.storageLocation,
              fileSizeBytes: bkpRes.backup.fileSizeBytes,
              isEncrypted: toBool(bkpRes.backup.isEncrypted),
            };
          }
        } else {
          const bkpRes = await createPersistentBackup({
            actorId: options.triggeredByUserId ?? null,
            actorRole: options.triggeredBy === 'manual' ? 'owner' : 'system',
            actorUsername: options.triggeredBy === 'manual' ? 'owner' : 'cron-scheduler',
            backupType: 'daily',
            ipAddress: options.ipAddress ?? null,
          });
          if (!bkpRes.ok) {
            throw new Error(bkpRes.error);
          }
          summary = {
            skipped: false,
            backupId: bkpRes.backup.id,
            backupNumber: bkpRes.backup.backupNumber,
            storageLocation: bkpRes.backup.storageLocation,
            fileSizeBytes: bkpRes.backup.fileSizeBytes,
            isEncrypted: toBool(bkpRes.backup.isEncrypted),
          };
        }
      } else if (jobName === 'weekly-backup') {
        const [settingsRow] = await db.select().from(platformSettings).limit(1);
        if (options.triggeredBy === 'cron' && !options.force && !toBool(settingsRow?.autoBackupEnabled)) {
          summary = {
            skipped: true,
            reason: 'Automatic backups are disabled in system settings',
          };
        } else {
          const bkpRes = await createPersistentBackup({
            actorId: options.triggeredByUserId ?? null,
            actorRole: options.triggeredBy === 'manual' ? 'owner' : 'system',
            actorUsername: options.triggeredBy === 'manual' ? 'owner' : 'cron-scheduler',
            backupType: 'weekly',
            ipAddress: options.ipAddress ?? null,
          });
          if (!bkpRes.ok) {
            throw new Error(bkpRes.error);
          }
          summary = {
            skipped: false,
            backupId: bkpRes.backup.id,
            backupNumber: bkpRes.backup.backupNumber,
            storageLocation: bkpRes.backup.storageLocation,
            fileSizeBytes: bkpRes.backup.fileSizeBytes,
            isEncrypted: toBool(bkpRes.backup.isEncrypted),
          };
        }
      } else if (jobName === 'backup-cleanup') {
        summary = await cleanupExpiredBackups({
          actorId: options.triggeredByUserId ?? null,
          actorRole: options.triggeredBy === 'manual' ? 'owner' : 'system',
          ipAddress: options.ipAddress ?? null,
        });
      }

      const completedAt = new Date();
      const durationMs = Math.max(0, completedAt.getTime() - startedAt.getTime());

      const [completedRow] = await db
        .update(scheduledJobRuns)
        .set({
          status: 'completed',
          completedAt,
          durationMs,
          summaryJson: summary,
        })
        .where(eq(scheduledJobRuns.id, jobRow.id))
        .returning();

      await writeAuditLog({
        userId: options.triggeredByUserId ?? null,
        userRole: options.triggeredBy === 'manual' ? 'owner' : 'system',
        action: 'SCHEDULED_JOB_COMPLETED',
        entityType: 'scheduled_job',
        entityId: jobRow.id,
        newValues: { jobName, runKey, durationMs, summary },
        ipAddress: options.ipAddress ?? null,
      });

      return {
        ok: true as const,
        status: 200 as const,
        skippedLocked: false,
        jobRun: completedRow,
        summary,
      };
    } catch (jobErr) {
      const completedAt = new Date();
      const durationMs = Math.max(0, completedAt.getTime() - startedAt.getTime());
      const errMsg = jobErr instanceof Error ? jobErr.message : 'Unexpected automation job failure';

      const [failedRow] = await db
        .update(scheduledJobRuns)
        .set({
          status: 'failed',
          completedAt,
          durationMs,
          errorMessage: errMsg.slice(0, 800),
        })
        .where(eq(scheduledJobRuns.id, jobRow.id))
        .returning();

      await writeAuditLog({
        userId: options.triggeredByUserId ?? null,
        userRole: options.triggeredBy === 'manual' ? 'owner' : 'system',
        action: 'SCHEDULED_JOB_FAILED',
        entityType: 'scheduled_job',
        entityId: jobRow.id,
        newValues: { jobName, runKey, errorMessage: errMsg },
        ipAddress: options.ipAddress ?? null,
      });

      try {
        await createSystemFailureNotification({
          title: `Automation Job Failed: ${jobName}`,
          message: `Scheduled task "${jobName}" (${runKey}) failed: ${errMsg.slice(0, 300)}`,
          entityType: 'scheduled_job',
          entityId: jobRow.id,
          dedupKey: `job-failed:${runKey}`,
        });
      } catch (notifErr) {
        console.error('Failed to record job failure notification:', notifErr);
      }

      return {
        ok: false as const,
        status: 500 as const,
        code: 'JOB_EXECUTION_FAILED',
        error: errMsg,
        jobRun: failedRow,
      };
    }
  };

  const tursoClient = getRuntimeTursoClient();
  const lockRes = await withLockLease(
    tursoClient,
    {
      lockKey,
      ttlMs: 10 * 60_000,
      holderLabel: `job:${jobName}:${runKey}`,
    },
    async () => executeLockedScheduledJob()
  );
  if (!lockRes.acquired) {
    return recordSkippedLocked();
  }
  return lockRes.result;
}

export async function createSystemFailureNotification(params: {
  title: string;
  message: string;
  entityType?: string;
  entityId?: string | number;
  dedupKey?: string;
}) {
  return notifyOwners(() => ({
    title: params.title,
    message: params.message,
    notificationType: 'system',
    severity: 'critical',
    relatedEntityType: params.entityType ?? 'system',
    relatedEntityId: params.entityId ?? null,
    actionUrl: '/owner/automation',
    metadataJson: {
      systemAlert: true,
    },
    bypassUserPreference: true,
    deduplicationKey: params.dedupKey ?? null,
  }));
}

export async function listScheduledJobRuns(limit: number = 30) {
  const db = getRuntimeDb();
  const { scheduledJobRuns } = getRuntimeTables();
  const rows = await db
    .select()
    .from(scheduledJobRuns)
    .orderBy(desc(scheduledJobRuns.startedAt), desc(scheduledJobRuns.id))
    .limit(Math.min(100, Math.max(1, limit)));

  return {
    runs: rows,
    cronSecretConfigured: Boolean(process.env.CRON_SECRET?.trim()),
    timezone: 'Asia/Karachi',
  };
}
