import { and, asc, desc, eq, gte, inArray, lte, ne, or, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import {
  ciLike,
  sqlCastInt,
  sqlCountAllInt,
  sqlCountFilterInt,
  sqlGreatestZero,
  sqlKarachiDayExpr,
  sqlKarachiMonthExpr,
  sqlKarachiWeekExpr,
  toDateValue,
} from '../../db/dialect.ts';
import { executeRawRows, getRuntimeDb, getRuntimeTables } from '../../db/runtime.ts';
import {
  computePeriodComparison,
  getDateRangeBounds,
  getKarachiDateParts,
  getPreviousEquivalentBounds,
  shiftKarachiDays,
  todayKarachiYmd,
  type DateRangeBounds,
  type PeriodComparison,
} from '../format.ts';
import { ensureLegacyStockBatches, getProductStockBreakdownMap } from './batch.service.ts';

export type AnalyticsViewMode = 'transaction_date' | 'original_order';
export type AnalyticsGranularity = 'daily' | 'weekly' | 'monthly';

export interface OwnerAnalyticsFilters {
  preset: string;
  start?: string;
  end?: string;
  viewMode: AnalyticsViewMode;
  granularity: AnalyticsGranularity;
  sellerId?: number;
  categoryId?: number;
  paymentMethod?: string;
  transactionStatus: 'all' | 'paid' | 'partial' | 'unpaid';
}

function toInt(val: unknown): number {
  if (val === null || val === undefined) return 0;
  const n = Number(val);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function buildFilterSqlFragments(
  bounds: DateRangeBounds,
  filters: {
    sellerId?: number;
    categoryId?: number;
    paymentMethod?: string;
    transactionStatus?: 'all' | 'paid' | 'partial' | 'unpaid';
  }
) {
  const { orders } = getRuntimeTables();
  const orderWhere: SQL[] = [
    eq(orders.orderStatus, 'completed'),
    gte(orders.soldAt, bounds.start),
    lte(orders.soldAt, bounds.end),
  ];

  if (filters.sellerId) {
    orderWhere.push(eq(orders.sellerId, filters.sellerId));
  }
  if (filters.transactionStatus && filters.transactionStatus !== 'all') {
    orderWhere.push(eq(orders.paymentStatus, filters.transactionStatus));
  }
  if (filters.paymentMethod && filters.paymentMethod !== 'all') {
    orderWhere.push(ciLike(orders.paymentMethodSummary, filters.paymentMethod));
  }
  if (filters.categoryId) {
    orderWhere.push(
      sql`EXISTS (
        SELECT 1 FROM order_items oi
        LEFT JOIN products p ON p.id = oi.product_id
        WHERE oi.order_id = ${orders.id}
          AND COALESCE(oi.category_id_snapshot, p.category_id) = ${filters.categoryId}
      )`
    );
  }

  return orderWhere;
}

function buildReturnConditions(
  bounds: DateRangeBounds,
  filters: {
    viewMode: AnalyticsViewMode;
    sellerId?: number;
    categoryId?: number;
    paymentMethod?: string;
    transactionStatus?: 'all' | 'paid' | 'partial' | 'unpaid';
  }
) {
  const { orders, returns } = getRuntimeTables();
  const conds: SQL[] = [eq(orders.orderStatus, 'completed')];

  if (filters.viewMode === 'original_order') {
    conds.push(gte(orders.soldAt, bounds.start));
    conds.push(lte(orders.soldAt, bounds.end));
  } else {
    conds.push(gte(returns.createdAt, bounds.start));
    conds.push(lte(returns.createdAt, bounds.end));
  }

  if (filters.sellerId) {
    conds.push(eq(orders.sellerId, filters.sellerId));
  }
  if (filters.transactionStatus && filters.transactionStatus !== 'all') {
    conds.push(eq(orders.paymentStatus, filters.transactionStatus));
  }
  if (filters.paymentMethod && filters.paymentMethod !== 'all') {
    conds.push(ciLike(orders.paymentMethodSummary, filters.paymentMethod));
  }
  if (filters.categoryId) {
    conds.push(
      sql`EXISTS (
        SELECT 1 FROM return_items ri
        LEFT JOIN order_items oi ON oi.id = ri.order_item_id
        LEFT JOIN products p ON p.id = ri.product_id
        WHERE ri.return_id = ${returns.id}
          AND COALESCE(oi.category_id_snapshot, p.category_id) = ${filters.categoryId}
      )`
    );
  }

  return conds;
}

async function computePeriodHeadlineMetrics(
  bounds: DateRangeBounds,
  filters: {
    viewMode: AnalyticsViewMode;
    sellerId?: number;
    categoryId?: number;
    paymentMethod?: string;
    transactionStatus: 'all' | 'paid' | 'partial' | 'unpaid';
  }
) {
  const db = getRuntimeDb();
  const { orderItems, orders, payments, products, refunds, returnItems, returns } = getRuntimeTables();
  const orderWhere = buildFilterSqlFragments(bounds, filters);
  const returnWhere = buildReturnConditions(bounds, filters);

  // Order & item aggregates
  const orderSummaryPromise = filters.categoryId
    ? db
        .select({
          orderCount: sql<number>`CAST(count(distinct ${orders.id}) AS INTEGER)`,
          grossSalesPaisa: sqlCastInt(sql`coalesce(sum(${orderItems.netLineTotalPaisa}), 0)`),
          discountsPaisa: sqlCastInt(sql`coalesce(sum(${orderItems.allocatedDiscountPaisa}), 0)`),
          grossCogsPaisa: sqlCastInt(sql`coalesce(sum(${orderItems.totalCostSnapshotPaisa}), 0)`),
          unitsSold: sqlCastInt(sql`coalesce(sum(${orderItems.quantity}), 0)`),
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .leftJoin(products, eq(orderItems.productId, products.id))
        .where(
          and(
            ...orderWhere,
            sql`COALESCE(${orderItems.categoryIdSnapshot}, ${products.categoryId}) = ${filters.categoryId}`
          )
        )
    : Promise.all([
        db
          .select({
            orderCount: sqlCountAllInt(),
            grossSalesPaisa: sqlCastInt(sql`coalesce(sum(${orders.grandTotalPaisa}), 0)`),
            discountsPaisa: sqlCastInt(sql`coalesce(sum(${orders.discountPaisa}), 0)`),
          })
          .from(orders)
          .where(and(...orderWhere)),
        db
          .select({
            grossCogsPaisa: sqlCastInt(sql`coalesce(sum(${orderItems.totalCostSnapshotPaisa}), 0)`),
            unitsSold: sqlCastInt(sql`coalesce(sum(${orderItems.quantity}), 0)`),
          })
          .from(orderItems)
          .innerJoin(orders, eq(orderItems.orderId, orders.id))
          .where(and(...orderWhere)),
      ]).then(([oRows, iRows]) => [
        {
          orderCount: oRows[0]?.orderCount ?? 0,
          grossSalesPaisa: oRows[0]?.grossSalesPaisa ?? 0,
          discountsPaisa: oRows[0]?.discountsPaisa ?? 0,
          grossCogsPaisa: iRows[0]?.grossCogsPaisa ?? 0,
          unitsSold: iRows[0]?.unitsSold ?? 0,
        },
      ]);

  // Return & COGS reversal aggregates
  const returnSummaryPromise = filters.categoryId
    ? db
        .select({
          returnCount: sql<number>`CAST(count(distinct ${returns.id}) AS INTEGER)`,
          returnsPaisa: sqlCastInt(sql`coalesce(sum(${returnItems.refundAmountPaisa}), 0)`),
          returnedUnits: sqlCastInt(sql`coalesce(sum(${returnItems.quantity}), 0)`),
          restockedCogsReversalPaisa: sqlCastInt(
            sql`coalesce(sum(case when ${returnItems.disposition} = 'restock' then CAST(${returnItems.quantity} AS INTEGER) * CAST(${returnItems.unitPurchaseCostPaisa} AS INTEGER) else 0 end), 0)`
          ),
          damagedExpiredCostLossPaisa: sqlCastInt(
            sql`coalesce(sum(case when ${returnItems.disposition} in ('damaged', 'expired') then CAST(${returnItems.quantity} AS INTEGER) * CAST(${returnItems.unitPurchaseCostPaisa} AS INTEGER) else 0 end), 0)`
          ),
        })
        .from(returnItems)
        .innerJoin(returns, eq(returnItems.returnId, returns.id))
        .innerJoin(orders, eq(returns.orderId, orders.id))
        .leftJoin(orderItems, eq(returnItems.orderItemId, orderItems.id))
        .leftJoin(products, eq(returnItems.productId, products.id))
        .where(
          and(
            ...returnWhere,
            sql`COALESCE(${orderItems.categoryIdSnapshot}, ${products.categoryId}) = ${filters.categoryId}`
          )
        )
    : Promise.all([
        db
          .select({
            returnCount: sqlCountAllInt(),
            returnsPaisa: sqlCastInt(sql`coalesce(sum(${returns.totalRefundPaisa}), 0)`),
          })
          .from(returns)
          .innerJoin(orders, eq(returns.orderId, orders.id))
          .where(and(...returnWhere)),
        db
          .select({
            returnedUnits: sqlCastInt(sql`coalesce(sum(${returnItems.quantity}), 0)`),
            restockedCogsReversalPaisa: sqlCastInt(
              sql`coalesce(sum(case when ${returnItems.disposition} = 'restock' then CAST(${returnItems.quantity} AS INTEGER) * CAST(${returnItems.unitPurchaseCostPaisa} AS INTEGER) else 0 end), 0)`
            ),
            damagedExpiredCostLossPaisa: sqlCastInt(
              sql`coalesce(sum(case when ${returnItems.disposition} in ('damaged', 'expired') then CAST(${returnItems.quantity} AS INTEGER) * CAST(${returnItems.unitPurchaseCostPaisa} AS INTEGER) else 0 end), 0)`
            ),
          })
          .from(returnItems)
          .innerJoin(returns, eq(returnItems.returnId, returns.id))
          .innerJoin(orders, eq(returns.orderId, orders.id))
          .where(and(...returnWhere)),
      ]).then(([rRows, riRows]) => [
        {
          returnCount: rRows[0]?.returnCount ?? 0,
          returnsPaisa: rRows[0]?.returnsPaisa ?? 0,
          returnedUnits: riRows[0]?.returnedUnits ?? 0,
          restockedCogsReversalPaisa: riRows[0]?.restockedCogsReversalPaisa ?? 0,
          damagedExpiredCostLossPaisa: riRows[0]?.damagedExpiredCostLossPaisa ?? 0,
        },
      ]);

  // Actual customer payments received during period
  const paymentWhere: SQL[] = [
    gte(payments.receivedAt, bounds.start),
    lte(payments.receivedAt, bounds.end),
    inArray(payments.transactionType, ['sale_payment', 'partial_payment', 'payment_reversal', 'adjustment']),
  ];
  if (filters.sellerId) {
    paymentWhere.push(eq(orders.sellerId, filters.sellerId));
  }
  if (filters.paymentMethod && filters.paymentMethod !== 'all') {
    paymentWhere.push(ciLike(payments.paymentMethod, filters.paymentMethod));
  }
  if (filters.transactionStatus && filters.transactionStatus !== 'all') {
    paymentWhere.push(eq(orders.paymentStatus, filters.transactionStatus));
  }
  if (filters.categoryId) {
    paymentWhere.push(
      sql`EXISTS (
        SELECT 1 FROM order_items oi
        LEFT JOIN products p ON p.id = oi.product_id
        WHERE oi.order_id = ${orders.id}
          AND COALESCE(oi.category_id_snapshot, p.category_id) = ${filters.categoryId}
      )`
    );
  }

  const paymentSummaryPromise = db
    .select({
      incomingPaisa: sqlCastInt(
        sql`coalesce(sum(case when ${payments.transactionType} in ('sale_payment', 'partial_payment') or (${payments.referenceType} = 'order' and ${payments.entryType} = 'adjustment') then ${payments.amountPaisa} else 0 end), 0)`
      ),
      reversedPaisa: sqlCastInt(
        sql`coalesce(sum(case when ${payments.transactionType} = 'payment_reversal' then ${payments.amountPaisa} else 0 end), 0)`
      ),
    })
    .from(payments)
    .leftJoin(orders, eq(payments.orderId, orders.id))
    .where(and(...paymentWhere));

  // Actual refunds paid out / credited during period
  const refundWhere: SQL[] = [
    gte(refunds.refundedAt, bounds.start),
    lte(refunds.refundedAt, bounds.end),
  ];
  if (filters.sellerId) {
    refundWhere.push(eq(orders.sellerId, filters.sellerId));
  }
  if (filters.paymentMethod && filters.paymentMethod !== 'all') {
    refundWhere.push(ciLike(refunds.refundMethod, filters.paymentMethod));
  }
  if (filters.categoryId) {
    refundWhere.push(
      sql`EXISTS (
        SELECT 1 FROM return_items ri
        LEFT JOIN order_items oi ON oi.id = ri.order_item_id
        LEFT JOIN products p ON p.id = ri.product_id
        WHERE ri.return_id = ${refunds.returnId}
          AND COALESCE(oi.category_id_snapshot, p.category_id) = ${filters.categoryId}
      )`
    );
  }

  const refundSummaryPromise = db
    .select({
      refundCount: sqlCountAllInt(),
      totalRefundsPaidPaisa: sqlCastInt(sql`coalesce(sum(${refunds.amountPaisa}), 0)`),
    })
    .from(refunds)
    .innerJoin(orders, eq(refunds.orderId, orders.id))
    .where(and(...refundWhere));

  const [orderSummaryRows, returnSummaryRows, paymentSummaryRows, refundSummaryRows] = await Promise.all([
    orderSummaryPromise,
    returnSummaryPromise,
    paymentSummaryPromise,
    refundSummaryPromise,
  ]);

  const o = orderSummaryRows[0];
  const r = returnSummaryRows[0];
  const p = paymentSummaryRows[0];
  const rf = refundSummaryRows[0];

  const orderCount = toInt(o?.orderCount);
  const grossSalesPaisa = toInt(o?.grossSalesPaisa);
  const discountsPaisa = toInt(o?.discountsPaisa);
  const grossCogsPaisa = toInt(o?.grossCogsPaisa);
  const unitsSold = toInt(o?.unitsSold);

  const returnCount = toInt(r?.returnCount);
  const returnsPaisa = toInt(r?.returnsPaisa);
  const returnedUnits = toInt(r?.returnedUnits);
  const restockedCogsReversalPaisa = toInt(r?.restockedCogsReversalPaisa);
  const damagedExpiredCostLossPaisa = toInt(r?.damagedExpiredCostLossPaisa);

  const netSalesPaisa = grossSalesPaisa - returnsPaisa;
  const paymentsReceivedPaisa = Math.max(0, toInt(p?.incomingPaisa) - toInt(p?.reversedPaisa));
  const totalRefundsPaidPaisa = toInt(rf?.refundCount) > 0 ? toInt(rf?.totalRefundsPaidPaisa) : 0;
  const refundTransactionsCount = toInt(rf?.refundCount);
  const averageOrderValuePaisa = orderCount > 0 ? Math.round(netSalesPaisa / orderCount) : 0;

  const retainedCogsPaisa = Math.max(0, grossCogsPaisa - restockedCogsReversalPaisa);
  const estimatedGrossProfitPaisa = netSalesPaisa - retainedCogsPaisa;

  return {
    orderCount,
    unitsSold,
    grossSalesPaisa,
    returnsPaisa,
    returnCount,
    returnedUnits,
    netSalesPaisa,
    paymentsReceivedPaisa,
    averageOrderValuePaisa,
    discountsPaisa,
    totalRefundsPaidPaisa,
    refundTransactionsCount,
    grossCogsPaisa,
    restockedCogsReversalPaisa,
    damagedExpiredCostLossPaisa,
    retainedCogsPaisa,
    estimatedGrossProfitPaisa,
  };
}

export async function getOwnerSummaryAnalytics(filters: OwnerAnalyticsFilters) {
  await ensureLegacyStockBatches();
  const db = getRuntimeDb();
  const { categories, expenses, inventoryBalances, products, stockCounts, users } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const prevBounds = getPreviousEquivalentBounds(bounds);
  const todayYmd = todayKarachiYmd();
  const plus30Ymd = shiftKarachiDays(todayYmd, 30);

  const netOrdSql = sqlGreatestZero(sql`o.grand_total_paisa - o.returned_amount_paisa`);
  const effPaidSql = sqlGreatestZero(sql`o.paid_amount_paisa - coalesce(rf.refunded_out_paisa, 0)`);
  const balDueSql = sqlGreatestZero(sql`${netOrdSql} - ${effPaidSql}`);

  const [
    currentPeriod,
    previousPeriod,
    outstandingRows,
    activeProductsRows,
    breakdownMap,
    batchHealthRows,
    pendingCountsRes,
    operatingExpenseRes,
    alerts,
    sellerOpts,
    categoryOpts,
  ] = await Promise.all([
    computePeriodHeadlineMetrics(bounds, filters),
    computePeriodHeadlineMetrics(prevBounds, filters),
    // Live point-in-time outstanding customer balances across eligible completed orders
    executeRawRows(
      db,
      sql`
      SELECT
        CAST(coalesce(sum(${balDueSql}), 0) AS INTEGER) AS outstanding_paisa,
        CAST(count(*) FILTER (WHERE ${balDueSql} > 0) AS INTEGER) AS unpaid_orders_count
      FROM orders o
      LEFT JOIN (
        SELECT order_id, CAST(coalesce(sum(amount_paisa), 0) AS INTEGER) AS refunded_out_paisa
        FROM payments
        WHERE transaction_type IN ('refund', 'store_credit')
        GROUP BY order_id
      ) rf ON rf.order_id = o.id
      WHERE o.order_status = 'completed'
      ${filters.sellerId ? sql`AND o.seller_id = ${filters.sellerId}` : sql``}
    `
    ),
    // Active catalog products for saleable + WAC asset snapshot
    db
      .select({
        id: products.id,
        minStockLevel: products.minStockLevel,
        targetStockLevel: products.targetStockLevel,
        sellingPricePaisa: products.sellingPricePaisa,
        purchasePricePaisa: products.purchasePricePaisa,
        currentQty: products.currentQty,
        balanceQty: inventoryBalances.quantityOnHand,
        wacPaisa: inventoryBalances.weightedAverageCostPaisa,
      })
      .from(products)
      .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
      .where(
        and(
          eq(products.status, 'active'),
          filters.categoryId ? eq(products.categoryId, filters.categoryId) : undefined
        )
      ),
    getProductStockBreakdownMap(),
    executeRawRows(
      db,
      sql`
      SELECT
        CAST(COUNT(*) FILTER (WHERE b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd}) AS INTEGER) AS expired_batches,
        CAST(COALESCE(SUM(CASE WHEN b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd} THEN b.remaining_quantity ELSE 0 END), 0) AS INTEGER) AS expired_units,
        CAST(COALESCE(SUM(CASE WHEN b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd} THEN CAST(b.remaining_quantity AS INTEGER) * CAST(b.unit_cost_snapshot_paisa AS INTEGER) ELSE 0 END), 0) AS INTEGER) AS expired_cost_paisa,
        CAST(COUNT(*) FILTER (WHERE b.status = 'active' AND b.remaining_quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30Ymd}) AS INTEGER) AS exp30_batches,
        CAST(COALESCE(SUM(CASE WHEN b.status = 'active' AND b.remaining_quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30Ymd} THEN b.remaining_quantity ELSE 0 END), 0) AS INTEGER) AS exp30_units,
        CAST(COALESCE(SUM(CASE WHEN b.status = 'active' AND b.remaining_quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30Ymd} THEN CAST(b.remaining_quantity AS INTEGER) * CAST(b.unit_cost_snapshot_paisa AS INTEGER) ELSE 0 END), 0) AS INTEGER) AS exp30_cost_paisa,
        CAST(COALESCE(SUM(CASE WHEN b.status = 'quarantined' AND b.remaining_quantity > 0 THEN b.remaining_quantity ELSE 0 END), 0) AS INTEGER) AS quarantined_units,
        CAST(COALESCE(SUM(CASE WHEN b.status = 'quarantined' AND b.remaining_quantity > 0 THEN CAST(b.remaining_quantity AS INTEGER) * CAST(b.unit_cost_snapshot_paisa AS INTEGER) ELSE 0 END), 0) AS INTEGER) AS quarantined_cost_paisa
      FROM inventory_batches b
      INNER JOIN products p ON p.id = b.product_id
      WHERE p.status = 'active'
      ${filters.categoryId ? sql`AND p.category_id = ${filters.categoryId}` : sql``}
    `
    ),
    db
      .select({ count: sqlCountAllInt() })
      .from(stockCounts)
      .where(inArray(stockCounts.status, ['draft', 'in_progress'])),
    // Operating expenses (kept strictly separate from gross profit & inventory purchases)
    db
      .select({
        operatingExpensesPaisa: sqlCastInt(sql`coalesce(sum(${expenses.amountPaisa}), 0)`),
        expenseCount: sqlCountAllInt(),
      })
      .from(expenses)
      .where(
        and(
          eq(expenses.status, 'posted'),
          gte(expenses.expenseDate, bounds.start),
          lte(expenses.expenseDate, bounds.end)
        )
      ),
    computeDashboardAlerts(),
    db
      .select({
        id: users.id,
        fullName: users.fullName,
        role: users.role,
        isActive: users.isActive,
      })
      .from(users)
      .orderBy(asc(users.fullName)),
    db
      .select({
        id: categories.id,
        name: categories.name,
      })
      .from(categories)
      .orderBy(asc(categories.name)),
  ]);

  let totalSaleableUnits = 0;
  let totalOnHandUnits = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;
  let reorderNeededCount = 0;
  let inventoryCostBigInt = 0n;
  let inventoryRetailBigInt = 0n;

  for (const p of activeProductsRows) {
    const onHand = Math.max(0, toInt(p.balanceQty ?? p.currentQty));
    const bd = breakdownMap.get(p.id);
    const saleable = bd ? bd.saleableQty : onHand;
    const wac = Math.max(0, toInt(p.wacPaisa ?? p.purchasePricePaisa));

    totalOnHandUnits += onHand;
    totalSaleableUnits += saleable;
    inventoryCostBigInt += BigInt(onHand) * BigInt(wac);
    inventoryRetailBigInt += BigInt(saleable) * BigInt(Math.max(0, toInt(p.sellingPricePaisa)));

    if (saleable <= 0) {
      outOfStockCount += 1;
      reorderNeededCount += 1;
    } else if (saleable <= p.minStockLevel) {
      lowStockCount += 1;
      reorderNeededCount += 1;
    } else if (p.targetStockLevel > 0 && saleable < p.targetStockLevel) {
      reorderNeededCount += 1;
    }
  }

  const outRow = outstandingRows[0] as { outstanding_paisa: unknown; unpaid_orders_count: unknown } | undefined;
  const bh = (batchHealthRows[0] || {}) as Record<string, unknown>;
  const expRow = operatingExpenseRes[0];

  const outstandingCustomerBalancesPaisa = toInt(outRow?.outstanding_paisa);
  const unpaidOrdersCount = toInt(outRow?.unpaid_orders_count);
  const operatingExpensesPaisa = toInt(expRow?.operatingExpensesPaisa);

  const comparisons: Record<string, PeriodComparison> = {
    grossSalesPaisa: computePeriodComparison(currentPeriod.grossSalesPaisa, previousPeriod.grossSalesPaisa),
    returnsPaisa: computePeriodComparison(currentPeriod.returnsPaisa, previousPeriod.returnsPaisa),
    netSalesPaisa: computePeriodComparison(currentPeriod.netSalesPaisa, previousPeriod.netSalesPaisa),
    paymentsReceivedPaisa: computePeriodComparison(
      currentPeriod.paymentsReceivedPaisa,
      previousPeriod.paymentsReceivedPaisa
    ),
    orderCount: computePeriodComparison(currentPeriod.orderCount, previousPeriod.orderCount),
    averageOrderValuePaisa: computePeriodComparison(
      currentPeriod.averageOrderValuePaisa,
      previousPeriod.averageOrderValuePaisa
    ),
    estimatedGrossProfitPaisa: computePeriodComparison(
      currentPeriod.estimatedGrossProfitPaisa,
      previousPeriod.estimatedGrossProfitPaisa
    ),
    discountsPaisa: computePeriodComparison(currentPeriod.discountsPaisa, previousPeriod.discountsPaisa),
    totalRefundsPaidPaisa: computePeriodComparison(
      currentPeriod.totalRefundsPaidPaisa,
      previousPeriod.totalRefundsPaidPaisa
    ),
  };

  return {
    range: {
      preset: filters.preset,
      label: bounds.label,
      start: bounds.start.toISOString(),
      end: bounds.end.toISOString(),
      startYmd: bounds.startYmd,
      endYmd: bounds.endYmd,
      previousLabel: prevBounds.label,
      previousStartYmd: prevBounds.startYmd,
      previousEndYmd: prevBounds.endYmd,
      viewMode: filters.viewMode,
    },
    kpis: {
      grossSalesPaisa: currentPeriod.grossSalesPaisa,
      returnsPaisa: currentPeriod.returnsPaisa,
      returnCount: currentPeriod.returnCount,
      netSalesPaisa: currentPeriod.netSalesPaisa,
      paymentsReceivedPaisa: currentPeriod.paymentsReceivedPaisa,
      outstandingCustomerBalancesPaisa,
      unpaidOrdersCount,
      orderCount: currentPeriod.orderCount,
      unitsSold: currentPeriod.unitsSold,
      averageOrderValuePaisa: currentPeriod.averageOrderValuePaisa,
      lowStockCount,
      outOfStockCount,
      reorderNeededCount,
      activeProductsCount: activeProductsRows.length,
      totalSaleableUnits,
      totalOnHandUnits,
      inventoryCostValuePaisa: Number(inventoryCostBigInt),
      inventoryRetailValuePaisa: Number(inventoryRetailBigInt),
      expiredBatchesCount: toInt(bh.expired_batches),
      expiredUnitsCount: toInt(bh.expired_units),
      expiredCostPaisa: toInt(bh.expired_cost_paisa),
      expiringSoonBatchesCount: toInt(bh.exp30_batches),
      expiringSoonUnitsCount: toInt(bh.exp30_units),
      expiringSoonCostPaisa: toInt(bh.exp30_cost_paisa),
      quarantinedUnitsCount: toInt(bh.quarantined_units),
      quarantinedCostPaisa: toInt(bh.quarantined_cost_paisa),
      pendingStockCountsCount: toInt(pendingCountsRes[0]?.count),
      estimatedGrossProfitPaisa: currentPeriod.estimatedGrossProfitPaisa,
      retainedCogsPaisa: currentPeriod.retainedCogsPaisa,
      discountsPaisa: currentPeriod.discountsPaisa,
      totalRefundsPaidPaisa: currentPeriod.totalRefundsPaidPaisa,
      refundTransactionsCount: currentPeriod.refundTransactionsCount,
      operatingExpensesPaisa,
      expenseCount: toInt(expRow?.expenseCount),
    },
    comparisons,
    definitions: {
      grossSales: 'Total value of completed sales before deducting returns (cancelled orders excluded).',
      returns:
        filters.viewMode === 'transaction_date'
          ? 'Total valid customer return value processed during the selected date range.'
          : 'Total valid returns linked to orders originally sold within the selected date range.',
      netSales: 'Gross Sales minus Valid Returns.',
      paymentsReceived:
        'Net customer payment cash/digital inflows collected during the selected period (recorded order payments minus payment reversals).',
      outstandingCustomerBalances:
        'Live unpaid balance remaining on active completed orders: max(0, (Grand Total - Returns) - Effective Paid).',
      averageOrderValue: 'Net Sales divided by completed order count in the selected period.',
      inventoryCostValue:
        'Live saleable inventory quantity multiplied by Weighted Average Cost (WAC) for active products.',
      estimatedGrossProfit:
        'Net Revenue minus Retained COGS (original sale item cost snapshots minus restocked return COGS; damaged/expired returns remain absorbed).',
      discounts: 'Total line-level and order-level discounts granted across completed sales in the period.',
      totalRefunds:
        'Actual refund payouts & store credits issued in the refunds ledger during the selected period (distinct from pending return liabilities).',
    },
    reconciliation: {
      netSalesReconciles: currentPeriod.netSalesPaisa === currentPeriod.grossSalesPaisa - currentPeriod.returnsPaisa,
      grossProfitReconciles:
        currentPeriod.estimatedGrossProfitPaisa === currentPeriod.netSalesPaisa - currentPeriod.retainedCogsPaisa,
    },
    alerts,
    filterOptions: {
      sellers: sellerOpts,
      categories: categoryOpts,
      paymentMethods: ['Cash', 'Bank Transfer', 'Digital Payment', 'Partial / Credit'],
    },
  };
}

async function computeDashboardAlerts() {
  await ensureLegacyStockBatches();
  const db = getRuntimeDb();
  const { inventoryBalances, inventoryMovements, products, returns, stockCounts } = getRuntimeTables();
  const sevenDaysAgo = new Date(Date.now() - 7 * 86_400_000);
  const todayYmd = todayKarachiYmd();
  const plus30Ymd = shiftKarachiDays(todayYmd, 30);

  const netOrdSql = sqlGreatestZero(sql`o.grand_total_paisa - o.returned_amount_paisa`);
  const effPaidSql = sqlGreatestZero(sql`o.paid_amount_paisa - coalesce(rf.refunded_out_paisa, 0)`);
  const balDueSql = sqlGreatestZero(sql`${netOrdSql} - ${effPaidSql}`);

  const [
    activeProdRows,
    breakdownMap,
    batchAlertRows,
    pendingCountsRes,
    pendingRefundRows,
    flaggedReturnRows,
    unusualAdjRows,
    unpaidRows,
  ] = await Promise.all([
    db
      .select({
        id: products.id,
        name: products.name,
        qty: sql<number>`coalesce(${inventoryBalances.quantityOnHand}, ${products.currentQty})`,
        minStockLevel: products.minStockLevel,
      })
      .from(products)
      .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
      .where(eq(products.status, 'active')),
    getProductStockBreakdownMap(),
    executeRawRows(
      db,
      sql`
      SELECT
        CAST(COUNT(*) FILTER (WHERE b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd}) AS INTEGER) AS expired_batches,
        CAST(COALESCE(SUM(CASE WHEN b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd} THEN b.remaining_quantity ELSE 0 END), 0) AS INTEGER) AS expired_units,
        CAST(COUNT(*) FILTER (WHERE b.status = 'active' AND b.remaining_quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30Ymd}) AS INTEGER) AS exp30_batches,
        CAST(COALESCE(SUM(CASE WHEN b.status = 'active' AND b.remaining_quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30Ymd} THEN b.remaining_quantity ELSE 0 END), 0) AS INTEGER) AS exp30_units,
        CAST(COALESCE(SUM(CASE WHEN b.status = 'quarantined' AND b.remaining_quantity > 0 THEN b.remaining_quantity ELSE 0 END), 0) AS INTEGER) AS quarantined_units
      FROM inventory_batches b
      INNER JOIN products p ON p.id = b.product_id
      WHERE p.status = 'active'
    `
    ),
    db
      .select({ count: sqlCountAllInt() })
      .from(stockCounts)
      .where(inArray(stockCounts.status, ['draft', 'in_progress'])),
    db
      .select({
        pendingCount: sqlCountAllInt(),
        pendingAmountPaisa: sqlCastInt(
          sql`coalesce(sum(${sqlGreatestZero(sql`${returns.totalRefundPaisa} - ${returns.refundedAmountPaisa}`)}), 0)`
        ),
      })
      .from(returns)
      .where(inArray(returns.refundStatus, ['pending', 'partial'])),
    db
      .select({
        id: returns.id,
        returnNumber: returns.returnNumber,
        totalRefundPaisa: returns.totalRefundPaisa,
        flagReason: returns.flagReason,
      })
      .from(returns)
      .where(or(eq(returns.flaggedForReview, true), gte(returns.totalRefundPaisa, 1_000_000)))
      .orderBy(desc(returns.createdAt))
      .limit(5),
    db
      .select({
        count: sqlCountAllInt(),
        totalCostPaisa: sqlCastInt(sql`coalesce(sum(${inventoryMovements.totalCostPaisa}), 0)`),
      })
      .from(inventoryMovements)
      .where(
        and(
          gte(inventoryMovements.createdAt, sevenDaysAgo),
          inArray(inventoryMovements.movementType, ['damaged', 'expired', 'lost', 'stock_correction', 'manual_adjustment']),
          or(
            sql`abs(${inventoryMovements.quantityChange}) >= 10`,
            gte(inventoryMovements.totalCostPaisa, 500_000)
          )
        )
      ),
    executeRawRows(
      db,
      sql`
      SELECT
        CAST(count(*) FILTER (WHERE ${balDueSql} > 0) AS INTEGER) AS count,
        CAST(coalesce(sum(${balDueSql}), 0) AS INTEGER) AS total_paisa
      FROM orders o
      LEFT JOIN (
        SELECT order_id, CAST(coalesce(sum(amount_paisa), 0) AS INTEGER) AS refunded_out_paisa
        FROM payments
        WHERE transaction_type IN ('refund', 'store_credit')
        GROUP BY order_id
      ) rf ON rf.order_id = o.id
      WHERE o.order_status = 'completed'
    `
    ),
  ]);

  const alerts: Array<{
    id: string;
    severity: 'critical' | 'warning' | 'info';
    category: string;
    title: string;
    detail: string;
    actionPath: string;
    actionLabel: string;
  }> = [];

  const saleableProducts = activeProdRows.map((r) => {
    const bd = breakdownMap.get(r.id);
    const saleableQty = bd ? bd.saleableQty : Math.max(0, toInt(r.qty));
    return { ...r, saleableQty };
  });

  const outProducts = saleableProducts.filter((r) => r.saleableQty <= 0);
  const lowProducts = saleableProducts
    .filter((r) => r.saleableQty > 0 && r.saleableQty <= r.minStockLevel)
    .sort((a, b) => a.saleableQty - b.saleableQty);

  const ba = (batchAlertRows[0] || {}) as Record<string, unknown>;
  const expiredBatches = toInt(ba.expired_batches);
  const expiredUnits = toInt(ba.expired_units);
  if (expiredBatches > 0) {
    alerts.push({
      id: 'expired-batches',
      severity: 'critical',
      category: 'Expiry Control',
      title: `${expiredBatches} expired batch(es) still on hand (${expiredUnits} units)`,
      detail: 'Automatically blocked from POS checkout. Write off or review expired stock.',
      actionPath: '/owner/inventory/expiry?window=expired',
      actionLabel: 'Manage Expiry',
    });
  }

  const exp30Batches = toInt(ba.exp30_batches);
  const exp30Units = toInt(ba.exp30_units);
  if (exp30Batches > 0) {
    alerts.push({
      id: 'expiring-soon-batches',
      severity: 'warning',
      category: 'Expiry Control',
      title: `${exp30Batches} batch(es) expiring within 30 days (${exp30Units} units)`,
      detail: 'FEFO prioritizes these lots at POS; consider promotions or quarantine.',
      actionPath: '/owner/inventory/expiry?window=30',
      actionLabel: 'Review Expiry',
    });
  }

  if (outProducts.length > 0) {
    alerts.push({
      id: 'out-of-stock',
      severity: 'critical',
      category: 'Inventory',
      title: `${outProducts.length} product(s) out of saleable stock`,
      detail: outProducts
        .slice(0, 3)
        .map((p) => p.name)
        .join(', '),
      actionPath: '/owner/inventory/reorder?urgency=out_of_stock',
      actionLabel: 'Reorder Plan',
    });
  }

  if (lowProducts.length > 0) {
    alerts.push({
      id: 'low-stock',
      severity: 'warning',
      category: 'Inventory',
      title: `${lowProducts.length} product(s) running low on saleable stock`,
      detail: lowProducts
        .slice(0, 3)
        .map((p) => `${p.name} (${p.saleableQty} left)`)
        .join(', '),
      actionPath: '/owner/inventory/reorder',
      actionLabel: 'Reorder View',
    });
  }

  const quarantinedUnits = toInt(ba.quarantined_units);
  if (quarantinedUnits > 0) {
    alerts.push({
      id: 'quarantined-stock',
      severity: 'warning',
      category: 'Batch Control',
      title: `${quarantinedUnits} unit(s) currently quarantined`,
      detail: 'Held from POS sales pending inspection, release, or write-off.',
      actionPath: '/owner/inventory/batches?status=quarantined',
      actionLabel: 'Inspect Batches',
    });
  }

  const pendCounts = toInt(pendingCountsRes[0]?.count);
  if (pendCounts > 0) {
    alerts.push({
      id: 'pending-stock-counts',
      severity: 'info',
      category: 'Stocktaking',
      title: `${pendCounts} physical stock count(s) in progress`,
      detail: 'Review counted quantities and finalize variances.',
      actionPath: '/owner/inventory/stock-counts',
      actionLabel: 'Open Counts',
    });
  }

  const pendCount = toInt(pendingRefundRows[0]?.pendingCount);
  const pendAmt = toInt(pendingRefundRows[0]?.pendingAmountPaisa);
  if (pendCount > 0 && pendAmt > 0) {
    alerts.push({
      id: 'pending-refunds',
      severity: 'warning',
      category: 'Refunds',
      title: `${pendCount} return(s) awaiting refund payout`,
      detail: `Outstanding refundable amount: Rs. ${(pendAmt / 100).toLocaleString('en-PK', { minimumFractionDigits: 2 })}`,
      actionPath: '/owner/returns?refundStatus=pending',
      actionLabel: 'Settle Refunds',
    });
  }

  if (flaggedReturnRows.length > 0) {
    alerts.push({
      id: 'flagged-returns',
      severity: 'warning',
      category: 'Returns Audit',
      title: `${flaggedReturnRows.length} high-value or flagged return(s)`,
      detail: flaggedReturnRows
        .slice(0, 2)
        .map((r) => r.returnNumber)
        .join(', '),
      actionPath: '/owner/returns?flagged=true',
      actionLabel: 'Inspect Returns',
    });
  }

  const adjCount = toInt(unusualAdjRows[0]?.count);
  if (adjCount > 0) {
    alerts.push({
      id: 'unusual-adjustments',
      severity: 'info',
      category: 'Stock Control',
      title: `${adjCount} notable stock adjustment / write-off(s) in last 7 days`,
      detail: `Cost impact Rs. ${(toInt(unusualAdjRows[0]?.totalCostPaisa) / 100).toLocaleString('en-PK', { minimumFractionDigits: 2 })}`,
      actionPath: '/owner/inventory/movements',
      actionLabel: 'Audit Ledger',
    });
  }

  const unpaidRow = unpaidRows[0] as { count: unknown; total_paisa: unknown } | undefined;
  const unpaidCount = toInt(unpaidRow?.count);
  const unpaidTotal = toInt(unpaidRow?.total_paisa);
  if (unpaidCount > 0 && unpaidTotal > 0) {
    alerts.push({
      id: 'outstanding-balances',
      severity: 'info',
      category: 'Receivables',
      title: `${unpaidCount} order(s) with unpaid customer balances`,
      detail: `Total receivable: Rs. ${(unpaidTotal / 100).toLocaleString('en-PK', { minimumFractionDigits: 2 })}`,
      actionPath: '/owner/orders?paymentStatus=partial',
      actionLabel: 'Collect Balances',
    });
  }

  return alerts;
}

function getBucketExpression(column: AnyColumn, granularity: AnalyticsGranularity): SQL<string> {
  if (granularity === 'monthly') {
    return sqlKarachiMonthExpr(column);
  }
  if (granularity === 'weekly') {
    return sqlKarachiWeekExpr(column);
  }
  return sqlKarachiDayExpr(column);
}

function enumerateDateBuckets(
  startYmd: string,
  endYmd: string,
  granularity: AnalyticsGranularity
): string[] {
  const buckets: string[] = [];
  if (granularity === 'daily') {
    let cursor = startYmd;
    let safety = 0;
    while (cursor <= endYmd && safety < 400) {
      buckets.push(cursor);
      cursor = shiftKarachiDays(cursor, 1);
      safety += 1;
    }
    return buckets;
  }
  if (granularity === 'monthly') {
    const startYm = startYmd.slice(0, 7);
    const endYm = endYmd.slice(0, 7);
    let [yr, mo] = startYm.split('-').map(Number);
    let safety = 0;
    while (`${yr}-${String(mo).padStart(2, '0')}` <= endYm && safety < 60) {
      buckets.push(`${yr}-${String(mo).padStart(2, '0')}`);
      mo += 1;
      if (mo > 12) {
        mo = 1;
        yr += 1;
      }
      safety += 1;
    }
    return buckets;
  }
  // weekly: step by days and collect unique Monday week starts
  const seen = new Set<string>();
  let cursor = startYmd;
  let safety = 0;
  while (cursor <= endYmd && safety < 400) {
    const d = new Date(`${cursor}T12:00:00.000+05:00`);
    const dow = d.getUTCDay();
    const diffToMon = dow === 0 ? -6 : 1 - dow;
    const mon = shiftKarachiDays(cursor, diffToMon);
    if (!seen.has(mon)) {
      seen.add(mon);
      buckets.push(mon);
    }
    cursor = shiftKarachiDays(cursor, 1);
    safety += 1;
  }
  return buckets;
}

export async function getOwnerSalesTrends(filters: OwnerAnalyticsFilters) {
  const db = getRuntimeDb();
  const { orderItems, orders, products, returnItems, returns } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const orderWhere = buildFilterSqlFragments(bounds, filters);
  const returnWhere = buildReturnConditions(bounds, filters);

  const salesBucketExpr = getBucketExpression(orders.soldAt, filters.granularity);
  const returnDateCol: AnyColumn =
    filters.viewMode === 'original_order' ? orders.soldAt : returns.createdAt;
  const returnBucketExpr = getBucketExpression(returnDateCol, filters.granularity);

  const salesQuery = filters.categoryId
    ? db
        .select({
          bucket: salesBucketExpr,
          grossSalesPaisa: sqlCastInt(sql`coalesce(sum(${orderItems.netLineTotalPaisa}), 0)`),
          orderCount: sql<number>`CAST(count(distinct ${orders.id}) AS INTEGER)`,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .leftJoin(products, eq(orderItems.productId, products.id))
        .where(
          and(
            ...orderWhere,
            sql`COALESCE(${orderItems.categoryIdSnapshot}, ${products.categoryId}) = ${filters.categoryId}`
          )
        )
        .groupBy(salesBucketExpr)
    : db
        .select({
          bucket: salesBucketExpr,
          grossSalesPaisa: sqlCastInt(sql`coalesce(sum(${orders.grandTotalPaisa}), 0)`),
          orderCount: sqlCountAllInt(),
        })
        .from(orders)
        .where(and(...orderWhere))
        .groupBy(salesBucketExpr);

  const returnsQuery = filters.categoryId
    ? db
        .select({
          bucket: returnBucketExpr,
          returnsPaisa: sqlCastInt(sql`coalesce(sum(${returnItems.refundAmountPaisa}), 0)`),
          returnCount: sql<number>`CAST(count(distinct ${returns.id}) AS INTEGER)`,
        })
        .from(returnItems)
        .innerJoin(returns, eq(returnItems.returnId, returns.id))
        .innerJoin(orders, eq(returns.orderId, orders.id))
        .leftJoin(orderItems, eq(returnItems.orderItemId, orderItems.id))
        .leftJoin(products, eq(returnItems.productId, products.id))
        .where(
          and(
            ...returnWhere,
            sql`COALESCE(${orderItems.categoryIdSnapshot}, ${products.categoryId}) = ${filters.categoryId}`
          )
        )
        .groupBy(returnBucketExpr)
    : db
        .select({
          bucket: returnBucketExpr,
          returnsPaisa: sqlCastInt(sql`coalesce(sum(${returns.totalRefundPaisa}), 0)`),
          returnCount: sqlCountAllInt(),
        })
        .from(returns)
        .innerJoin(orders, eq(returns.orderId, orders.id))
        .where(and(...returnWhere))
        .groupBy(returnBucketExpr);

  const [salesRows, returnRows] = await Promise.all([salesQuery, returnsQuery]);

  const bucketMap = new Map<
    string,
    {
      bucket: string;
      grossSalesPaisa: number;
      returnsPaisa: number;
      netSalesPaisa: number;
      orderCount: number;
      returnCount: number;
    }
  >();

  for (const b of enumerateDateBuckets(bounds.startYmd, bounds.endYmd, filters.granularity)) {
    bucketMap.set(b, {
      bucket: b,
      grossSalesPaisa: 0,
      returnsPaisa: 0,
      netSalesPaisa: 0,
      orderCount: 0,
      returnCount: 0,
    });
  }

  for (const s of salesRows) {
    const cur = bucketMap.get(s.bucket) || {
      bucket: s.bucket,
      grossSalesPaisa: 0,
      returnsPaisa: 0,
      netSalesPaisa: 0,
      orderCount: 0,
      returnCount: 0,
    };
    cur.grossSalesPaisa += toInt(s.grossSalesPaisa);
    cur.orderCount += toInt(s.orderCount);
    cur.netSalesPaisa = cur.grossSalesPaisa - cur.returnsPaisa;
    bucketMap.set(s.bucket, cur);
  }

  for (const r of returnRows) {
    const cur = bucketMap.get(r.bucket) || {
      bucket: r.bucket,
      grossSalesPaisa: 0,
      returnsPaisa: 0,
      netSalesPaisa: 0,
      orderCount: 0,
      returnCount: 0,
    };
    cur.returnsPaisa += toInt(r.returnsPaisa);
    cur.returnCount += toInt(r.returnCount);
    cur.netSalesPaisa = cur.grossSalesPaisa - cur.returnsPaisa;
    bucketMap.set(r.bucket, cur);
  }

  const series = Array.from(bucketMap.values()).sort((a, b) => a.bucket.localeCompare(b.bucket));

  return {
    range: {
      label: bounds.label,
      startYmd: bounds.startYmd,
      endYmd: bounds.endYmd,
      granularity: filters.granularity,
      viewMode: filters.viewMode,
    },
    series,
  };
}

export async function getOwnerPaymentMethods(filters: OwnerAnalyticsFilters) {
  const db = getRuntimeDb();
  const { orders, payments, refunds } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);

  const payWhere: SQL[] = [
    gte(payments.receivedAt, bounds.start),
    lte(payments.receivedAt, bounds.end),
    inArray(payments.transactionType, ['sale_payment', 'partial_payment', 'payment_reversal', 'adjustment']),
  ];
  if (filters.sellerId) payWhere.push(eq(orders.sellerId, filters.sellerId));
  if (filters.transactionStatus !== 'all') payWhere.push(eq(orders.paymentStatus, filters.transactionStatus));
  if (filters.paymentMethod && filters.paymentMethod !== 'all') {
    payWhere.push(ciLike(payments.paymentMethod, filters.paymentMethod));
  }

  const refundWhere: SQL[] = [gte(refunds.refundedAt, bounds.start), lte(refunds.refundedAt, bounds.end)];
  if (filters.sellerId) refundWhere.push(eq(orders.sellerId, filters.sellerId));
  if (filters.paymentMethod && filters.paymentMethod !== 'all') {
    refundWhere.push(ciLike(refunds.refundMethod, filters.paymentMethod));
  }

  const [payRows, refundRows] = await Promise.all([
    db
      .select({
        method: payments.paymentMethod,
        incomingPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${payments.transactionType} in ('sale_payment', 'partial_payment') or (${payments.referenceType} = 'order' and ${payments.entryType} = 'adjustment') then ${payments.amountPaisa} else 0 end), 0)`
        ),
        reversedPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${payments.transactionType} = 'payment_reversal' then ${payments.amountPaisa} else 0 end), 0)`
        ),
        txCount: sqlCountAllInt(),
      })
      .from(payments)
      .leftJoin(orders, eq(payments.orderId, orders.id))
      .where(and(...payWhere))
      .groupBy(payments.paymentMethod),
    db
      .select({
        method: refunds.refundMethod,
        refundedPaisa: sqlCastInt(sql`coalesce(sum(${refunds.amountPaisa}), 0)`),
        refundCount: sqlCountAllInt(),
      })
      .from(refunds)
      .innerJoin(orders, eq(refunds.orderId, orders.id))
      .where(and(...refundWhere))
      .groupBy(refunds.refundMethod),
  ]);

  const methodMap = new Map<
    string,
    {
      method: string;
      collectedPaisa: number;
      reversedPaisa: number;
      netCollectedPaisa: number;
      refundedPaisa: number;
      transactionCount: number;
      refundCount: number;
    }
  >();

  const normalizeMethodLabel = (m: string) => {
    const low = m.trim().toLowerCase();
    if (low === 'cash') return 'Cash';
    if (low === 'bank_transfer' || low === 'bank transfer') return 'Bank Transfer';
    if (low === 'digital' || low === 'digital_payment' || low === 'digital payment') return 'Digital Payment';
    if (low === 'store_credit') return 'Store Credit';
    if (low === 'balance_adjustment') return 'Balance Adjustment';
    return m.trim() || 'Other';
  };

  for (const r of payRows) {
    const label = normalizeMethodLabel(r.method);
    const cur = methodMap.get(label) || {
      method: label,
      collectedPaisa: 0,
      reversedPaisa: 0,
      netCollectedPaisa: 0,
      refundedPaisa: 0,
      transactionCount: 0,
      refundCount: 0,
    };
    const inc = toInt(r.incomingPaisa);
    const rev = toInt(r.reversedPaisa);
    cur.collectedPaisa += inc;
    cur.reversedPaisa += rev;
    cur.netCollectedPaisa += Math.max(0, inc - rev);
    cur.transactionCount += toInt(r.txCount);
    methodMap.set(label, cur);
  }

  for (const rf of refundRows) {
    const label = normalizeMethodLabel(rf.method);
    const cur = methodMap.get(label) || {
      method: label,
      collectedPaisa: 0,
      reversedPaisa: 0,
      netCollectedPaisa: 0,
      refundedPaisa: 0,
      transactionCount: 0,
      refundCount: 0,
    };
    cur.refundedPaisa += toInt(rf.refundedPaisa);
    cur.refundCount += toInt(rf.refundCount);
    methodMap.set(label, cur);
  }

  const methods = Array.from(methodMap.values()).sort((a, b) => b.netCollectedPaisa - a.netCollectedPaisa);
  const totalCollectedPaisa = methods.reduce((s, m) => s + m.netCollectedPaisa, 0);

  return {
    range: { label: bounds.label },
    totalCollectedPaisa,
    methods: methods.map((m) => ({
      ...m,
      sharePercent: totalCollectedPaisa > 0 ? Math.round((m.netCollectedPaisa / totalCollectedPaisa) * 1000) / 10 : 0,
    })),
  };
}

export async function getOwnerProductPerformance(
  filters: OwnerAnalyticsFilters & {
    metric: 'revenue' | 'units' | 'returns';
    productStatus: 'all' | 'active' | 'archived';
    brand?: string;
    q?: string;
    sortBy: 'best_selling' | 'lowest_selling' | 'most_returned' | 'net_units';
    page: number;
    pageSize: number;
  }
) {
  const db = getRuntimeDb();
  const { categories, inventoryBalances, orderItems, orders, products, returnItems, returns } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const orderWhere = buildFilterSqlFragments(bounds, filters);
  const returnWhere = buildReturnConditions(bounds, filters);

  // Sales aggregated by productId + historical snapshot fallback
  const salesRows = await db
    .select({
      productId: orderItems.productId,
      productNameSnapshot: sql<string>`max(${orderItems.productNameSnapshot})`,
      skuSnapshot: sql<string>`max(${orderItems.skuSnapshot})`,
      unitSnapshot: sql<string>`max(${orderItems.unitSnapshot})`,
      categoryIdSnapshot: sql<number | null>`max(coalesce(${orderItems.categoryIdSnapshot}, ${products.categoryId}))`,
      categoryNameSnapshot: sql<string | null>`max(${orderItems.categoryNameSnapshot})`,
      unitsSold: sqlCastInt(sql`coalesce(sum(${orderItems.quantity}), 0)`),
      grossSalesPaisa: sqlCastInt(sql`coalesce(sum(${orderItems.netLineTotalPaisa}), 0)`),
    })
    .from(orderItems)
    .innerJoin(orders, eq(orderItems.orderId, orders.id))
    .leftJoin(products, eq(orderItems.productId, products.id))
    .where(
      filters.categoryId
        ? and(
            ...orderWhere,
            sql`COALESCE(${orderItems.categoryIdSnapshot}, ${products.categoryId}) = ${filters.categoryId}`
          )
        : and(...orderWhere)
    )
    .groupBy(orderItems.productId);

  const returnRows = await db
    .select({
      productId: returnItems.productId,
      productNameSnapshot: sql<string>`max(${returnItems.productNameSnapshot})`,
      skuSnapshot: sql<string>`max(${returnItems.skuSnapshot})`,
      unitSnapshot: sql<string>`max(${returnItems.unitSnapshot})`,
      categoryIdSnapshot: sql<number | null>`max(coalesce(${orderItems.categoryIdSnapshot}, ${products.categoryId}))`,
      categoryNameSnapshot: sql<string | null>`max(${orderItems.categoryNameSnapshot})`,
      returnQty: sqlCastInt(sql`coalesce(sum(${returnItems.quantity}), 0)`),
      returnValuePaisa: sqlCastInt(sql`coalesce(sum(${returnItems.refundAmountPaisa}), 0)`),
    })
    .from(returnItems)
    .innerJoin(returns, eq(returnItems.returnId, returns.id))
    .innerJoin(orders, eq(returns.orderId, orders.id))
    .leftJoin(orderItems, eq(returnItems.orderItemId, orderItems.id))
    .leftJoin(products, eq(returnItems.productId, products.id))
    .where(
      filters.categoryId
        ? and(
            ...returnWhere,
            sql`COALESCE(${orderItems.categoryIdSnapshot}, ${products.categoryId}) = ${filters.categoryId}`
          )
        : and(...returnWhere)
    )
    .groupBy(returnItems.productId);

  // Fetch catalog metadata (including archived products so historical products always resolve!)
  const catalogRows = await db
    .select({
      id: products.id,
      name: products.name,
      sku: products.sku,
      brand: products.brand,
      unit: products.unit,
      categoryId: products.categoryId,
      categoryName: categories.name,
      status: products.status,
      currentQty: sql<number>`coalesce(${inventoryBalances.quantityOnHand}, ${products.currentQty})`,
      minStockLevel: products.minStockLevel,
    })
    .from(products)
    .leftJoin(categories, eq(products.categoryId, categories.id))
    .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId));

  const catalogById = new Map(catalogRows.map((p) => [p.id, p]));
  const salesByProd = new Map(salesRows.map((s) => [s.productId, s]));
  const returnsByProd = new Map(returnRows.map((r) => [r.productId, r]));

  const allProductIds = new Set<number>([
    ...catalogRows.map((p) => p.id),
    ...salesRows.map((s) => s.productId),
    ...returnRows.map((r) => r.productId),
  ]);

  let combined = Array.from(allProductIds).map((productId) => {
    const catProd = catalogById.get(productId);
    const s = salesByProd.get(productId);
    const r = returnsByProd.get(productId);

    const unitsSold = toInt(s?.unitsSold);
    const returnQty = toInt(r?.returnQty);
    const netUnitsSold = unitsSold - returnQty;
    const grossSalesPaisa = toInt(s?.grossSalesPaisa);
    const returnValuePaisa = toInt(r?.returnValuePaisa);
    const netSalesPaisa = grossSalesPaisa - returnValuePaisa;
    const currentQty = toInt(catProd?.currentQty);
    const minStockLevel = toInt(catProd?.minStockLevel);

    return {
      productId,
      // Prefer historical snapshot for past transactions when present, alongside current catalog info
      productName: s?.productNameSnapshot || r?.productNameSnapshot || catProd?.name || `Product #${productId}`,
      sku: s?.skuSnapshot || r?.skuSnapshot || catProd?.sku || '',
      unit: s?.unitSnapshot || r?.unitSnapshot || catProd?.unit || 'Piece',
      brand: catProd?.brand || null,
      categoryId: s?.categoryIdSnapshot ?? r?.categoryIdSnapshot ?? catProd?.categoryId ?? null,
      categoryName: s?.categoryNameSnapshot || r?.categoryNameSnapshot || catProd?.categoryName || 'Uncategorized',
      productStatus: catProd?.status || 'archived',
      currentQty,
      minStockLevel,
      stockStatus: currentQty <= 0 ? ('out' as const) : currentQty <= minStockLevel ? ('low' as const) : ('in' as const),
      unitsSold,
      returnQty,
      netUnitsSold,
      grossSalesPaisa,
      returnValuePaisa,
      netSalesPaisa,
    };
  });

  // Apply filters
  if (filters.categoryId) {
    combined = combined.filter((row) => row.categoryId === filters.categoryId);
  }
  if (filters.productStatus !== 'all') {
    combined = combined.filter((row) => row.productStatus === filters.productStatus);
  }
  if (filters.brand && filters.brand !== 'all') {
    const bLower = filters.brand.toLowerCase();
    combined = combined.filter((row) => (row.brand || '').toLowerCase() === bLower);
  }
  if (filters.q && filters.q.trim()) {
    const qLower = filters.q.trim().toLowerCase();
    combined = combined.filter(
      (row) =>
        row.productName.toLowerCase().includes(qLower) ||
        row.sku.toLowerCase().includes(qLower) ||
        (row.brand || '').toLowerCase().includes(qLower)
    );
  }

  // Filter rows that either had activity in period or are part of catalog (for lowest-selling visibility)
  const transacted = combined.filter((row) => row.unitsSold > 0 || row.returnQty > 0);

  const topChart = [...transacted]
    .sort((a, b) => {
      if (filters.metric === 'units') return b.netUnitsSold - a.netUnitsSold || b.netSalesPaisa - a.netSalesPaisa;
      if (filters.metric === 'returns') return b.returnQty - a.returnQty || b.returnValuePaisa - a.returnValuePaisa;
      return b.netSalesPaisa - a.netSalesPaisa || b.unitsSold - a.unitsSold;
    })
    .slice(0, 8);

  const mostReturned = [...transacted]
    .filter((row) => row.returnQty > 0)
    .sort((a, b) => b.returnQty - a.returnQty || b.returnValuePaisa - a.returnValuePaisa)
    .slice(0, 8);

  const lowestSelling = [...combined]
    .filter((row) => row.productStatus === 'active' || row.unitsSold > 0)
    .sort((a, b) => a.netUnitsSold - b.netUnitsSold || a.netSalesPaisa - b.netSalesPaisa)
    .slice(0, 8);

  const sortedTable = [...combined].sort((a, b) => {
    if (filters.sortBy === 'lowest_selling') {
      return a.netUnitsSold - b.netUnitsSold || a.netSalesPaisa - b.netSalesPaisa;
    }
    if (filters.sortBy === 'most_returned') {
      return b.returnQty - a.returnQty || b.returnValuePaisa - a.returnValuePaisa;
    }
    if (filters.sortBy === 'net_units') {
      return b.netUnitsSold - a.netUnitsSold || b.netSalesPaisa - a.netSalesPaisa;
    }
    return b.netSalesPaisa - a.netSalesPaisa || b.unitsSold - a.unitsSold;
  });

  const total = sortedTable.length;
  const offset = (filters.page - 1) * filters.pageSize;
  const items = sortedTable.slice(offset, offset + filters.pageSize);

  const brands = Array.from(
    new Set(catalogRows.map((p) => p.brand).filter((b): b is string => Boolean(b && b.trim())))
  ).sort();

  return {
    range: { label: bounds.label, viewMode: filters.viewMode },
    topChart,
    mostReturned,
    lowestSelling,
    brands,
    items,
    pagination: {
      total,
      page: filters.page,
      pageSize: filters.pageSize,
      totalPages: Math.max(1, Math.ceil(total / filters.pageSize)),
    },
  };
}

export async function getOwnerCategoryPerformance(filters: OwnerAnalyticsFilters) {
  const db = getRuntimeDb();
  const { categories, orderItems, orders, products, returnItems, returns } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const orderWhere = buildFilterSqlFragments(bounds, filters);
  const returnWhere = buildReturnConditions(bounds, filters);

  // Use historical categoryIdSnapshot / categoryNameSnapshot stored on order_items!
  const categoryExpr = sql<string>`COALESCE(${orderItems.categoryNameSnapshot}, ${categories.name}, 'Uncategorized')`;
  const categoryIdExpr = sql<number | null>`COALESCE(${orderItems.categoryIdSnapshot}, ${products.categoryId})`;

  const [salesByCat, returnsByCat] = await Promise.all([
    db
      .select({
        categoryId: categoryIdExpr,
        categoryName: categoryExpr,
        unitsSold: sqlCastInt(sql`coalesce(sum(${orderItems.quantity}), 0)`),
        grossSalesPaisa: sqlCastInt(sql`coalesce(sum(${orderItems.netLineTotalPaisa}), 0)`),
        orderCount: sql<number>`CAST(count(distinct ${orders.id}) AS INTEGER)`,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .leftJoin(products, eq(orderItems.productId, products.id))
      .leftJoin(categories, eq(products.categoryId, categories.id))
      .where(and(...orderWhere))
      .groupBy(categoryIdExpr, categoryExpr),
    db
      .select({
        categoryId: categoryIdExpr,
        categoryName: categoryExpr,
        returnQty: sqlCastInt(sql`coalesce(sum(${returnItems.quantity}), 0)`),
        returnValuePaisa: sqlCastInt(sql`coalesce(sum(${returnItems.refundAmountPaisa}), 0)`),
      })
      .from(returnItems)
      .innerJoin(returns, eq(returnItems.returnId, returns.id))
      .innerJoin(orders, eq(returns.orderId, orders.id))
      .leftJoin(orderItems, eq(returnItems.orderItemId, orderItems.id))
      .leftJoin(products, eq(returnItems.productId, products.id))
      .leftJoin(categories, eq(products.categoryId, categories.id))
      .where(and(...returnWhere))
      .groupBy(categoryIdExpr, categoryExpr),
  ]);

  const catMap = new Map<
    string,
    {
      categoryId: number | null;
      categoryName: string;
      orderCount: number;
      unitsSold: number;
      returnQty: number;
      netUnits: number;
      grossSalesPaisa: number;
      returnValuePaisa: number;
      netSalesPaisa: number;
    }
  >();

  for (const s of salesByCat) {
    const key = `${s.categoryId ?? 'none'}::${s.categoryName}`;
    const units = toInt(s.unitsSold);
    const gross = toInt(s.grossSalesPaisa);
    catMap.set(key, {
      categoryId: s.categoryId,
      categoryName: s.categoryName,
      orderCount: toInt(s.orderCount),
      unitsSold: units,
      returnQty: 0,
      netUnits: units,
      grossSalesPaisa: gross,
      returnValuePaisa: 0,
      netSalesPaisa: gross,
    });
  }

  for (const r of returnsByCat) {
    const key = `${r.categoryId ?? 'none'}::${r.categoryName}`;
    const cur = catMap.get(key) || {
      categoryId: r.categoryId,
      categoryName: r.categoryName,
      orderCount: 0,
      unitsSold: 0,
      returnQty: 0,
      netUnits: 0,
      grossSalesPaisa: 0,
      returnValuePaisa: 0,
      netSalesPaisa: 0,
    };
    const rQty = toInt(r.returnQty);
    const rVal = toInt(r.returnValuePaisa);
    cur.returnQty += rQty;
    cur.returnValuePaisa += rVal;
    cur.netUnits = cur.unitsSold - cur.returnQty;
    cur.netSalesPaisa = cur.grossSalesPaisa - cur.returnValuePaisa;
    catMap.set(key, cur);
  }

  const categoriesList = Array.from(catMap.values()).sort((a, b) => b.netSalesPaisa - a.netSalesPaisa);
  const totalNetSalesPaisa = categoriesList.reduce((s, c) => s + Math.max(0, c.netSalesPaisa), 0);

  return {
    range: { label: bounds.label, viewMode: filters.viewMode },
    categories: categoriesList.map((c) => ({
      ...c,
      sharePercent:
        totalNetSalesPaisa > 0 && c.netSalesPaisa > 0
          ? Math.round((c.netSalesPaisa / totalNetSalesPaisa) * 1000) / 10
          : 0,
    })),
  };
}

export async function getOwnerSellerPerformance(filters: OwnerAnalyticsFilters) {
  const db = getRuntimeDb();
  const { orderItems, orders, payments, returns, users } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const orderWhere = buildFilterSqlFragments(bounds, filters);
  const returnWhere = buildReturnConditions(bounds, filters);

  // Separate:
  // 1) Original sale seller attribution (orders.seller_id)
  // 2) Returns attributed to original sale seller (orders.seller_id)
  // 3) Returns physically processed by counter seller (returns.seller_id)
  // 4) Actual payments collected by staff (payments.user_id)
  const [allUsers, salesBySeller, unitsBySeller, returnsByOrigSeller, returnsProcessedBySeller, paymentsByStaff] =
    await Promise.all([
      db
        .select({
          id: users.id,
          fullName: users.fullName,
          username: users.username,
          role: users.role,
          isActive: users.isActive,
        })
        .from(users)
        .orderBy(asc(users.id)),
      db
        .select({
          sellerId: orders.sellerId,
          orderCount: sqlCountAllInt(),
          grossSalesPaisa: sqlCastInt(sql`coalesce(sum(${orders.grandTotalPaisa}), 0)`),
          discountsGivenPaisa: sqlCastInt(sql`coalesce(sum(${orders.discountPaisa}), 0)`),
        })
        .from(orders)
        .where(and(...orderWhere))
        .groupBy(orders.sellerId),
      db
        .select({
          sellerId: orders.sellerId,
          unitsSold: sqlCastInt(sql`coalesce(sum(${orderItems.quantity}), 0)`),
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(and(...orderWhere))
        .groupBy(orders.sellerId),
      db
        .select({
          sellerId: orders.sellerId,
          returnCount: sqlCountAllInt(),
          returnsPaisa: sqlCastInt(sql`coalesce(sum(${returns.totalRefundPaisa}), 0)`),
        })
        .from(returns)
        .innerJoin(orders, eq(returns.orderId, orders.id))
        .where(and(...returnWhere))
        .groupBy(orders.sellerId),
      db
        .select({
          processedBySellerId: returns.sellerId,
          processedCount: sqlCountAllInt(),
          processedPaisa: sqlCastInt(sql`coalesce(sum(${returns.totalRefundPaisa}), 0)`),
          flaggedCount: sqlCountFilterInt(sql`${eq(returns.flaggedForReview, true)}`),
        })
        .from(returns)
        .innerJoin(orders, eq(returns.orderId, orders.id))
        .where(
          and(
            eq(orders.orderStatus, 'completed'),
            filters.viewMode === 'original_order'
              ? and(gte(orders.soldAt, bounds.start), lte(orders.soldAt, bounds.end))
              : and(gte(returns.createdAt, bounds.start), lte(returns.createdAt, bounds.end))
          )
        )
        .groupBy(returns.sellerId),
      db
        .select({
          staffId: payments.userId,
          incomingPaisa: sqlCastInt(
            sql`coalesce(sum(case when ${payments.transactionType} in ('sale_payment', 'partial_payment') or (${payments.referenceType} = 'order' and ${payments.entryType} = 'adjustment') then ${payments.amountPaisa} else 0 end), 0)`
          ),
          reversedPaisa: sqlCastInt(
            sql`coalesce(sum(case when ${payments.transactionType} = 'payment_reversal' then ${payments.amountPaisa} else 0 end), 0)`
          ),
        })
        .from(payments)
        .where(
          and(
            gte(payments.receivedAt, bounds.start),
            lte(payments.receivedAt, bounds.end),
            inArray(payments.transactionType, ['sale_payment', 'partial_payment', 'payment_reversal', 'adjustment'])
          )
        )
        .groupBy(payments.userId),
    ]);

  const salesMap = new Map(salesBySeller.map((s) => [s.sellerId, s]));
  const unitsMap = new Map(unitsBySeller.map((u) => [u.sellerId, u]));
  const origRetMap = new Map(returnsByOrigSeller.map((r) => [r.sellerId, r]));
  const procRetMap = new Map(returnsProcessedBySeller.map((r) => [r.processedBySellerId, r]));
  const payMap = new Map(paymentsByStaff.map((p) => [p.staffId, p]));

  const sellers = allUsers
    .filter((u) => !filters.sellerId || u.id === filters.sellerId)
    .map((u) => {
      const s = salesMap.get(u.id);
      const unitRow = unitsMap.get(u.id);
      const origR = origRetMap.get(u.id);
      const procR = procRetMap.get(u.id);
      const pay = payMap.get(u.id);

      const orderCount = toInt(s?.orderCount);
      const grossSalesPaisa = toInt(s?.grossSalesPaisa);
      const discountsGivenPaisa = toInt(s?.discountsGivenPaisa);
      const unitsSold = toInt(unitRow?.unitsSold);

      const attributedReturnsCount = toInt(origR?.returnCount);
      const attributedReturnsPaisa = toInt(origR?.returnsPaisa);
      const netSalesPaisa = grossSalesPaisa - attributedReturnsPaisa;
      const averageOrderValuePaisa = orderCount > 0 ? Math.round(netSalesPaisa / orderCount) : 0;
      const returnRatePercent =
        grossSalesPaisa > 0 ? Math.round((attributedReturnsPaisa / grossSalesPaisa) * 1000) / 10 : null;

      const returnsProcessedCount = toInt(procR?.processedCount);
      const returnsProcessedPaisa = toInt(procR?.processedPaisa);
      const flaggedReturnsCount = toInt(procR?.flaggedCount);
      const paymentsCollectedPaisa = Math.max(0, toInt(pay?.incomingPaisa) - toInt(pay?.reversedPaisa));

      return {
        sellerId: u.id,
        fullName: u.fullName,
        username: u.username,
        role: u.role,
        isActive: u.isActive,
        orderCount,
        unitsSold,
        grossSalesPaisa,
        discountsGivenPaisa,
        attributedReturnsCount,
        attributedReturnsPaisa,
        netSalesPaisa,
        averageOrderValuePaisa,
        returnRatePercent,
        returnsProcessedCount,
        returnsProcessedPaisa,
        flaggedReturnsCount,
        paymentsCollectedPaisa,
      };
    })
    .sort((a, b) => b.netSalesPaisa - a.netSalesPaisa || b.orderCount - a.orderCount);

  return {
    range: { label: bounds.label, viewMode: filters.viewMode },
    attributionNote:
      'Gross Sales, Orders, Units, and Net Sales are attributed to the Original Sale Seller. Returns Processed separately tracks who processed the counter return.',
    sellers,
  };
}

export async function getOwnerSellerDetailAnalytics(
  sellerId: number,
  filters: OwnerAnalyticsFilters
) {
  const db = getRuntimeDb();
  const { customers, orderItems, orders, returns, users } = getRuntimeTables();
  const [sellerRow] = await db
    .select({
      id: users.id,
      fullName: users.fullName,
      username: users.username,
      role: users.role,
      isActive: users.isActive,
      lastLoginAt: users.lastLoginAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, sellerId))
    .limit(1);

  if (!sellerRow) return null;

  const scopedFilters: OwnerAnalyticsFilters = { ...filters, sellerId };
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);

  const [perfList, trends, recentOrders, processedReturns, topProducts] = await Promise.all([
    getOwnerSellerPerformance(scopedFilters),
    getOwnerSalesTrends(scopedFilters),
    db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        invoiceNumber: orders.invoiceNumber,
        customerName: sql<string>`coalesce(${orders.customerNameSnapshot}, ${customers.name})`,
        grandTotalPaisa: orders.grandTotalPaisa,
        returnedAmountPaisa: orders.returnedAmountPaisa,
        paidAmountPaisa: orders.paidAmountPaisa,
        paymentStatus: orders.paymentStatus,
        returnStatus: orders.returnStatus,
        soldAt: orders.soldAt,
      })
      .from(orders)
      .innerJoin(customers, eq(orders.customerId, customers.id))
      .where(
        and(
          eq(orders.sellerId, sellerId),
          eq(orders.orderStatus, 'completed'),
          gte(orders.soldAt, bounds.start),
          lte(orders.soldAt, bounds.end)
        )
      )
      .orderBy(desc(orders.soldAt))
      .limit(15),
    db
      .select({
        id: returns.id,
        returnNumber: returns.returnNumber,
        invoiceNumber: returns.invoiceNumber,
        orderId: returns.orderId,
        originalSellerId: orders.sellerId,
        originalSellerName: users.fullName,
        reason: returns.reason,
        refundStatus: returns.refundStatus,
        totalRefundPaisa: returns.totalRefundPaisa,
        refundedAmountPaisa: returns.refundedAmountPaisa,
        createdAt: returns.createdAt,
      })
      .from(returns)
      .innerJoin(orders, eq(returns.orderId, orders.id))
      .innerJoin(users, eq(orders.sellerId, users.id))
      .where(
        and(
          eq(returns.sellerId, sellerId),
          gte(returns.createdAt, bounds.start),
          lte(returns.createdAt, bounds.end)
        )
      )
      .orderBy(desc(returns.createdAt))
      .limit(15),
    db
      .select({
        productId: orderItems.productId,
        productName: sql<string>`max(${orderItems.productNameSnapshot})`,
        sku: sql<string>`max(${orderItems.skuSnapshot})`,
        unitsSold: sqlCastInt(sql`coalesce(sum(${orderItems.quantity}), 0)`),
        revenuePaisa: sqlCastInt(sql`coalesce(sum(${orderItems.netLineTotalPaisa}), 0)`),
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(
        and(
          eq(orders.sellerId, sellerId),
          eq(orders.orderStatus, 'completed'),
          gte(orders.soldAt, bounds.start),
          lte(orders.soldAt, bounds.end)
        )
      )
      .groupBy(orderItems.productId)
      .orderBy(desc(sql`coalesce(sum(${orderItems.netLineTotalPaisa}), 0)`))
      .limit(8),
  ]);

  return {
    seller: sellerRow,
    metrics: perfList.sellers[0] || null,
    range: perfList.range,
    trendSeries: trends.series,
    topProducts: topProducts.map((p) => ({
      productId: p.productId,
      productName: p.productName,
      sku: p.sku,
      unitsSold: toInt(p.unitsSold),
      revenuePaisa: toInt(p.revenuePaisa),
    })),
    recentOrders,
    processedReturns,
  };
}

export async function getOwnerInventorySummary(filters: {
  preset: string;
  start?: string;
  end?: string;
  movementType: string;
  page: number;
  pageSize: number;
}) {
  await ensureLegacyStockBatches();
  const db = getRuntimeDb();
  const {
    inventoryBalances,
    inventoryMovements,
    orderItems,
    orders,
    products,
    returnItems,
    returns,
    stockCounts,
    stockPurchases,
    users,
  } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const todayYmd = todayKarachiYmd();
  const plus30Ymd = shiftKarachiDays(todayYmd, 30);

  const movWhere: SQL[] = [
    gte(inventoryMovements.createdAt, bounds.start),
    lte(inventoryMovements.createdAt, bounds.end),
  ];
  if (filters.movementType && filters.movementType !== 'all') {
    movWhere.push(eq(inventoryMovements.movementType, filters.movementType));
  }

  const invDayBucket = sqlKarachiDayExpr(inventoryMovements.createdAt);

  const [
    activeProdRows,
    breakdownMap,
    batchHealthRows,
    pendingCountsRes,
    damageExpireMovRows,
    damageExpireRetRows,
    movementBreakdown,
    dailyTrendRows,
    recentPurchases,
    recentAdjustments,
    topSoldRows,
    movCountRes,
    movRows,
  ] = await Promise.all([
    db
      .select({
        id: products.id,
        minStockLevel: products.minStockLevel,
        targetStockLevel: products.targetStockLevel,
        sellingPricePaisa: products.sellingPricePaisa,
        purchasePricePaisa: products.purchasePricePaisa,
        currentQty: products.currentQty,
        balanceQty: inventoryBalances.quantityOnHand,
        wacPaisa: inventoryBalances.weightedAverageCostPaisa,
      })
      .from(products)
      .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
      .where(eq(products.status, 'active')),
    getProductStockBreakdownMap(),
    executeRawRows(
      db,
      sql`
      SELECT
        CAST(COUNT(*) FILTER (WHERE b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd}) AS INTEGER) AS expired_batches,
        CAST(COALESCE(SUM(CASE WHEN b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd} THEN b.remaining_quantity ELSE 0 END), 0) AS INTEGER) AS expired_units,
        CAST(COALESCE(SUM(CASE WHEN b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd} THEN CAST(b.remaining_quantity AS INTEGER) * CAST(b.unit_cost_snapshot_paisa AS INTEGER) ELSE 0 END), 0) AS INTEGER) AS expired_cost_paisa,
        CAST(COUNT(*) FILTER (WHERE b.status = 'active' AND b.remaining_quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30Ymd}) AS INTEGER) AS exp30_batches,
        CAST(COALESCE(SUM(CASE WHEN b.status = 'active' AND b.remaining_quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30Ymd} THEN b.remaining_quantity ELSE 0 END), 0) AS INTEGER) AS exp30_units,
        CAST(COALESCE(SUM(CASE WHEN b.status = 'quarantined' AND b.remaining_quantity > 0 THEN b.remaining_quantity ELSE 0 END), 0) AS INTEGER) AS quarantined_units,
        CAST(COALESCE(SUM(CASE WHEN b.status = 'quarantined' AND b.remaining_quantity > 0 THEN CAST(b.remaining_quantity AS INTEGER) * CAST(b.unit_cost_snapshot_paisa AS INTEGER) ELSE 0 END), 0) AS INTEGER) AS quarantined_cost_paisa
      FROM inventory_batches b
      INNER JOIN products p ON p.id = b.product_id
      WHERE p.status = 'active'
    `
    ),
    db
      .select({ count: sqlCountAllInt() })
      .from(stockCounts)
      .where(inArray(stockCounts.status, ['draft', 'in_progress'])),
    db
      .select({
        damagedUnits: sqlCastInt(
          sql`coalesce(sum(case when ${inventoryMovements.movementType} = 'damaged' then abs(${inventoryMovements.quantityChange}) else 0 end), 0)`
        ),
        damagedCostPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${inventoryMovements.movementType} = 'damaged' then ${inventoryMovements.totalCostPaisa} else 0 end), 0)`
        ),
        expiredUnits: sqlCastInt(
          sql`coalesce(sum(case when ${inventoryMovements.movementType} = 'expired' then abs(${inventoryMovements.quantityChange}) else 0 end), 0)`
        ),
        expiredCostPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${inventoryMovements.movementType} = 'expired' then ${inventoryMovements.totalCostPaisa} else 0 end), 0)`
        ),
      })
      .from(inventoryMovements)
      .where(and(gte(inventoryMovements.createdAt, bounds.start), lte(inventoryMovements.createdAt, bounds.end))),
    db
      .select({
        damagedReturnUnits: sqlCastInt(
          sql`coalesce(sum(case when ${returnItems.disposition} = 'damaged' then ${returnItems.quantity} else 0 end), 0)`
        ),
        damagedReturnCostPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${returnItems.disposition} = 'damaged' then CAST(${returnItems.quantity} AS INTEGER) * CAST(${returnItems.unitPurchaseCostPaisa} AS INTEGER) else 0 end), 0)`
        ),
        expiredReturnUnits: sqlCastInt(
          sql`coalesce(sum(case when ${returnItems.disposition} = 'expired' then ${returnItems.quantity} else 0 end), 0)`
        ),
        expiredReturnCostPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${returnItems.disposition} = 'expired' then CAST(${returnItems.quantity} AS INTEGER) * CAST(${returnItems.unitPurchaseCostPaisa} AS INTEGER) else 0 end), 0)`
        ),
      })
      .from(returnItems)
      .innerJoin(returns, eq(returnItems.returnId, returns.id))
      .where(and(gte(returns.createdAt, bounds.start), lte(returns.createdAt, bounds.end))),
    db
      .select({
        movementType: inventoryMovements.movementType,
        entryCount: sqlCountAllInt(),
        netQuantityChange: sqlCastInt(sql`coalesce(sum(${inventoryMovements.quantityChange}), 0)`),
        totalCostPaisa: sqlCastInt(sql`coalesce(sum(${inventoryMovements.totalCostPaisa}), 0)`),
      })
      .from(inventoryMovements)
      .where(and(gte(inventoryMovements.createdAt, bounds.start), lte(inventoryMovements.createdAt, bounds.end)))
      .groupBy(inventoryMovements.movementType),
    db
      .select({
        date: invDayBucket,
        inboundUnits: sqlCastInt(
          sql`coalesce(sum(case when ${inventoryMovements.quantityChange} > 0 then ${inventoryMovements.quantityChange} else 0 end), 0)`
        ),
        outboundUnits: sqlCastInt(
          sql`coalesce(sum(case when ${inventoryMovements.quantityChange} < 0 then abs(${inventoryMovements.quantityChange}) else 0 end), 0)`
        ),
      })
      .from(inventoryMovements)
      .where(and(...movWhere))
      .groupBy(invDayBucket)
      .orderBy(asc(invDayBucket)),
    db
      .select({
        id: stockPurchases.id,
        purchaseNumber: stockPurchases.purchaseNumber,
        supplierName: stockPurchases.supplierName,
        purchaseStatus: stockPurchases.purchaseStatus,
        paymentStatus: stockPurchases.paymentStatus,
        totalAmountPaisa: stockPurchases.totalAmountPaisa,
        purchaseDate: stockPurchases.purchaseDate,
      })
      .from(stockPurchases)
      .orderBy(desc(stockPurchases.purchaseDate), desc(stockPurchases.id))
      .limit(8),
    db
      .select({
        id: inventoryMovements.id,
        productId: inventoryMovements.productId,
        batchId: inventoryMovements.batchId,
        batchNumberSnapshot: inventoryMovements.batchNumberSnapshot,
        productName: products.name,
        sku: products.sku,
        movementType: inventoryMovements.movementType,
        quantityChange: inventoryMovements.quantityChange,
        totalCostPaisa: inventoryMovements.totalCostPaisa,
        reason: inventoryMovements.reason,
        userName: users.fullName,
        createdAt: inventoryMovements.createdAt,
      })
      .from(inventoryMovements)
      .innerJoin(products, eq(inventoryMovements.productId, products.id))
      .innerJoin(users, eq(inventoryMovements.userId, users.id))
      .where(
        inArray(inventoryMovements.movementType, [
          'stock_correction',
          'manual_adjustment',
          'damaged',
          'expired',
          'lost',
          'quarantine',
          'quarantine_release',
          'opening_stock',
        ])
      )
      .orderBy(desc(inventoryMovements.createdAt))
      .limit(8),
    db
      .select({
        productId: orderItems.productId,
        productName: sql<string>`max(${orderItems.productNameSnapshot})`,
        sku: sql<string>`max(${orderItems.skuSnapshot})`,
        unitsSold: sqlCastInt(sql`coalesce(sum(${orderItems.quantity} - ${orderItems.returnedQty}), 0)`),
        currentQty: sql<number>`coalesce(max(${inventoryBalances.quantityOnHand}), max(${products.currentQty}))`,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .innerJoin(products, eq(orderItems.productId, products.id))
      .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
      .where(
        and(
          eq(orders.orderStatus, 'completed'),
          gte(orders.soldAt, bounds.start),
          lte(orders.soldAt, bounds.end)
        )
      )
      .groupBy(orderItems.productId)
      .orderBy(desc(sql`coalesce(sum(${orderItems.quantity} - ${orderItems.returnedQty}), 0)`))
      .limit(8),
    db
      .select({ total: sqlCountAllInt() })
      .from(inventoryMovements)
      .where(and(...movWhere)),
    db
      .select({
        id: inventoryMovements.id,
        productId: inventoryMovements.productId,
        batchId: inventoryMovements.batchId,
        batchNumberSnapshot: inventoryMovements.batchNumberSnapshot,
        productName: products.name,
        sku: products.sku,
        movementType: inventoryMovements.movementType,
        quantityChange: inventoryMovements.quantityChange,
        previousQty: inventoryMovements.previousQty,
        newQty: inventoryMovements.newQty,
        unitCostSnapshotPaisa: inventoryMovements.unitCostSnapshotPaisa,
        totalCostPaisa: inventoryMovements.totalCostPaisa,
        reason: inventoryMovements.reason,
        userName: users.fullName,
        createdAt: inventoryMovements.createdAt,
      })
      .from(inventoryMovements)
      .innerJoin(products, eq(inventoryMovements.productId, products.id))
      .innerJoin(users, eq(inventoryMovements.userId, users.id))
      .where(and(...movWhere))
      .orderBy(desc(inventoryMovements.createdAt), desc(inventoryMovements.id))
      .limit(filters.pageSize)
      .offset((filters.page - 1) * filters.pageSize),
  ]);

  let totalSaleableUnits = 0;
  let totalOnHandUnits = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;
  let reorderNeededCount = 0;
  let inventoryCostBigInt = 0n;
  let inventoryRetailBigInt = 0n;

  for (const p of activeProdRows) {
    const onHand = Math.max(0, toInt(p.balanceQty ?? p.currentQty));
    const bd = breakdownMap.get(p.id);
    const saleable = bd ? bd.saleableQty : onHand;
    const wac = Math.max(0, toInt(p.wacPaisa ?? p.purchasePricePaisa));

    totalOnHandUnits += onHand;
    totalSaleableUnits += saleable;
    inventoryCostBigInt += BigInt(onHand) * BigInt(wac);
    inventoryRetailBigInt += BigInt(saleable) * BigInt(Math.max(0, toInt(p.sellingPricePaisa)));

    if (saleable <= 0) {
      outOfStockCount += 1;
      reorderNeededCount += 1;
    } else if (saleable <= p.minStockLevel) {
      lowStockCount += 1;
      reorderNeededCount += 1;
    } else if (p.targetStockLevel > 0 && saleable < p.targetStockLevel) {
      reorderNeededCount += 1;
    }
  }

  const bh = (batchHealthRows[0] || {}) as Record<string, unknown>;
  const dm = damageExpireMovRows[0];
  const dr = damageExpireRetRows[0];
  const totalMovements = toInt(movCountRes[0]?.total);

  return {
    range: { label: bounds.label, movementType: filters.movementType },
    valuationMethod: 'Weighted Average Cost (WAC) across on-hand inventory with batch saleability breakdown',
    summary: {
      activeProductsCount: activeProdRows.length,
      totalSaleableUnits,
      totalOnHandUnits,
      lowStockCount,
      outOfStockCount,
      reorderNeededCount,
      inventoryCostValuePaisa: Number(inventoryCostBigInt),
      inventoryRetailValuePaisa: Number(inventoryRetailBigInt),
      expiredBatchesCount: toInt(bh.expired_batches),
      expiredOnHandUnits: toInt(bh.expired_units),
      expiredOnHandCostPaisa: toInt(bh.expired_cost_paisa),
      expiring30dBatches: toInt(bh.exp30_batches),
      expiring30dUnits: toInt(bh.exp30_units),
      quarantinedUnits: toInt(bh.quarantined_units),
      quarantinedCostPaisa: toInt(bh.quarantined_cost_paisa),
      pendingStockCountsCount: toInt(pendingCountsRes[0]?.count),
      damagedStockUnits: toInt(dm?.damagedUnits) + toInt(dr?.damagedReturnUnits),
      damagedStockCostPaisa: toInt(dm?.damagedCostPaisa) + toInt(dr?.damagedReturnCostPaisa),
      expiredStockUnits: toInt(dm?.expiredUnits) + toInt(dr?.expiredReturnUnits),
      expiredStockCostPaisa: toInt(dm?.expiredCostPaisa) + toInt(dr?.expiredReturnCostPaisa),
    },
    movementBreakdown: movementBreakdown.map((m) => ({
      movementType: m.movementType,
      entryCount: toInt(m.entryCount),
      netQuantityChange: toInt(m.netQuantityChange),
      totalCostPaisa: toInt(m.totalCostPaisa),
    })),
    movementTrend: dailyTrendRows.map((d) => ({
      date: d.date,
      inboundUnits: toInt(d.inboundUnits),
      outboundUnits: toInt(d.outboundUnits),
    })),
    recentPurchases,
    recentAdjustments,
    mostSoldProducts: topSoldRows.map((p) => ({
      productId: p.productId,
      productName: p.productName,
      sku: p.sku,
      unitsSold: toInt(p.unitsSold),
      currentQty: toInt(p.currentQty),
    })),
    movements: movRows,
    pagination: {
      total: totalMovements,
      page: filters.page,
      pageSize: filters.pageSize,
      totalPages: Math.max(1, Math.ceil(totalMovements / filters.pageSize)),
    },
  };
}

export async function getOwnerProfitSummary(filters: OwnerAnalyticsFilters) {
  const db = getRuntimeDb();
  const { expenses, stockPurchases } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const [periodMetrics, expenseRows, purchaseAcquisitionRows] = await Promise.all([
    computePeriodHeadlineMetrics(bounds, filters),
    db
      .select({
        category: expenses.category,
        amountPaisa: sqlCastInt(sql`coalesce(sum(${expenses.amountPaisa}), 0)`),
      })
      .from(expenses)
      .where(
        and(
          eq(expenses.status, 'posted'),
          gte(expenses.expenseDate, bounds.start),
          lte(expenses.expenseDate, bounds.end)
        )
      )
      .groupBy(expenses.category),
    db
      .select({
        receivedPurchasesCount: sqlCountAllInt(),
        inventoryPurchasedPaisa: sqlCastInt(sql`coalesce(sum(${stockPurchases.totalAmountPaisa}), 0)`),
      })
      .from(stockPurchases)
      .where(
        and(
          eq(stockPurchases.purchaseStatus, 'received'),
          gte(stockPurchases.purchaseDate, bounds.start),
          lte(stockPurchases.purchaseDate, bounds.end)
        )
      ),
  ]);

  const operatingExpensesPaisa = expenseRows.reduce((s, e) => s + toInt(e.amountPaisa), 0);
  const netProfitEstimatePaisa = periodMetrics.estimatedGrossProfitPaisa - operatingExpensesPaisa;
  const grossMarginPercent =
    periodMetrics.netSalesPaisa > 0
      ? Math.round((periodMetrics.estimatedGrossProfitPaisa / periodMetrics.netSalesPaisa) * 1000) / 10
      : null;

  return {
    range: { label: bounds.label, viewMode: filters.viewMode },
    methodology: {
      grossProfitFormula: 'Estimated Gross Profit = Net Revenue (Gross Sales - Valid Returns) - Retained COGS',
      cogsTreatment:
        'Uses original item purchase cost snapshots at sale. Restocked returns reverse associated COGS; damaged/expired returns are NOT reversed.',
      purchasesExclusion:
        'Inventory stock purchases are asset acquisitions and are NOT subtracted from Gross Profit or mixed into Operating Expenses.',
      netProfitCaveat:
        'Operating Expenses are shown separately. Estimated Operating Net = Estimated Gross Profit minus Recorded Operating Expenses; does not include unrecorded external taxes or depreciation.',
    },
    statement: {
      grossSalesPaisa: periodMetrics.grossSalesPaisa,
      returnsPaisa: periodMetrics.returnsPaisa,
      netRevenuePaisa: periodMetrics.netSalesPaisa,
      discountsPaisa: periodMetrics.discountsPaisa,
      grossCogsPaisa: periodMetrics.grossCogsPaisa,
      restockedCogsReversalPaisa: periodMetrics.restockedCogsReversalPaisa,
      damagedExpiredCostLossPaisa: periodMetrics.damagedExpiredCostLossPaisa,
      retainedCogsPaisa: periodMetrics.retainedCogsPaisa,
      estimatedGrossProfitPaisa: periodMetrics.estimatedGrossProfitPaisa,
      grossMarginPercent,
      operatingExpensesPaisa,
      estimatedOperatingNetPaisa: netProfitEstimatePaisa,
      inventoryPurchasedAssetPaisa: toInt(purchaseAcquisitionRows[0]?.inventoryPurchasedPaisa),
      receivedPurchasesCount: toInt(purchaseAcquisitionRows[0]?.receivedPurchasesCount),
    },
    expenseBreakdown: expenseRows.map((e) => ({
      category: e.category,
      amountPaisa: toInt(e.amountPaisa),
    })),
  };
}

export async function getOwnerRecentActivity(limit = 20) {
  const db = getRuntimeDb();
  const { auditLogs, inventoryMovements, orders, products, refunds, returns, stockPurchases, users } = getRuntimeTables();
  const perSourceLimit = Math.min(12, Math.max(5, Math.ceil(limit / 2)));

  const [recentOrders, recentReturns, recentRefunds, recentPurchases, recentMovements, recentProducts] =
    await Promise.all([
      db
        .select({
          id: orders.id,
          ref: orders.invoiceNumber,
          actorName: users.fullName,
          amountPaisa: orders.grandTotalPaisa,
          subtitle: sql<string>`coalesce(${orders.customerNameSnapshot}, 'Customer') || ' · ' || ${orders.paymentStatus}`,
          at: orders.soldAt,
        })
        .from(orders)
        .innerJoin(users, eq(orders.sellerId, users.id))
        .where(eq(orders.orderStatus, 'completed'))
        .orderBy(desc(orders.soldAt))
        .limit(perSourceLimit),
      db
        .select({
          id: returns.id,
          ref: returns.returnNumber,
          actorName: users.fullName,
          amountPaisa: returns.totalRefundPaisa,
          subtitle: sql<string>`${returns.invoiceNumber} || ' · ' || ${returns.reason}`,
          at: returns.createdAt,
        })
        .from(returns)
        .innerJoin(users, eq(returns.sellerId, users.id))
        .orderBy(desc(returns.createdAt))
        .limit(perSourceLimit),
      db
        .select({
          id: refunds.returnId,
          ref: refunds.refundNumber,
          actorName: users.fullName,
          amountPaisa: refunds.amountPaisa,
          subtitle: refunds.refundMethod,
          at: refunds.refundedAt,
        })
        .from(refunds)
        .innerJoin(users, eq(refunds.processedByUserId, users.id))
        .orderBy(desc(refunds.refundedAt))
        .limit(perSourceLimit),
      db
        .select({
          id: stockPurchases.id,
          ref: stockPurchases.purchaseNumber,
          actorName: users.fullName,
          amountPaisa: stockPurchases.totalAmountPaisa,
          subtitle: sql<string>`coalesce(${stockPurchases.supplierName}, 'Supplier') || ' · ' || ${stockPurchases.purchaseStatus}`,
          at: stockPurchases.createdAt,
        })
        .from(stockPurchases)
        .innerJoin(users, eq(stockPurchases.createdBy, users.id))
        .orderBy(desc(stockPurchases.createdAt))
        .limit(perSourceLimit),
      db
        .select({
          id: inventoryMovements.id,
          productId: inventoryMovements.productId,
          ref: products.sku,
          actorName: users.fullName,
          quantityChange: inventoryMovements.quantityChange,
          movementType: inventoryMovements.movementType,
          subtitle: products.name,
          at: inventoryMovements.createdAt,
        })
        .from(inventoryMovements)
        .innerJoin(products, eq(inventoryMovements.productId, products.id))
        .innerJoin(users, eq(inventoryMovements.userId, users.id))
        .where(ne(inventoryMovements.movementType, 'sale'))
        .orderBy(desc(inventoryMovements.createdAt))
        .limit(perSourceLimit),
      db
        .select({
          id: products.id,
          ref: products.sku,
          name: products.name,
          sellingPricePaisa: products.sellingPricePaisa,
          at: products.createdAt,
        })
        .from(products)
        .orderBy(desc(products.createdAt))
        .limit(5),
    ]);

  const events: Array<{
    key: string;
    eventType: 'sale' | 'return' | 'refund' | 'purchase' | 'inventory' | 'product';
    label: string;
    referenceNumber: string;
    actorName: string;
    detail: string;
    amountPaisa: number | null;
    quantityChange: number | null;
    occurredAt: string;
    linkPath: string;
  }> = [];

  for (const o of recentOrders) {
    events.push({
      key: `sale-${o.id}`,
      eventType: 'sale',
      label: 'New Sale',
      referenceNumber: o.ref,
      actorName: o.actorName,
      detail: o.subtitle,
      amountPaisa: toInt(o.amountPaisa),
      quantityChange: null,
      occurredAt: toDateValue(o.at).toISOString(),
      linkPath: `/owner/orders/${o.id}`,
    });
  }
  for (const r of recentReturns) {
    events.push({
      key: `return-${r.id}`,
      eventType: 'return',
      label: 'Customer Return',
      referenceNumber: r.ref,
      actorName: r.actorName,
      detail: r.subtitle,
      amountPaisa: toInt(r.amountPaisa),
      quantityChange: null,
      occurredAt: toDateValue(r.at).toISOString(),
      linkPath: `/owner/returns/${r.id}`,
    });
  }
  for (const rf of recentRefunds) {
    events.push({
      key: `refund-${rf.ref}`,
      eventType: 'refund',
      label: 'Refund Issued',
      referenceNumber: rf.ref,
      actorName: rf.actorName,
      detail: rf.subtitle.replace('_', ' '),
      amountPaisa: toInt(rf.amountPaisa),
      quantityChange: null,
      occurredAt: toDateValue(rf.at).toISOString(),
      linkPath: `/owner/returns/${rf.id}`,
    });
  }
  for (const sp of recentPurchases) {
    events.push({
      key: `purchase-${sp.id}`,
      eventType: 'purchase',
      label: 'Stock Purchase',
      referenceNumber: sp.ref,
      actorName: sp.actorName,
      detail: sp.subtitle,
      amountPaisa: toInt(sp.amountPaisa),
      quantityChange: null,
      occurredAt: toDateValue(sp.at).toISOString(),
      linkPath: `/owner/purchases/${sp.id}`,
    });
  }
  for (const m of recentMovements) {
    events.push({
      key: `mov-${m.id}`,
      eventType: 'inventory',
      label: `Stock (${m.movementType.replace('_', ' ')})`,
      referenceNumber: m.ref,
      actorName: m.actorName,
      detail: m.subtitle,
      amountPaisa: null,
      quantityChange: toInt(m.quantityChange),
      occurredAt: toDateValue(m.at).toISOString(),
      linkPath: `/owner/products/${m.productId}`,
    });
  }
  for (const p of recentProducts) {
    events.push({
      key: `prod-${p.id}`,
      eventType: 'product',
      label: 'New Product',
      referenceNumber: p.ref,
      actorName: 'Shop Owner',
      detail: p.name,
      amountPaisa: toInt(p.sellingPricePaisa),
      quantityChange: null,
      occurredAt: toDateValue(p.at).toISOString(),
      linkPath: `/owner/products/${p.id}`,
    });
  }

  events.sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime());

  // Also grab latest high-level seller login/account event count cleanly without exposing sensitive payloads
  const auditCountRes = await db.select({ count: sqlCountAllInt() }).from(auditLogs);

  return {
    events: events.slice(0, limit),
    totalAuditEvents: toInt(auditCountRes[0]?.count),
  };
}

// =============================================================================
// SELLER ANALYTICS (Strictly scoped by actor.id; zero costs, COGS, or profit)
// =============================================================================

export async function getSellerSummaryAnalytics(
  sellerId: number,
  filters: { preset: string; start?: string; end?: string }
) {
  const db = getRuntimeDb();
  const { orderItems, orders, payments, returns } = getRuntimeTables();
  const todayBounds = getDateRangeBounds('today');
  const weekBounds = getDateRangeBounds('this_week');
  const monthBounds = getDateRangeBounds('this_month');
  const selectedBounds = getDateRangeBounds(filters.preset, filters.start, filters.end);

  const [todayRes, weekRes, monthRes, periodOrdersRes, periodUnitsRes, periodReturnsRes, periodPaymentsRes] =
    await Promise.all([
      db
        .select({
          grossSalesPaisa: sqlCastInt(sql`coalesce(sum(${orders.grandTotalPaisa}), 0)`),
          orderCount: sqlCountAllInt(),
        })
        .from(orders)
        .where(
          and(
            eq(orders.sellerId, sellerId),
            eq(orders.orderStatus, 'completed'),
            gte(orders.soldAt, todayBounds.start),
            lte(orders.soldAt, todayBounds.end)
          )
        ),
      db
        .select({
          grossSalesPaisa: sqlCastInt(sql`coalesce(sum(${orders.grandTotalPaisa}), 0)`),
        })
        .from(orders)
        .where(
          and(
            eq(orders.sellerId, sellerId),
            eq(orders.orderStatus, 'completed'),
            gte(orders.soldAt, weekBounds.start),
            lte(orders.soldAt, weekBounds.end)
          )
        ),
      db
        .select({
          grossSalesPaisa: sqlCastInt(sql`coalesce(sum(${orders.grandTotalPaisa}), 0)`),
        })
        .from(orders)
        .where(
          and(
            eq(orders.sellerId, sellerId),
            eq(orders.orderStatus, 'completed'),
            gte(orders.soldAt, monthBounds.start),
            lte(orders.soldAt, monthBounds.end)
          )
        ),
      db
        .select({
          grossSalesPaisa: sqlCastInt(sql`coalesce(sum(${orders.grandTotalPaisa}), 0)`),
          orderCount: sqlCountAllInt(),
        })
        .from(orders)
        .where(
          and(
            eq(orders.sellerId, sellerId),
            eq(orders.orderStatus, 'completed'),
            gte(orders.soldAt, selectedBounds.start),
            lte(orders.soldAt, selectedBounds.end)
          )
        ),
      db
        .select({
          unitsSold: sqlCastInt(sql`coalesce(sum(${orderItems.quantity}), 0)`),
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(
          and(
            eq(orders.sellerId, sellerId),
            eq(orders.orderStatus, 'completed'),
            gte(orders.soldAt, selectedBounds.start),
            lte(orders.soldAt, selectedBounds.end)
          )
        ),
      db
        .select({
          returnsProcessedCount: sqlCountAllInt(),
          returnsProcessedPaisa: sqlCastInt(sql`coalesce(sum(${returns.totalRefundPaisa}), 0)`),
        })
        .from(returns)
        .where(
          and(
            eq(returns.sellerId, sellerId),
            gte(returns.createdAt, selectedBounds.start),
            lte(returns.createdAt, selectedBounds.end)
          )
        ),
      db
        .select({
          incomingPaisa: sqlCastInt(
            sql`coalesce(sum(case when ${payments.transactionType} in ('sale_payment', 'partial_payment') or (${payments.referenceType} = 'order' and ${payments.entryType} = 'adjustment') then ${payments.amountPaisa} else 0 end), 0)`
          ),
          reversedPaisa: sqlCastInt(
            sql`coalesce(sum(case when ${payments.transactionType} = 'payment_reversal' then ${payments.amountPaisa} else 0 end), 0)`
          ),
        })
        .from(payments)
        .where(
          and(
            eq(payments.userId, sellerId),
            gte(payments.receivedAt, selectedBounds.start),
            lte(payments.receivedAt, selectedBounds.end),
            inArray(payments.transactionType, ['sale_payment', 'partial_payment', 'payment_reversal', 'adjustment'])
          )
        ),
    ]);

  const periodGrossSalesPaisa = toInt(periodOrdersRes[0]?.grossSalesPaisa);
  const periodReturnsProcessedPaisa = toInt(periodReturnsRes[0]?.returnsProcessedPaisa);
  const periodOrderCount = toInt(periodOrdersRes[0]?.orderCount);
  const periodNetSalesPaisa = periodGrossSalesPaisa - periodReturnsProcessedPaisa;

  return {
    range: {
      preset: filters.preset,
      label: selectedBounds.label,
      startYmd: selectedBounds.startYmd,
      endYmd: selectedBounds.endYmd,
    },
    kpis: {
      mySalesTodayPaisa: toInt(todayRes[0]?.grossSalesPaisa),
      myOrdersTodayCount: toInt(todayRes[0]?.orderCount),
      mySalesThisWeekPaisa: toInt(weekRes[0]?.grossSalesPaisa),
      mySalesThisMonthPaisa: toInt(monthRes[0]?.grossSalesPaisa),
      myPeriodGrossSalesPaisa: periodGrossSalesPaisa,
      myPeriodReturnsProcessedPaisa: periodReturnsProcessedPaisa,
      myPeriodNetSalesPaisa: periodNetSalesPaisa,
      myOrdersCount: periodOrderCount,
      myReturnsProcessedCount: toInt(periodReturnsRes[0]?.returnsProcessedCount),
      myUnitsSold: toInt(periodUnitsRes[0]?.unitsSold),
      myAverageOrderValuePaisa: periodOrderCount > 0 ? Math.round(periodNetSalesPaisa / periodOrderCount) : 0,
      myPaymentsCollectedPaisa: Math.max(
        0,
        toInt(periodPaymentsRes[0]?.incomingPaisa) - toInt(periodPaymentsRes[0]?.reversedPaisa)
      ),
    },
  };
}

export async function getSellerSalesTrends(
  sellerId: number,
  filters: { preset: string; start?: string; end?: string; granularity: AnalyticsGranularity }
) {
  const db = getRuntimeDb();
  const { orders, payments, returns } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const salesBucketExpr = getBucketExpression(orders.soldAt, filters.granularity);
  const returnBucketExpr = getBucketExpression(returns.createdAt, filters.granularity);

  const [salesRows, returnRows, payRows] = await Promise.all([
    db
      .select({
        bucket: salesBucketExpr,
        grossSalesPaisa: sqlCastInt(sql`coalesce(sum(${orders.grandTotalPaisa}), 0)`),
        orderCount: sqlCountAllInt(),
      })
      .from(orders)
      .where(
        and(
          eq(orders.sellerId, sellerId),
          eq(orders.orderStatus, 'completed'),
          gte(orders.soldAt, bounds.start),
          lte(orders.soldAt, bounds.end)
        )
      )
      .groupBy(salesBucketExpr),
    db
      .select({
        bucket: returnBucketExpr,
        returnsPaisa: sqlCastInt(sql`coalesce(sum(${returns.totalRefundPaisa}), 0)`),
      })
      .from(returns)
      .where(
        and(
          eq(returns.sellerId, sellerId),
          gte(returns.createdAt, bounds.start),
          lte(returns.createdAt, bounds.end)
        )
      )
      .groupBy(returnBucketExpr),
    db
      .select({
        method: payments.paymentMethod,
        incomingPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${payments.transactionType} in ('sale_payment', 'partial_payment') then ${payments.amountPaisa} else 0 end), 0)`
        ),
        reversedPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${payments.transactionType} = 'payment_reversal' then ${payments.amountPaisa} else 0 end), 0)`
        ),
        txCount: sqlCountAllInt(),
      })
      .from(payments)
      .where(
        and(
          eq(payments.userId, sellerId),
          gte(payments.receivedAt, bounds.start),
          lte(payments.receivedAt, bounds.end),
          inArray(payments.transactionType, ['sale_payment', 'partial_payment', 'payment_reversal'])
        )
      )
      .groupBy(payments.paymentMethod),
  ]);

  const bucketMap = new Map<
    string,
    { bucket: string; grossSalesPaisa: number; returnsPaisa: number; netSalesPaisa: number; orderCount: number }
  >();
  for (const b of enumerateDateBuckets(bounds.startYmd, bounds.endYmd, filters.granularity)) {
    bucketMap.set(b, { bucket: b, grossSalesPaisa: 0, returnsPaisa: 0, netSalesPaisa: 0, orderCount: 0 });
  }
  for (const s of salesRows) {
    const cur = bucketMap.get(s.bucket) || {
      bucket: s.bucket,
      grossSalesPaisa: 0,
      returnsPaisa: 0,
      netSalesPaisa: 0,
      orderCount: 0,
    };
    cur.grossSalesPaisa += toInt(s.grossSalesPaisa);
    cur.orderCount += toInt(s.orderCount);
    cur.netSalesPaisa = cur.grossSalesPaisa - cur.returnsPaisa;
    bucketMap.set(s.bucket, cur);
  }
  for (const r of returnRows) {
    const cur = bucketMap.get(r.bucket) || {
      bucket: r.bucket,
      grossSalesPaisa: 0,
      returnsPaisa: 0,
      netSalesPaisa: 0,
      orderCount: 0,
    };
    cur.returnsPaisa += toInt(r.returnsPaisa);
    cur.netSalesPaisa = cur.grossSalesPaisa - cur.returnsPaisa;
    bucketMap.set(r.bucket, cur);
  }

  return {
    range: { label: bounds.label, granularity: filters.granularity },
    series: Array.from(bucketMap.values()).sort((a, b) => a.bucket.localeCompare(b.bucket)),
    paymentBreakdown: payRows
      .map((p) => ({
        method: p.method,
        collectedPaisa: Math.max(0, toInt(p.incomingPaisa) - toInt(p.reversedPaisa)),
        transactionCount: toInt(p.txCount),
      }))
      .sort((a, b) => b.collectedPaisa - a.collectedPaisa),
  };
}

export async function getSellerProductPerformance(
  sellerId: number,
  filters: { preset: string; start?: string; end?: string }
) {
  const db = getRuntimeDb();
  const { orderItems, orders } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);

  // Strictly units & selling revenue; NEVER select unitPurchaseCostPaisa or totalCostSnapshotPaisa
  const rows = await db
    .select({
      productId: orderItems.productId,
      productName: sql<string>`max(${orderItems.productNameSnapshot})`,
      sku: sql<string>`max(${orderItems.skuSnapshot})`,
      unit: sql<string>`max(${orderItems.unitSnapshot})`,
      unitsSold: sqlCastInt(sql`coalesce(sum(${orderItems.quantity}), 0)`),
      returnedUnits: sqlCastInt(sql`coalesce(sum(${orderItems.returnedQty}), 0)`),
      grossRevenuePaisa: sqlCastInt(sql`coalesce(sum(${orderItems.netLineTotalPaisa}), 0)`),
    })
    .from(orderItems)
    .innerJoin(orders, eq(orderItems.orderId, orders.id))
    .where(
      and(
        eq(orders.sellerId, sellerId),
        eq(orders.orderStatus, 'completed'),
        gte(orders.soldAt, bounds.start),
        lte(orders.soldAt, bounds.end)
      )
    )
    .groupBy(orderItems.productId)
    .orderBy(desc(sql`coalesce(sum(${orderItems.netLineTotalPaisa}), 0)`))
    .limit(10);

  return {
    range: { label: bounds.label },
    products: rows.map((r) => ({
      productId: r.productId,
      productName: r.productName,
      sku: r.sku,
      unit: r.unit,
      unitsSold: toInt(r.unitsSold),
      returnedUnits: toInt(r.returnedUnits),
      netUnitsSold: Math.max(0, toInt(r.unitsSold) - toInt(r.returnedUnits)),
      grossRevenuePaisa: toInt(r.grossRevenuePaisa),
    })),
  };
}

export async function getSellerRecentActivity(sellerId: number) {
  const db = getRuntimeDb();
  const { customers, invoices, orders, payments, returns } = getRuntimeTables();
  const [recentOrders, recentReturns, recentInvoices, recentPayments] = await Promise.all([
    db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        invoiceNumber: orders.invoiceNumber,
        customerName: sql<string>`coalesce(${orders.customerNameSnapshot}, ${customers.name})`,
        grandTotalPaisa: orders.grandTotalPaisa,
        paidAmountPaisa: orders.paidAmountPaisa,
        returnedAmountPaisa: orders.returnedAmountPaisa,
        paymentStatus: orders.paymentStatus,
        returnStatus: orders.returnStatus,
        createdAt: orders.soldAt,
      })
      .from(orders)
      .innerJoin(customers, eq(orders.customerId, customers.id))
      .where(and(eq(orders.sellerId, sellerId), eq(orders.orderStatus, 'completed')))
      .orderBy(desc(orders.soldAt))
      .limit(10),
    db
      .select({
        id: returns.id,
        returnNumber: returns.returnNumber,
        invoiceNumber: returns.invoiceNumber,
        reason: returns.reason,
        totalRefundPaisa: returns.totalRefundPaisa,
        refundedAmountPaisa: returns.refundedAmountPaisa,
        refundStatus: returns.refundStatus,
        refundMethod: returns.refundMethod,
        createdAt: returns.createdAt,
      })
      .from(returns)
      .where(eq(returns.sellerId, sellerId))
      .orderBy(desc(returns.createdAt))
      .limit(10),
    db
      .select({
        id: invoices.id,
        invoiceNumber: invoices.invoiceNumber,
        orderId: invoices.orderId,
        customerName: invoices.customerNameSnapshot,
        grandTotalPaisa: invoices.grandTotalPaisa,
        invoiceStatus: invoices.invoiceStatus,
        issuedAt: invoices.issuedAt,
      })
      .from(invoices)
      .where(eq(invoices.sellerId, sellerId))
      .orderBy(desc(invoices.issuedAt))
      .limit(8),
    db
      .select({
        id: payments.id,
        paymentNumber: payments.paymentNumber,
        orderId: payments.orderId,
        paymentMethod: payments.paymentMethod,
        transactionType: payments.transactionType,
        amountPaisa: payments.amountPaisa,
        receivedAt: payments.receivedAt,
      })
      .from(payments)
      .where(eq(payments.userId, sellerId))
      .orderBy(desc(payments.receivedAt))
      .limit(8),
  ]);

  return {
    recentOrders,
    recentReturns,
    recentInvoices,
    recentPayments,
  };
}
