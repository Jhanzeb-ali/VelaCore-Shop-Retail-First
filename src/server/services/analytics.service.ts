import { and, asc, desc, eq, gte, inArray, lte, ne, or, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import {
  ciLike,
  sqlCastInt,
  sqlCountAllInt,
  sqlCountFilterInt,
  sqlGreatestZero,
  sqlInIntList,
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
import {
  addQty,
  calcAmountPaisaForQty,
  formatQty,
  normalizeQty,
  subQty,
} from '../../shared/catalog.ts';

export type AnalyticsViewMode = 'transaction_date' | 'original_order';
export type AnalyticsGranularity = 'daily' | 'weekly' | 'monthly';

export interface AnalyticsShopScope {
  shopId?: number | null;
  shopIds?: number[] | null;
}

export interface OwnerAnalyticsFilters extends AnalyticsShopScope {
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

function normalizeScope(scope?: AnalyticsShopScope): {
  shopId: number | null;
  shopIds: number[] | null;
} {
  const shopId = scope?.shopId && Number.isInteger(scope.shopId) && scope.shopId > 0 ? scope.shopId : null;
  const shopIds =
    !shopId && scope?.shopIds && scope.shopIds.length > 0
      ? scope.shopIds.filter((id) => Number.isInteger(id) && id > 0)
      : null;
  return {
    shopId,
    shopIds: shopIds && shopIds.length > 0 ? shopIds : null,
  };
}

function buildShopColumnCond(column: AnyColumn, scope?: AnalyticsShopScope): SQL | undefined {
  const { shopId, shopIds } = normalizeScope(scope);
  if (shopId) return eq(column, shopId);
  if (shopIds) return inArray(column, shopIds);
  return undefined;
}

function buildRawShopClause(columnName: string, scope?: AnalyticsShopScope): SQL | null {
  const { shopId, shopIds } = normalizeScope(scope);
  if (shopId) return sql`${sql.raw(columnName)} = ${shopId}`;
  if (shopIds) return sqlInIntList(sql.raw(columnName), shopIds);
  return null;
}

function toInt(val: unknown): number {
  if (val === null || val === undefined) return 0;
  const n = Number(val);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function toDecQty(val: unknown): number {
  if (val === null || val === undefined) return 0;
  const n = Number(val);
  return Number.isFinite(n) ? normalizeQty(n) : 0;
}

function buildFilterSqlFragments(
  bounds: DateRangeBounds,
  filters: {
    shopId?: number | null;
    shopIds?: number[] | null;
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

  const shopCond = buildShopColumnCond(orders.shopId, filters);
  if (shopCond) orderWhere.push(shopCond);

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
    shopId?: number | null;
    shopIds?: number[] | null;
    viewMode: AnalyticsViewMode;
    sellerId?: number;
    categoryId?: number;
    paymentMethod?: string;
    transactionStatus?: 'all' | 'paid' | 'partial' | 'unpaid';
  }
) {
  const { orders, returns } = getRuntimeTables();
  const conds: SQL[] = [eq(orders.orderStatus, 'completed')];

  const shopCond = buildShopColumnCond(orders.shopId, filters);
  if (shopCond) conds.push(shopCond);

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

interface PeriodHeadlineMetrics {
  orderCount: number;
  unitsSold: number;
  grossSalesPaisa: number;
  returnsPaisa: number;
  returnCount: number;
  returnedUnits: number;
  netSalesPaisa: number;
  paymentsReceivedPaisa: number;
  averageOrderValuePaisa: number;
  discountsPaisa: number;
  totalRefundsPaidPaisa: number;
  refundTransactionsCount: number;
  grossCogsPaisa: number;
  restockedCogsReversalPaisa: number;
  damagedExpiredCostLossPaisa: number;
  retainedCogsPaisa: number;
  estimatedGrossProfitPaisa: number;
}

function finalizePeriodHeadlineMetrics(raw: {
  orderCount: number;
  grossSalesPaisa: number;
  discountsPaisa: number;
  grossCogsPaisa: number;
  unitsSold: number;
  returnCount: number;
  returnsPaisa: number;
  returnedUnits: number;
  restockedCogsReversalPaisa: number;
  damagedExpiredCostLossPaisa: number;
  incomingPaisa: number;
  reversedPaisa: number;
  refundCount: number;
  totalRefundsPaidPaisa: number;
}): PeriodHeadlineMetrics {
  const netSalesPaisa = raw.grossSalesPaisa - raw.returnsPaisa;
  const paymentsReceivedPaisa = Math.max(0, raw.incomingPaisa - raw.reversedPaisa);
  const totalRefundsPaidPaisa = raw.refundCount > 0 ? raw.totalRefundsPaidPaisa : 0;
  const averageOrderValuePaisa = raw.orderCount > 0 ? Math.round(netSalesPaisa / raw.orderCount) : 0;
  const retainedCogsPaisa = Math.max(0, raw.grossCogsPaisa - raw.restockedCogsReversalPaisa);
  const estimatedGrossProfitPaisa = netSalesPaisa - retainedCogsPaisa;

  return {
    orderCount: raw.orderCount,
    unitsSold: raw.unitsSold,
    grossSalesPaisa: raw.grossSalesPaisa,
    returnsPaisa: raw.returnsPaisa,
    returnCount: raw.returnCount,
    returnedUnits: raw.returnedUnits,
    netSalesPaisa,
    paymentsReceivedPaisa,
    averageOrderValuePaisa,
    discountsPaisa: raw.discountsPaisa,
    totalRefundsPaidPaisa,
    refundTransactionsCount: raw.refundCount,
    grossCogsPaisa: raw.grossCogsPaisa,
    restockedCogsReversalPaisa: raw.restockedCogsReversalPaisa,
    damagedExpiredCostLossPaisa: raw.damagedExpiredCostLossPaisa,
    retainedCogsPaisa,
    estimatedGrossProfitPaisa,
  };
}

async function computeCurrentAndPreviousHeadlineMetrics(
  bounds: DateRangeBounds,
  prevBounds: DateRangeBounds,
  filters: {
    shopId?: number | null;
    shopIds?: number[] | null;
    viewMode: AnalyticsViewMode;
    sellerId?: number;
    categoryId?: number;
    paymentMethod?: string;
    transactionStatus: 'all' | 'paid' | 'partial' | 'unpaid';
  }
): Promise<{
  currentPeriod: PeriodHeadlineMetrics;
  previousPeriod: PeriodHeadlineMetrics;
  currentByShop: Map<number, PeriodHeadlineMetrics>;
}> {
  const db = getRuntimeDb();
  const { orderItems, orders, payments, products, refunds, returnItems, returns } = getRuntimeTables();

  const spanBounds: DateRangeBounds = {
    start: prevBounds.start,
    end: bounds.end,
    startYmd: prevBounds.startYmd,
    endYmd: bounds.endYmd,
    label: `${prevBounds.startYmd} to ${bounds.endYmd}`,
  };

  const orderWhere = buildFilterSqlFragments(spanBounds, filters);
  const returnWhere = buildReturnConditions(spanBounds, filters);

  const curOrderCond = gte(orders.soldAt, bounds.start);
  const prevOrderCond = lte(orders.soldAt, prevBounds.end);

  // Order & item aggregates across [prevBounds.start .. bounds.end], grouped by shopId
  const orderSummaryPromise = filters.categoryId
    ? db
        .select({
          shopId: orders.shopId,
          curOrderCount: sql<number>`CAST(count(distinct case when ${curOrderCond} then ${orders.id} else null end) AS INTEGER)`,
          prevOrderCount: sql<number>`CAST(count(distinct case when ${prevOrderCond} then ${orders.id} else null end) AS INTEGER)`,
          curGrossSalesPaisa: sqlCastInt(
            sql`coalesce(sum(case when ${curOrderCond} then ${orderItems.netLineTotalPaisa} else 0 end), 0)`
          ),
          prevGrossSalesPaisa: sqlCastInt(
            sql`coalesce(sum(case when ${prevOrderCond} then ${orderItems.netLineTotalPaisa} else 0 end), 0)`
          ),
          curDiscountsPaisa: sqlCastInt(
            sql`coalesce(sum(case when ${curOrderCond} then ${orderItems.allocatedDiscountPaisa} else 0 end), 0)`
          ),
          prevDiscountsPaisa: sqlCastInt(
            sql`coalesce(sum(case when ${prevOrderCond} then ${orderItems.allocatedDiscountPaisa} else 0 end), 0)`
          ),
          curGrossCogsPaisa: sqlCastInt(
            sql`coalesce(sum(case when ${curOrderCond} then ${orderItems.totalCostSnapshotPaisa} else 0 end), 0)`
          ),
          prevGrossCogsPaisa: sqlCastInt(
            sql`coalesce(sum(case when ${prevOrderCond} then ${orderItems.totalCostSnapshotPaisa} else 0 end), 0)`
          ),
          curUnitsSold: sql<number>`ROUND(coalesce(sum(case when ${curOrderCond} then ${orderItems.quantity} else 0 end), 0), 3)`,
          prevUnitsSold: sql<number>`ROUND(coalesce(sum(case when ${prevOrderCond} then ${orderItems.quantity} else 0 end), 0), 3)`,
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
        .groupBy(orders.shopId)
    : Promise.all([
        db
          .select({
            shopId: orders.shopId,
            curOrderCount: sqlCountFilterInt(curOrderCond),
            prevOrderCount: sqlCountFilterInt(prevOrderCond),
            curGrossSalesPaisa: sqlCastInt(
              sql`coalesce(sum(case when ${curOrderCond} then ${orders.grandTotalPaisa} else 0 end), 0)`
            ),
            prevGrossSalesPaisa: sqlCastInt(
              sql`coalesce(sum(case when ${prevOrderCond} then ${orders.grandTotalPaisa} else 0 end), 0)`
            ),
            curDiscountsPaisa: sqlCastInt(
              sql`coalesce(sum(case when ${curOrderCond} then ${orders.discountPaisa} else 0 end), 0)`
            ),
            prevDiscountsPaisa: sqlCastInt(
              sql`coalesce(sum(case when ${prevOrderCond} then ${orders.discountPaisa} else 0 end), 0)`
            ),
          })
          .from(orders)
          .where(and(...orderWhere))
          .groupBy(orders.shopId),
        db
          .select({
            shopId: orders.shopId,
            curGrossCogsPaisa: sqlCastInt(
              sql`coalesce(sum(case when ${curOrderCond} then ${orderItems.totalCostSnapshotPaisa} else 0 end), 0)`
            ),
            prevGrossCogsPaisa: sqlCastInt(
              sql`coalesce(sum(case when ${prevOrderCond} then ${orderItems.totalCostSnapshotPaisa} else 0 end), 0)`
            ),
            curUnitsSold: sql<number>`ROUND(coalesce(sum(case when ${curOrderCond} then ${orderItems.quantity} else 0 end), 0), 3)`,
            prevUnitsSold: sql<number>`ROUND(coalesce(sum(case when ${prevOrderCond} then ${orderItems.quantity} else 0 end), 0), 3)`,
          })
          .from(orderItems)
          .innerJoin(orders, eq(orderItems.orderId, orders.id))
          .where(and(...orderWhere))
          .groupBy(orders.shopId),
      ]).then(([oRows, iRows]) => {
        const iByShop = new Map(iRows.map((r) => [r.shopId, r]));
        return oRows.map((o) => {
          const i = iByShop.get(o.shopId);
          return {
            shopId: o.shopId,
            curOrderCount: o.curOrderCount ?? 0,
            prevOrderCount: o.prevOrderCount ?? 0,
            curGrossSalesPaisa: o.curGrossSalesPaisa ?? 0,
            prevGrossSalesPaisa: o.prevGrossSalesPaisa ?? 0,
            curDiscountsPaisa: o.curDiscountsPaisa ?? 0,
            prevDiscountsPaisa: o.prevDiscountsPaisa ?? 0,
            curGrossCogsPaisa: i?.curGrossCogsPaisa ?? 0,
            prevGrossCogsPaisa: i?.prevGrossCogsPaisa ?? 0,
            curUnitsSold: i?.curUnitsSold ?? 0,
            prevUnitsSold: i?.prevUnitsSold ?? 0,
          };
        });
      });

  const retDateCol = filters.viewMode === 'original_order' ? orders.soldAt : returns.createdAt;
  const curRetCond = gte(retDateCol, bounds.start);
  const prevRetCond = lte(retDateCol, prevBounds.end);

  // Return & COGS reversal aggregates across [prevBounds.start .. bounds.end], grouped by shopId
  const returnSummaryPromise = filters.categoryId
    ? db
        .select({
          shopId: orders.shopId,
          curReturnCount: sql<number>`CAST(count(distinct case when ${curRetCond} then ${returns.id} else null end) AS INTEGER)`,
          prevReturnCount: sql<number>`CAST(count(distinct case when ${prevRetCond} then ${returns.id} else null end) AS INTEGER)`,
          curReturnsPaisa: sqlCastInt(
            sql`coalesce(sum(case when ${curRetCond} then ${returnItems.refundAmountPaisa} else 0 end), 0)`
          ),
          prevReturnsPaisa: sqlCastInt(
            sql`coalesce(sum(case when ${prevRetCond} then ${returnItems.refundAmountPaisa} else 0 end), 0)`
          ),
          curReturnedUnits: sql<number>`ROUND(coalesce(sum(case when ${curRetCond} then ${returnItems.quantity} else 0 end), 0), 3)`,
          prevReturnedUnits: sql<number>`ROUND(coalesce(sum(case when ${prevRetCond} then ${returnItems.quantity} else 0 end), 0), 3)`,
          curRestockedCogsReversalPaisa: sqlCastInt(
            sql`ROUND(coalesce(sum(case when ${curRetCond} and ${returnItems.disposition} = 'restock' then coalesce(${returnItems.quantity}, 0) * coalesce(${returnItems.unitPurchaseCostPaisa}, 0) else 0 end), 0))`
          ),
          prevRestockedCogsReversalPaisa: sqlCastInt(
            sql`ROUND(coalesce(sum(case when ${prevRetCond} and ${returnItems.disposition} = 'restock' then coalesce(${returnItems.quantity}, 0) * coalesce(${returnItems.unitPurchaseCostPaisa}, 0) else 0 end), 0))`
          ),
          curDamagedExpiredCostLossPaisa: sqlCastInt(
            sql`ROUND(coalesce(sum(case when ${curRetCond} and ${returnItems.disposition} in ('damaged', 'expired') then coalesce(${returnItems.quantity}, 0) * coalesce(${returnItems.unitPurchaseCostPaisa}, 0) else 0 end), 0))`
          ),
          prevDamagedExpiredCostLossPaisa: sqlCastInt(
            sql`ROUND(coalesce(sum(case when ${prevRetCond} and ${returnItems.disposition} in ('damaged', 'expired') then coalesce(${returnItems.quantity}, 0) * coalesce(${returnItems.unitPurchaseCostPaisa}, 0) else 0 end), 0))`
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
        .groupBy(orders.shopId)
    : Promise.all([
        db
          .select({
            shopId: orders.shopId,
            curReturnCount: sqlCountFilterInt(curRetCond),
            prevReturnCount: sqlCountFilterInt(prevRetCond),
            curReturnsPaisa: sqlCastInt(
              sql`coalesce(sum(case when ${curRetCond} then ${returns.totalRefundPaisa} else 0 end), 0)`
            ),
            prevReturnsPaisa: sqlCastInt(
              sql`coalesce(sum(case when ${prevRetCond} then ${returns.totalRefundPaisa} else 0 end), 0)`
            ),
          })
          .from(returns)
          .innerJoin(orders, eq(returns.orderId, orders.id))
          .where(and(...returnWhere))
          .groupBy(orders.shopId),
        db
          .select({
            shopId: orders.shopId,
            curReturnedUnits: sql<number>`ROUND(coalesce(sum(case when ${curRetCond} then ${returnItems.quantity} else 0 end), 0), 3)`,
            prevReturnedUnits: sql<number>`ROUND(coalesce(sum(case when ${prevRetCond} then ${returnItems.quantity} else 0 end), 0), 3)`,
            curRestockedCogsReversalPaisa: sqlCastInt(
              sql`ROUND(coalesce(sum(case when ${curRetCond} and ${returnItems.disposition} = 'restock' then coalesce(${returnItems.quantity}, 0) * coalesce(${returnItems.unitPurchaseCostPaisa}, 0) else 0 end), 0))`
            ),
            prevRestockedCogsReversalPaisa: sqlCastInt(
              sql`ROUND(coalesce(sum(case when ${prevRetCond} and ${returnItems.disposition} = 'restock' then coalesce(${returnItems.quantity}, 0) * coalesce(${returnItems.unitPurchaseCostPaisa}, 0) else 0 end), 0))`
            ),
            curDamagedExpiredCostLossPaisa: sqlCastInt(
              sql`ROUND(coalesce(sum(case when ${curRetCond} and ${returnItems.disposition} in ('damaged', 'expired') then coalesce(${returnItems.quantity}, 0) * coalesce(${returnItems.unitPurchaseCostPaisa}, 0) else 0 end), 0))`
            ),
            prevDamagedExpiredCostLossPaisa: sqlCastInt(
              sql`ROUND(coalesce(sum(case when ${prevRetCond} and ${returnItems.disposition} in ('damaged', 'expired') then coalesce(${returnItems.quantity}, 0) * coalesce(${returnItems.unitPurchaseCostPaisa}, 0) else 0 end), 0))`
            ),
          })
          .from(returnItems)
          .innerJoin(returns, eq(returnItems.returnId, returns.id))
          .innerJoin(orders, eq(returns.orderId, orders.id))
          .where(and(...returnWhere))
          .groupBy(orders.shopId),
      ]).then(([rRows, riRows]) => {
        const riByShop = new Map(riRows.map((ri) => [ri.shopId, ri]));
        return rRows.map((r) => {
          const ri = riByShop.get(r.shopId);
          return {
            shopId: r.shopId,
            curReturnCount: r.curReturnCount ?? 0,
            prevReturnCount: r.prevReturnCount ?? 0,
            curReturnsPaisa: r.curReturnsPaisa ?? 0,
            prevReturnsPaisa: r.prevReturnsPaisa ?? 0,
            curReturnedUnits: ri?.curReturnedUnits ?? 0,
            prevReturnedUnits: ri?.prevReturnedUnits ?? 0,
            curRestockedCogsReversalPaisa: ri?.curRestockedCogsReversalPaisa ?? 0,
            prevRestockedCogsReversalPaisa: ri?.prevRestockedCogsReversalPaisa ?? 0,
            curDamagedExpiredCostLossPaisa: ri?.curDamagedExpiredCostLossPaisa ?? 0,
            prevDamagedExpiredCostLossPaisa: ri?.prevDamagedExpiredCostLossPaisa ?? 0,
          };
        });
      });

  // Actual customer payments received during [prevBounds.start .. bounds.end], grouped by shopId
  const paymentWhere: SQL[] = [
    gte(payments.receivedAt, prevBounds.start),
    lte(payments.receivedAt, bounds.end),
    inArray(payments.transactionType, ['sale_payment', 'partial_payment', 'payment_reversal', 'adjustment']),
  ];
  const payShopCond = buildShopColumnCond(payments.shopId, filters);
  if (payShopCond) paymentWhere.push(payShopCond);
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

  const curPayCond = gte(payments.receivedAt, bounds.start);
  const prevPayCond = lte(payments.receivedAt, prevBounds.end);
  const incomingPayCond = sql`(${payments.transactionType} in ('sale_payment', 'partial_payment') or (${payments.referenceType} = 'order' and ${payments.entryType} = 'adjustment'))`;

  const paymentSummaryPromise = db
    .select({
      shopId: payments.shopId,
      curIncomingPaisa: sqlCastInt(
        sql`coalesce(sum(case when ${curPayCond} and ${incomingPayCond} then ${payments.amountPaisa} else 0 end), 0)`
      ),
      prevIncomingPaisa: sqlCastInt(
        sql`coalesce(sum(case when ${prevPayCond} and ${incomingPayCond} then ${payments.amountPaisa} else 0 end), 0)`
      ),
      curReversedPaisa: sqlCastInt(
        sql`coalesce(sum(case when ${curPayCond} and ${payments.transactionType} = 'payment_reversal' then ${payments.amountPaisa} else 0 end), 0)`
      ),
      prevReversedPaisa: sqlCastInt(
        sql`coalesce(sum(case when ${prevPayCond} and ${payments.transactionType} = 'payment_reversal' then ${payments.amountPaisa} else 0 end), 0)`
      ),
    })
    .from(payments)
    .leftJoin(orders, eq(payments.orderId, orders.id))
    .where(and(...paymentWhere))
    .groupBy(payments.shopId);

  // Actual refunds paid out / credited during [prevBounds.start .. bounds.end], grouped by shopId
  const refundWhere: SQL[] = [
    gte(refunds.refundedAt, prevBounds.start),
    lte(refunds.refundedAt, bounds.end),
  ];
  const refShopCond = buildShopColumnCond(orders.shopId, filters);
  if (refShopCond) refundWhere.push(refShopCond);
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

  const curRefCond = gte(refunds.refundedAt, bounds.start);
  const prevRefCond = lte(refunds.refundedAt, prevBounds.end);

  const refundSummaryPromise = db
    .select({
      shopId: orders.shopId,
      curRefundCount: sqlCountFilterInt(curRefCond),
      prevRefundCount: sqlCountFilterInt(prevRefCond),
      curTotalRefundsPaidPaisa: sqlCastInt(
        sql`coalesce(sum(case when ${curRefCond} then ${refunds.amountPaisa} else 0 end), 0)`
      ),
      prevTotalRefundsPaidPaisa: sqlCastInt(
        sql`coalesce(sum(case when ${prevRefCond} then ${refunds.amountPaisa} else 0 end), 0)`
      ),
    })
    .from(refunds)
    .innerJoin(orders, eq(refunds.orderId, orders.id))
    .where(and(...refundWhere))
    .groupBy(orders.shopId);

  const [orderSummaryRows, returnSummaryRows, paymentSummaryRows, refundSummaryRows] = await Promise.all([
    orderSummaryPromise,
    returnSummaryPromise,
    paymentSummaryPromise,
    refundSummaryPromise,
  ]);

  const sumNum = <T>(rows: T[], getter: (r: T) => unknown) =>
    rows.reduce((acc, row) => acc + toInt(getter(row)), 0);
  const sumQty = <T>(rows: T[], getter: (r: T) => unknown) =>
    rows.reduce((acc, row) => addQty(acc, toDecQty(getter(row))), 0);

  const oByShop = new Map(orderSummaryRows.map((r) => [toInt(r.shopId), r]));
  const rByShop = new Map(returnSummaryRows.map((r) => [toInt(r.shopId), r]));
  const pByShop = new Map(paymentSummaryRows.map((r) => [toInt(r.shopId), r]));
  const rfByShop = new Map(refundSummaryRows.map((r) => [toInt(r.shopId), r]));

  const allShopIds = new Set<number>([
    ...oByShop.keys(),
    ...rByShop.keys(),
    ...pByShop.keys(),
    ...rfByShop.keys(),
  ]);

  const currentByShop = new Map<number, PeriodHeadlineMetrics>();
  for (const sid of allShopIds) {
    if (sid <= 0) continue;
    const o = oByShop.get(sid);
    const r = rByShop.get(sid);
    const p = pByShop.get(sid);
    const rf = rfByShop.get(sid);
    currentByShop.set(
      sid,
      finalizePeriodHeadlineMetrics({
        orderCount: toInt(o?.curOrderCount),
        grossSalesPaisa: toInt(o?.curGrossSalesPaisa),
        discountsPaisa: toInt(o?.curDiscountsPaisa),
        grossCogsPaisa: toInt(o?.curGrossCogsPaisa),
        unitsSold: toDecQty(o?.curUnitsSold),
        returnCount: toInt(r?.curReturnCount),
        returnsPaisa: toInt(r?.curReturnsPaisa),
        returnedUnits: toDecQty(r?.curReturnedUnits),
        restockedCogsReversalPaisa: toInt(r?.curRestockedCogsReversalPaisa),
        damagedExpiredCostLossPaisa: toInt(r?.curDamagedExpiredCostLossPaisa),
        incomingPaisa: toInt(p?.curIncomingPaisa),
        reversedPaisa: toInt(p?.curReversedPaisa),
        refundCount: toInt(rf?.curRefundCount),
        totalRefundsPaidPaisa: toInt(rf?.curTotalRefundsPaidPaisa),
      })
    );
  }

  return {
    currentByShop,
    currentPeriod: finalizePeriodHeadlineMetrics({
      orderCount: sumNum(orderSummaryRows, (o) => o.curOrderCount),
      grossSalesPaisa: sumNum(orderSummaryRows, (o) => o.curGrossSalesPaisa),
      discountsPaisa: sumNum(orderSummaryRows, (o) => o.curDiscountsPaisa),
      grossCogsPaisa: sumNum(orderSummaryRows, (o) => o.curGrossCogsPaisa),
      unitsSold: sumQty(orderSummaryRows, (o) => o.curUnitsSold),
      returnCount: sumNum(returnSummaryRows, (r) => r.curReturnCount),
      returnsPaisa: sumNum(returnSummaryRows, (r) => r.curReturnsPaisa),
      returnedUnits: sumQty(returnSummaryRows, (r) => r.curReturnedUnits),
      restockedCogsReversalPaisa: sumNum(returnSummaryRows, (r) => r.curRestockedCogsReversalPaisa),
      damagedExpiredCostLossPaisa: sumNum(returnSummaryRows, (r) => r.curDamagedExpiredCostLossPaisa),
      incomingPaisa: sumNum(paymentSummaryRows, (p) => p.curIncomingPaisa),
      reversedPaisa: sumNum(paymentSummaryRows, (p) => p.curReversedPaisa),
      refundCount: sumNum(refundSummaryRows, (rf) => rf.curRefundCount),
      totalRefundsPaidPaisa: sumNum(refundSummaryRows, (rf) => rf.curTotalRefundsPaidPaisa),
    }),
    previousPeriod: finalizePeriodHeadlineMetrics({
      orderCount: sumNum(orderSummaryRows, (o) => o.prevOrderCount),
      grossSalesPaisa: sumNum(orderSummaryRows, (o) => o.prevGrossSalesPaisa),
      discountsPaisa: sumNum(orderSummaryRows, (o) => o.prevDiscountsPaisa),
      grossCogsPaisa: sumNum(orderSummaryRows, (o) => o.prevGrossCogsPaisa),
      unitsSold: sumQty(orderSummaryRows, (o) => o.prevUnitsSold),
      returnCount: sumNum(returnSummaryRows, (r) => r.prevReturnCount),
      returnsPaisa: sumNum(returnSummaryRows, (r) => r.prevReturnsPaisa),
      returnedUnits: sumQty(returnSummaryRows, (r) => r.prevReturnedUnits),
      restockedCogsReversalPaisa: sumNum(returnSummaryRows, (r) => r.prevRestockedCogsReversalPaisa),
      damagedExpiredCostLossPaisa: sumNum(returnSummaryRows, (r) => r.prevDamagedExpiredCostLossPaisa),
      incomingPaisa: sumNum(paymentSummaryRows, (p) => p.prevIncomingPaisa),
      reversedPaisa: sumNum(paymentSummaryRows, (p) => p.prevReversedPaisa),
      refundCount: sumNum(refundSummaryRows, (rf) => rf.prevRefundCount),
      totalRefundsPaidPaisa: sumNum(refundSummaryRows, (rf) => rf.prevTotalRefundsPaidPaisa),
    }),
  };
}

async function computePeriodHeadlineMetrics(
  bounds: DateRangeBounds,
  filters: {
    shopId?: number | null;
    shopIds?: number[] | null;
    viewMode: AnalyticsViewMode;
    sellerId?: number;
    categoryId?: number;
    paymentMethod?: string;
    transactionStatus: 'all' | 'paid' | 'partial' | 'unpaid';
  }
): Promise<PeriodHeadlineMetrics> {
  const { currentPeriod } = await computeCurrentAndPreviousHeadlineMetrics(bounds, bounds, filters);
  return currentPeriod;
}

export async function getOwnerSummaryAnalytics(filters: OwnerAnalyticsFilters) {
  await ensureLegacyStockBatches();
  const db = getRuntimeDb();
  const {
    categories,
    expenses,
    inventoryBalances,
    inventoryMovements,
    orderItems,
    orders,
    payments,
    products,
    returnItems,
    returns,
    shops,
    stockCounts,
    users,
  } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const prevBounds = getPreviousEquivalentBounds(bounds);
  const todayYmd = todayKarachiYmd();
  const plus30Ymd = shiftKarachiDays(todayYmd, 30);
  const sevenDaysAgo = new Date(Date.now() - 7 * 86_400_000);
  const scopeNorm = normalizeScope(filters);

  const netOrdSql = sqlGreatestZero(sql`o.grand_total_paisa - o.returned_amount_paisa`);
  const effPaidSql = sqlGreatestZero(sql`o.paid_amount_paisa - coalesce(rf.refunded_out_paisa, 0)`);
  const balDueSql = sqlGreatestZero(sql`${netOrdSql} - ${effPaidSql}`);

  const sellerCondSql = filters.sellerId ? sql`o.seller_id = ${filters.sellerId}` : null;
  const catCondSql = filters.categoryId ? sql`p.category_id = ${filters.categoryId}` : null;
  const rawOrderShopClause = buildRawShopClause('o.shop_id', scopeNorm);
  const rawBatchShopClause = buildRawShopClause('b.shop_id', scopeNorm);

  const productShopCond = buildShopColumnCond(products.shopId, scopeNorm);
  const stockCountShopCond = buildShopColumnCond(stockCounts.shopId, scopeNorm);
  const expenseShopCond = buildShopColumnCond(expenses.shopId, scopeNorm);
  const returnShopCond = buildShopColumnCond(returns.shopId, scopeNorm);
  const movShopCond = buildShopColumnCond(inventoryMovements.shopId, scopeNorm);
  const categoryShopCond = buildShopColumnCond(categories.shopId, scopeNorm);
  const userShopFilter = scopeNorm.shopId
    ? or(eq(users.assignedShopId, scopeNorm.shopId), eq(users.role, 'owner'))
    : undefined;
  const shopsWhereCond = scopeNorm.shopId
    ? eq(shops.id, scopeNorm.shopId)
    : scopeNorm.shopIds
    ? inArray(shops.id, scopeNorm.shopIds)
    : ne(shops.status, 'archived');

  const [
    { currentByShop, currentPeriod, previousPeriod },
    outstandingByShopRows,
    allActiveProductsRows,
    breakdownMap,
    batchHealthByShopRows,
    pendingCountsByShopRes,
    operatingExpenseByShopRes,
    pendingRefundByShopRows,
    flaggedReturnRows,
    unusualAdjByShopRows,
    sellerOpts,
    categoryOpts,
    shopRows,
  ] = await Promise.all([
    computeCurrentAndPreviousHeadlineMetrics(bounds, prevBounds, filters),
    // Live point-in-time outstanding customer balances grouped by shop
    executeRawRows(
      db,
      sql`
      SELECT
        o.shop_id AS shop_id,
        CAST(coalesce(sum(${balDueSql}), 0) AS INTEGER) AS all_outstanding_paisa,
        CAST(count(*) FILTER (WHERE ${balDueSql} > 0) AS INTEGER) AS all_unpaid_orders_count
        ${
          sellerCondSql
            ? sql`,
        CAST(coalesce(sum(CASE WHEN ${sellerCondSql} THEN ${balDueSql} ELSE 0 END), 0) AS INTEGER) AS filtered_outstanding_paisa,
        CAST(count(*) FILTER (WHERE ${sellerCondSql} AND ${balDueSql} > 0) AS INTEGER) AS filtered_unpaid_orders_count`
            : sql``
        }
      FROM orders o
      LEFT JOIN (
        SELECT order_id, CAST(coalesce(sum(amount_paisa), 0) AS INTEGER) AS refunded_out_paisa
        FROM payments
        WHERE transaction_type IN ('refund', 'store_credit')
        GROUP BY order_id
      ) rf ON rf.order_id = o.id
      WHERE o.order_status = 'completed'
        ${rawOrderShopClause ? sql`AND ${rawOrderShopClause}` : sql``}
      GROUP BY o.shop_id
    `
    ),
    // Single read of active catalog products shared between filtered KPIs and per-shop stock alerts
    db
      .select({
        id: products.id,
        shopId: products.shopId,
        name: products.name,
        categoryId: products.categoryId,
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
      .where(and(eq(products.status, 'active'), productShopCond)),
    getProductStockBreakdownMap(db, undefined, {
      skipEnsureLegacy: true,
      shopId: scopeNorm.shopId,
      shopIds: scopeNorm.shopIds,
    }),
    // Single scan of inventory_batches grouped by shop_id
    executeRawRows(
      db,
      sql`
      SELECT
        b.shop_id AS shop_id,
        CAST(COUNT(*) FILTER (WHERE b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd}) AS INTEGER) AS all_expired_batches,
        ROUND(COALESCE(SUM(CASE WHEN b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd} THEN b.remaining_quantity ELSE 0 END), 0), 3) AS all_expired_units,
        CAST(COUNT(*) FILTER (WHERE b.status = 'active' AND b.remaining_quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30Ymd}) AS INTEGER) AS all_exp30_batches,
        ROUND(COALESCE(SUM(CASE WHEN b.status = 'active' AND b.remaining_quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30Ymd} THEN b.remaining_quantity ELSE 0 END), 0), 3) AS all_exp30_units,
        ROUND(COALESCE(SUM(CASE WHEN b.status = 'quarantined' AND b.remaining_quantity > 0 THEN b.remaining_quantity ELSE 0 END), 0), 3) AS all_quarantined_units
        ${
          catCondSql
            ? sql`,
        CAST(COUNT(*) FILTER (WHERE ${catCondSql} AND b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd}) AS INTEGER) AS expired_batches,
        ROUND(COALESCE(SUM(CASE WHEN ${catCondSql} AND b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd} THEN b.remaining_quantity ELSE 0 END), 0), 3) AS expired_units,
        CAST(ROUND(COALESCE(SUM(CASE WHEN ${catCondSql} AND b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd} THEN COALESCE(b.remaining_quantity, 0) * COALESCE(b.unit_cost_snapshot_paisa, 0) ELSE 0 END), 0)) AS INTEGER) AS expired_cost_paisa,
        CAST(COUNT(*) FILTER (WHERE ${catCondSql} AND b.status = 'active' AND b.remaining_quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30Ymd}) AS INTEGER) AS exp30_batches,
        ROUND(COALESCE(SUM(CASE WHEN ${catCondSql} AND b.status = 'active' AND b.remaining_quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30Ymd} THEN b.remaining_quantity ELSE 0 END), 0), 3) AS exp30_units,
        CAST(ROUND(COALESCE(SUM(CASE WHEN ${catCondSql} AND b.status = 'active' AND b.remaining_quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30Ymd} THEN COALESCE(b.remaining_quantity, 0) * COALESCE(b.unit_cost_snapshot_paisa, 0) ELSE 0 END), 0)) AS INTEGER) AS exp30_cost_paisa,
        ROUND(COALESCE(SUM(CASE WHEN ${catCondSql} AND b.status = 'quarantined' AND b.remaining_quantity > 0 THEN b.remaining_quantity ELSE 0 END), 0), 3) AS quarantined_units,
        CAST(ROUND(COALESCE(SUM(CASE WHEN ${catCondSql} AND b.status = 'quarantined' AND b.remaining_quantity > 0 THEN COALESCE(b.remaining_quantity, 0) * COALESCE(b.unit_cost_snapshot_paisa, 0) ELSE 0 END), 0)) AS INTEGER) AS quarantined_cost_paisa`
            : sql`,
        CAST(ROUND(COALESCE(SUM(CASE WHEN b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd} THEN COALESCE(b.remaining_quantity, 0) * COALESCE(b.unit_cost_snapshot_paisa, 0) ELSE 0 END), 0)) AS INTEGER) AS expired_cost_paisa,
        CAST(ROUND(COALESCE(SUM(CASE WHEN b.status = 'active' AND b.remaining_quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30Ymd} THEN COALESCE(b.remaining_quantity, 0) * COALESCE(b.unit_cost_snapshot_paisa, 0) ELSE 0 END), 0)) AS INTEGER) AS exp30_cost_paisa,
        CAST(ROUND(COALESCE(SUM(CASE WHEN b.status = 'quarantined' AND b.remaining_quantity > 0 THEN COALESCE(b.remaining_quantity, 0) * COALESCE(b.unit_cost_snapshot_paisa, 0) ELSE 0 END), 0)) AS INTEGER) AS quarantined_cost_paisa`
        }
      FROM inventory_batches b
      INNER JOIN products p ON p.id = b.product_id
      WHERE p.status = 'active'
        ${rawBatchShopClause ? sql`AND ${rawBatchShopClause}` : sql``}
      GROUP BY b.shop_id
    `
    ),
    db
      .select({ shopId: stockCounts.shopId, count: sqlCountAllInt() })
      .from(stockCounts)
      .where(and(inArray(stockCounts.status, ['draft', 'in_progress']), stockCountShopCond))
      .groupBy(stockCounts.shopId),
    // Operating expenses grouped by shopId (shared across headline KPIs & shopComparison)
    db
      .select({
        shopId: expenses.shopId,
        operatingExpensesPaisa: sqlCastInt(sql`coalesce(sum(${expenses.amountPaisa}), 0)`),
        expenseCount: sqlCountAllInt(),
      })
      .from(expenses)
      .where(
        and(
          eq(expenses.status, 'posted'),
          gte(expenses.expenseDate, bounds.start),
          lte(expenses.expenseDate, bounds.end),
          expenseShopCond
        )
      )
      .groupBy(expenses.shopId),
    // Alert-only queries grouped by shopId
    db
      .select({
        shopId: returns.shopId,
        pendingCount: sqlCountAllInt(),
        pendingAmountPaisa: sqlCastInt(
          sql`coalesce(sum(${sqlGreatestZero(sql`${returns.totalRefundPaisa} - ${returns.refundedAmountPaisa}`)}), 0)`
        ),
      })
      .from(returns)
      .where(and(inArray(returns.refundStatus, ['pending', 'partial']), returnShopCond))
      .groupBy(returns.shopId),
    db
      .select({
        id: returns.id,
        shopId: returns.shopId,
        returnNumber: returns.returnNumber,
        totalRefundPaisa: returns.totalRefundPaisa,
        flagReason: returns.flagReason,
      })
      .from(returns)
      .where(and(or(eq(returns.flaggedForReview, true), gte(returns.totalRefundPaisa, 1_000_000)), returnShopCond))
      .orderBy(desc(returns.createdAt))
      .limit(12),
    db
      .select({
        shopId: inventoryMovements.shopId,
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
          ),
          movShopCond
        )
      )
      .groupBy(inventoryMovements.shopId),
    db
      .select({
        id: users.id,
        fullName: users.fullName,
        role: users.role,
        isActive: users.isActive,
        assignedShopId: users.assignedShopId,
      })
      .from(users)
      .where(userShopFilter)
      .orderBy(asc(users.fullName)),
    db
      .select({
        id: categories.id,
        name: categories.name,
        shopId: categories.shopId,
      })
      .from(categories)
      .where(categoryShopCond)
      .orderBy(asc(categories.name)),
    db
      .select({
        id: shops.id,
        code: shops.code,
        name: shops.name,
        city: shops.city,
        area: shops.area,
        status: shops.status,
      })
      .from(shops)
      .where(shopsWhereCond)
      .orderBy(asc(shops.id)),
  ]);

  const kpiProductsRows = filters.categoryId
    ? allActiveProductsRows.filter((p) => p.categoryId === filters.categoryId)
    : allActiveProductsRows;

  let totalSaleableUnits = 0;
  let totalOnHandUnits = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;
  let reorderNeededCount = 0;
  let inventoryCostBigInt = 0n;
  let inventoryRetailBigInt = 0n;

  const shopStockCountsMap = new Map<number, { lowStockCount: number; outOfStockCount: number }>();

  for (const p of kpiProductsRows) {
    const onHand = Math.max(0, toDecQty(p.balanceQty ?? p.currentQty));
    const bd = breakdownMap.get(p.id);
    const saleable = bd ? normalizeQty(bd.saleableQty) : onHand;
    const wac = Math.max(0, toInt(p.wacPaisa ?? p.purchasePricePaisa));

    totalOnHandUnits = addQty(totalOnHandUnits, onHand);
    totalSaleableUnits = addQty(totalSaleableUnits, saleable);
    inventoryCostBigInt += BigInt(calcAmountPaisaForQty(wac, onHand));
    inventoryRetailBigInt += BigInt(calcAmountPaisaForQty(Math.max(0, toInt(p.sellingPricePaisa)), saleable));

    const sc = shopStockCountsMap.get(p.shopId) || { lowStockCount: 0, outOfStockCount: 0 };
    if (saleable <= 0) {
      outOfStockCount += 1;
      reorderNeededCount += 1;
      sc.outOfStockCount += 1;
    } else if (saleable <= p.minStockLevel) {
      lowStockCount += 1;
      reorderNeededCount += 1;
      sc.lowStockCount += 1;
    } else if (p.targetStockLevel > 0 && saleable < p.targetStockLevel) {
      reorderNeededCount += 1;
    }
    shopStockCountsMap.set(p.shopId, sc);
  }

  let allOutstanding = 0;
  let allUnpaidCount = 0;
  let filteredOutstanding = 0;
  let filteredUnpaidCount = 0;
  const unpaidByShop = new Map<number, { count: number; total_paisa: number }>();
  for (const r of outstandingByShopRows as Array<Record<string, unknown>>) {
    const sid = toInt(r.shop_id);
    const allOut = toInt(r.all_outstanding_paisa);
    const allCnt = toInt(r.all_unpaid_orders_count);
    allOutstanding += allOut;
    allUnpaidCount += allCnt;
    filteredOutstanding += toInt(r.filtered_outstanding_paisa);
    filteredUnpaidCount += toInt(r.filtered_unpaid_orders_count);
    if (sid > 0) unpaidByShop.set(sid, { count: allCnt, total_paisa: allOut });
  }

  let allExpiredBatches = 0;
  let allExpiredUnits = 0;
  let allExp30Batches = 0;
  let allExp30Units = 0;
  let allQuarantinedUnits = 0;
  let filteredExpiredBatches = 0;
  let filteredExpiredUnits = 0;
  let filteredExp30Batches = 0;
  let filteredExp30Units = 0;
  let filteredQuarantinedUnits = 0;
  let expiredCostPaisa = 0;
  let exp30CostPaisa = 0;
  let quarantinedCostPaisa = 0;
  const batchByShop = new Map<number, Record<string, unknown>>();

  for (const r of batchHealthByShopRows as Array<Record<string, unknown>>) {
    const sid = toInt(r.shop_id);
    allExpiredBatches += toInt(r.all_expired_batches);
    allExpiredUnits = addQty(allExpiredUnits, toDecQty(r.all_expired_units));
    allExp30Batches += toInt(r.all_exp30_batches);
    allExp30Units = addQty(allExp30Units, toDecQty(r.all_exp30_units));
    allQuarantinedUnits = addQty(allQuarantinedUnits, toDecQty(r.all_quarantined_units));
    filteredExpiredBatches += toInt(r.expired_batches);
    filteredExpiredUnits = addQty(filteredExpiredUnits, toDecQty(r.expired_units));
    filteredExp30Batches += toInt(r.exp30_batches);
    filteredExp30Units = addQty(filteredExp30Units, toDecQty(r.exp30_units));
    filteredQuarantinedUnits = addQty(filteredQuarantinedUnits, toDecQty(r.quarantined_units));
    expiredCostPaisa += toInt(r.expired_cost_paisa);
    exp30CostPaisa += toInt(r.exp30_cost_paisa);
    quarantinedCostPaisa += toInt(r.quarantined_cost_paisa);
    if (sid > 0) batchByShop.set(sid, r);
  }

  const pendingCountsByShop = new Map<number, number>();
  let pendingStockCountsCount = 0;
  for (const row of pendingCountsByShopRes) {
    const c = toInt(row.count);
    pendingStockCountsCount += c;
    pendingCountsByShop.set(row.shopId, c);
  }

  const outstandingCustomerBalancesPaisa = filters.sellerId ? filteredOutstanding : allOutstanding;
  const unpaidOrdersCount = filters.sellerId ? filteredUnpaidCount : allUnpaidCount;
  const compExpMap = new Map<number, number>();
  let operatingExpensesPaisa = 0;
  let expenseCount = 0;
  for (const r of operatingExpenseByShopRes) {
    const expAmt = toInt(r.operatingExpensesPaisa);
    operatingExpensesPaisa += expAmt;
    expenseCount += toInt(r.expenseCount);
    if (r.shopId) {
      compExpMap.set(r.shopId, expAmt);
    }
  }

  const expiredBatchesCount = filters.categoryId ? filteredExpiredBatches : allExpiredBatches;
  const expiredUnitsCount = filters.categoryId ? filteredExpiredUnits : allExpiredUnits;
  const expiringSoonBatchesCount = filters.categoryId ? filteredExp30Batches : allExp30Batches;
  const expiringSoonUnitsCount = filters.categoryId ? filteredExp30Units : allExp30Units;
  const quarantinedUnitsCount = filters.categoryId ? filteredQuarantinedUnits : allQuarantinedUnits;

  const pendingRefundByShop = new Map<number, { pendingCount: number; pendingAmountPaisa: number }>();
  for (const row of pendingRefundByShopRows) {
    pendingRefundByShop.set(row.shopId, {
      pendingCount: toInt(row.pendingCount),
      pendingAmountPaisa: toInt(row.pendingAmountPaisa),
    });
  }

  const unusualAdjByShop = new Map<number, { count: number; totalCostPaisa: number }>();
  for (const row of unusualAdjByShopRows) {
    unusualAdjByShop.set(row.shopId, {
      count: toInt(row.count),
      totalCostPaisa: toInt(row.totalCostPaisa),
    });
  }

  const alerts: Array<{
    id: string;
    shopId?: number;
    shopName?: string;
    shopCode?: string;
    severity: 'critical' | 'warning' | 'info';
    category: string;
    title: string;
    detail: string;
    actionPath: string;
    actionLabel: string;
  }> = [];

  for (const shop of shopRows) {
    const shopAlerts = buildDashboardAlertsFromSharedData({
      shop,
      activeProdRows: allActiveProductsRows
        .filter((r) => r.shopId === shop.id)
        .map((r) => ({
          id: r.id,
          name: r.name,
          qty: r.balanceQty ?? r.currentQty,
          minStockLevel: r.minStockLevel,
        })),
      breakdownMap,
      batchAlertRow: (() => {
        const b = batchByShop.get(shop.id);
        return {
          expired_batches: b?.all_expired_batches ?? 0,
          expired_units: b?.all_expired_units ?? 0,
          exp30_batches: b?.all_exp30_batches ?? 0,
          exp30_units: b?.all_exp30_units ?? 0,
          quarantined_units: b?.all_quarantined_units ?? 0,
        };
      })(),
      pendingStockCountsCount: pendingCountsByShop.get(shop.id) ?? 0,
      pendingRefundRow: pendingRefundByShop.get(shop.id),
      flaggedReturnRows: flaggedReturnRows.filter((r) => r.shopId === shop.id),
      unusualAdjRow: unusualAdjByShop.get(shop.id),
      unpaidRow: unpaidByShop.get(shop.id),
    });
    alerts.push(...shopAlerts);
  }

  const severityRank: Record<'critical' | 'warning' | 'info', number> = {
    critical: 0,
    warning: 1,
    info: 2,
  };
  alerts.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);

  const shopComparison = shopRows.map((shop) => {
    const m = currentByShop.get(shop.id);
    const grossSalesPaisa = m?.grossSalesPaisa ?? 0;
    const orderCount = m?.orderCount ?? 0;
    const returnsPaisa = m?.returnsPaisa ?? 0;
    const netSalesPaisa = m?.netSalesPaisa ?? 0;
    const grossCogsPaisa = m?.grossCogsPaisa ?? 0;
    const retainedCogsPaisa = m?.retainedCogsPaisa ?? 0;
    const estimatedGrossProfitPaisa = m?.estimatedGrossProfitPaisa ?? 0;
    const paymentsReceivedPaisa = m?.paymentsReceivedPaisa ?? 0;
    const shopOperatingExpensesPaisa = compExpMap.get(shop.id) ?? 0;
    const estimatedOperatingNetPaisa = estimatedGrossProfitPaisa - shopOperatingExpensesPaisa;
    const averageOrderValuePaisa = m?.averageOrderValuePaisa ?? 0;
    const grossMarginPercent =
      netSalesPaisa > 0 ? Math.round((estimatedGrossProfitPaisa / netSalesPaisa) * 1000) / 10 : null;
    const sc = shopStockCountsMap.get(shop.id) || { lowStockCount: 0, outOfStockCount: 0 };

    return {
      shopId: shop.id,
      shopCode: shop.code,
      shopName: shop.name,
      city: shop.city,
      area: shop.area,
      status: shop.status,
      orderCount,
      grossSalesPaisa,
      returnsPaisa,
      netSalesPaisa,
      paymentsReceivedPaisa,
      operatingExpensesPaisa: shopOperatingExpensesPaisa,
      retainedCogsPaisa,
      estimatedGrossProfitPaisa,
      estimatedOperatingNetPaisa,
      averageOrderValuePaisa,
      grossMarginPercent,
      lowStockCount: sc.lowStockCount,
      outOfStockCount: sc.outOfStockCount,
    };
  });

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
      activeProductsCount: kpiProductsRows.length,
      totalSaleableUnits,
      totalOnHandUnits,
      inventoryCostValuePaisa: Number(inventoryCostBigInt),
      inventoryRetailValuePaisa: Number(inventoryRetailBigInt),
      expiredBatchesCount,
      expiredUnitsCount,
      expiredCostPaisa,
      expiringSoonBatchesCount,
      expiringSoonUnitsCount,
      exp30CostPaisa,
      expiringSoonCostPaisa: exp30CostPaisa,
      quarantinedUnitsCount,
      quarantinedCostPaisa,
      pendingStockCountsCount,
      estimatedGrossProfitPaisa: currentPeriod.estimatedGrossProfitPaisa,
      retainedCogsPaisa: currentPeriod.retainedCogsPaisa,
      discountsPaisa: currentPeriod.discountsPaisa,
      totalRefundsPaidPaisa: currentPeriod.totalRefundsPaidPaisa,
      refundTransactionsCount: currentPeriod.refundTransactionsCount,
      operatingExpensesPaisa,
      expenseCount,
    },
    shopComparison,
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
      shops: shopRows,
      paymentMethods: ['Cash', 'Bank Transfer', 'Digital Payment', 'Partial / Credit'],
    },
  };
}

function buildDashboardAlertsFromSharedData(input: {
  shop?: { id: number; code: string; name: string };
  activeProdRows: Array<{ id: number; name: string; qty: unknown; minStockLevel: number }>;
  breakdownMap: Awaited<ReturnType<typeof getProductStockBreakdownMap>>;
  batchAlertRow: Record<string, unknown>;
  pendingStockCountsCount: number;
  pendingRefundRow?: { pendingCount: unknown; pendingAmountPaisa: unknown };
  flaggedReturnRows: Array<{ id: number; returnNumber: string; totalRefundPaisa: number; flagReason: string | null }>;
  unusualAdjRow?: { count: unknown; totalCostPaisa: unknown };
  unpaidRow?: { count: unknown; total_paisa: unknown };
}) {
  const {
    shop,
    activeProdRows,
    breakdownMap,
    batchAlertRow: ba,
    pendingStockCountsCount: pendCounts,
    pendingRefundRow,
    flaggedReturnRows,
    unusualAdjRow,
    unpaidRow,
  } = input;

  const prefix = shop ? `[${shop.name}] ` : '';
  const idSuffix = shop ? `-${shop.id}` : '';
  const shopQueryParam = shop ? `shopId=${shop.id}` : '';
  const withShopQuery = (path: string) => {
    if (!shopQueryParam) return path;
    return path.includes('?') ? `${path}&${shopQueryParam}` : `${path}?${shopQueryParam}`;
  };

  const alerts: Array<{
    id: string;
    shopId?: number;
    shopName?: string;
    shopCode?: string;
    severity: 'critical' | 'warning' | 'info';
    category: string;
    title: string;
    detail: string;
    actionPath: string;
    actionLabel: string;
  }> = [];

  const saleableProducts = activeProdRows.map((r) => {
    const bd = breakdownMap.get(r.id);
    const saleableQty = bd ? normalizeQty(bd.saleableQty) : Math.max(0, toDecQty(r.qty));
    return { ...r, saleableQty };
  });

  const outProducts = saleableProducts.filter((r) => r.saleableQty <= 0);
  const lowProducts = saleableProducts
    .filter((r) => r.saleableQty > 0 && r.saleableQty <= r.minStockLevel)
    .sort((a, b) => a.saleableQty - b.saleableQty);

  const expiredBatches = toInt(ba.expired_batches);
  const expiredUnits = toDecQty(ba.expired_units);
  if (expiredBatches > 0) {
    alerts.push({
      id: `expired-batches${idSuffix}`,
      shopId: shop?.id,
      shopName: shop?.name,
      shopCode: shop?.code,
      severity: 'critical',
      category: 'Expiry Control',
      title: `${prefix}${expiredBatches} expired batch(es) still on hand (${formatQty(expiredUnits)} units)`,
      detail: 'Automatically blocked from POS checkout. Write off or review expired stock.',
      actionPath: withShopQuery('/owner/inventory/expiry?window=expired'),
      actionLabel: 'Manage Expiry',
    });
  }

  const exp30Batches = toInt(ba.exp30_batches);
  const exp30Units = toDecQty(ba.exp30_units);
  if (exp30Batches > 0) {
    alerts.push({
      id: `expiring-soon-batches${idSuffix}`,
      shopId: shop?.id,
      shopName: shop?.name,
      shopCode: shop?.code,
      severity: 'warning',
      category: 'Expiry Control',
      title: `${prefix}${exp30Batches} batch(es) expiring within 30 days (${formatQty(exp30Units)} units)`,
      detail: 'FEFO prioritizes these lots at POS; consider promotions or quarantine.',
      actionPath: withShopQuery('/owner/inventory/expiry?window=30'),
      actionLabel: 'Review Expiry',
    });
  }

  if (outProducts.length > 0) {
    alerts.push({
      id: `out-of-stock${idSuffix}`,
      shopId: shop?.id,
      shopName: shop?.name,
      shopCode: shop?.code,
      severity: 'critical',
      category: 'Inventory',
      title: `${prefix}${outProducts.length} product(s) out of saleable stock`,
      detail: outProducts
        .slice(0, 3)
        .map((p) => p.name)
        .join(', '),
      actionPath: withShopQuery('/owner/inventory/reorder?urgency=out_of_stock'),
      actionLabel: 'Reorder Plan',
    });
  }

  if (lowProducts.length > 0) {
    alerts.push({
      id: `low-stock${idSuffix}`,
      shopId: shop?.id,
      shopName: shop?.name,
      shopCode: shop?.code,
      severity: 'warning',
      category: 'Inventory',
      title: `${prefix}${lowProducts.length} product(s) running low on saleable stock`,
      detail: lowProducts
        .slice(0, 3)
        .map((p) => `${p.name} (${formatQty(p.saleableQty)} left)`)
        .join(', '),
      actionPath: withShopQuery('/owner/inventory/reorder'),
      actionLabel: 'Reorder View',
    });
  }

  const quarantinedUnits = toDecQty(ba.quarantined_units);
  if (quarantinedUnits > 0) {
    alerts.push({
      id: `quarantined-stock${idSuffix}`,
      shopId: shop?.id,
      shopName: shop?.name,
      shopCode: shop?.code,
      severity: 'warning',
      category: 'Batch Control',
      title: `${prefix}${formatQty(quarantinedUnits)} unit(s) currently quarantined`,
      detail: 'Held from POS sales pending inspection, release, or write-off.',
      actionPath: withShopQuery('/owner/inventory/batches?status=quarantined'),
      actionLabel: 'Inspect Batches',
    });
  }

  if (pendCounts > 0) {
    alerts.push({
      id: `pending-stock-counts${idSuffix}`,
      shopId: shop?.id,
      shopName: shop?.name,
      shopCode: shop?.code,
      severity: 'info',
      category: 'Stocktaking',
      title: `${prefix}${pendCounts} physical stock count(s) in progress`,
      detail: 'Review counted quantities and finalize variances.',
      actionPath: withShopQuery('/owner/inventory/stock-counts'),
      actionLabel: 'Open Counts',
    });
  }

  const pendCount = toInt(pendingRefundRow?.pendingCount);
  const pendAmt = toInt(pendingRefundRow?.pendingAmountPaisa);
  if (pendCount > 0 && pendAmt > 0) {
    alerts.push({
      id: `pending-refunds${idSuffix}`,
      shopId: shop?.id,
      shopName: shop?.name,
      shopCode: shop?.code,
      severity: 'warning',
      category: 'Refunds',
      title: `${prefix}${pendCount} return(s) awaiting refund payout`,
      detail: `Outstanding refundable amount: Rs. ${(pendAmt / 100).toLocaleString('en-PK', { minimumFractionDigits: 2 })}`,
      actionPath: withShopQuery('/owner/returns?refundStatus=pending'),
      actionLabel: 'Settle Refunds',
    });
  }

  if (flaggedReturnRows.length > 0) {
    alerts.push({
      id: `flagged-returns${idSuffix}`,
      shopId: shop?.id,
      shopName: shop?.name,
      shopCode: shop?.code,
      severity: 'warning',
      category: 'Returns Audit',
      title: `${prefix}${flaggedReturnRows.length} high-value or flagged return(s)`,
      detail: flaggedReturnRows
        .slice(0, 2)
        .map((r) => r.returnNumber)
        .join(', '),
      actionPath: withShopQuery('/owner/returns?flagged=true'),
      actionLabel: 'Inspect Returns',
    });
  }

  const adjCount = toInt(unusualAdjRow?.count);
  if (adjCount > 0) {
    alerts.push({
      id: `unusual-adjustments${idSuffix}`,
      shopId: shop?.id,
      shopName: shop?.name,
      shopCode: shop?.code,
      severity: 'info',
      category: 'Stock Control',
      title: `${prefix}${adjCount} notable stock adjustment / write-off(s) in last 7 days`,
      detail: `Cost impact Rs. ${(toInt(unusualAdjRow?.totalCostPaisa) / 100).toLocaleString('en-PK', { minimumFractionDigits: 2 })}`,
      actionPath: withShopQuery('/owner/inventory/movements'),
      actionLabel: 'Audit Ledger',
    });
  }

  const unpaidCount = toInt(unpaidRow?.count);
  const unpaidTotal = toInt(unpaidRow?.total_paisa);
  if (unpaidCount > 0 && unpaidTotal > 0) {
    alerts.push({
      id: `outstanding-balances${idSuffix}`,
      shopId: shop?.id,
      shopName: shop?.name,
      shopCode: shop?.code,
      severity: 'info',
      category: 'Receivables',
      title: `${prefix}${unpaidCount} order(s) with unpaid customer balances`,
      detail: `Total receivable: Rs. ${(unpaidTotal / 100).toLocaleString('en-PK', { minimumFractionDigits: 2 })}`,
      actionPath: withShopQuery('/owner/orders?paymentStatus=partial'),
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

  const payShopCond = buildShopColumnCond(payments.shopId, filters);
  const payWhere: SQL[] = [
    gte(payments.receivedAt, bounds.start),
    lte(payments.receivedAt, bounds.end),
    inArray(payments.transactionType, ['sale_payment', 'partial_payment', 'payment_reversal', 'adjustment']),
  ];
  if (payShopCond) payWhere.push(payShopCond);
  if (filters.sellerId) payWhere.push(eq(orders.sellerId, filters.sellerId));
  if (filters.transactionStatus !== 'all') payWhere.push(eq(orders.paymentStatus, filters.transactionStatus));
  if (filters.paymentMethod && filters.paymentMethod !== 'all') {
    payWhere.push(ciLike(payments.paymentMethod, filters.paymentMethod));
  }

  const refundShopCond = buildShopColumnCond(orders.shopId, filters);
  const refundWhere: SQL[] = [gte(refunds.refundedAt, bounds.start), lte(refunds.refundedAt, bounds.end)];
  if (refundShopCond) refundWhere.push(refundShopCond);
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
  const { categories, inventoryBalances, orderItems, orders, products, returnItems, returns, shops } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const orderWhere = buildFilterSqlFragments(bounds, filters);
  const returnWhere = buildReturnConditions(bounds, filters);
  const productShopCond = buildShopColumnCond(products.shopId, filters);

  // Sales aggregated by productId + historical snapshot fallback
  const salesRows = await db
    .select({
      productId: orderItems.productId,
      productNameSnapshot: sql<string>`max(${orderItems.productNameSnapshot})`,
      skuSnapshot: sql<string>`max(${orderItems.skuSnapshot})`,
      unitSnapshot: sql<string>`max(${orderItems.unitSnapshot})`,
      categoryIdSnapshot: sql<number | null>`max(coalesce(${orderItems.categoryIdSnapshot}, ${products.categoryId}))`,
      categoryNameSnapshot: sql<string | null>`max(${orderItems.categoryNameSnapshot})`,
      unitsSold: sql<number>`ROUND(coalesce(sum(${orderItems.quantity}), 0), 3)`,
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
      returnQty: sql<number>`ROUND(coalesce(sum(${returnItems.quantity}), 0), 3)`,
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
  const catalogQuery = db
    .select({
      id: products.id,
      shopId: products.shopId,
      shopCode: shops.code,
      shopName: shops.name,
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
    .leftJoin(shops, eq(products.shopId, shops.id))
    .leftJoin(categories, eq(products.categoryId, categories.id))
    .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId));

  const catalogRows = productShopCond ? await catalogQuery.where(productShopCond) : await catalogQuery;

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

    const unitsSold = toDecQty(s?.unitsSold);
    const returnQty = toDecQty(r?.returnQty);
    const netUnitsSold = subQty(unitsSold, returnQty);
    const grossSalesPaisa = toInt(s?.grossSalesPaisa);
    const returnValuePaisa = toInt(r?.returnValuePaisa);
    const netSalesPaisa = grossSalesPaisa - returnValuePaisa;
    const currentQty = toDecQty(catProd?.currentQty);
    const minStockLevel = toDecQty(catProd?.minStockLevel);

    return {
      productId,
      shopId: catProd?.shopId ?? null,
      shopCode: catProd?.shopCode ?? null,
      shopName: catProd?.shopName ?? null,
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
        unitsSold: sql<number>`ROUND(coalesce(sum(${orderItems.quantity}), 0), 3)`,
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
        returnQty: sql<number>`ROUND(coalesce(sum(${returnItems.quantity}), 0), 3)`,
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
    const units = toDecQty(s.unitsSold);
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
    const rQty = toDecQty(r.returnQty);
    const rVal = toInt(r.returnValuePaisa);
    cur.returnQty = addQty(cur.returnQty, rQty);
    cur.returnValuePaisa += rVal;
    cur.netUnits = subQty(cur.unitsSold, cur.returnQty);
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
  const { orderItems, orders, payments, returns, shops, users } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const scopeNorm = normalizeScope(filters);
  const orderWhere = buildFilterSqlFragments(bounds, filters);
  const returnWhere = buildReturnConditions(bounds, filters);
  const returnOrderShopCond = buildShopColumnCond(orders.shopId, filters);
  const payShopCond = buildShopColumnCond(payments.shopId, filters);

  const userShopCond = scopeNorm.shopId
    ? or(eq(users.assignedShopId, scopeNorm.shopId), eq(users.role, 'owner'))
    : scopeNorm.shopIds
      ? or(inArray(users.assignedShopId, scopeNorm.shopIds), eq(users.role, 'owner'))
      : undefined;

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
          assignedShopId: users.assignedShopId,
          shopCode: shops.code,
          shopName: shops.name,
        })
        .from(users)
        .leftJoin(shops, eq(users.assignedShopId, shops.id))
        .where(userShopCond)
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
          unitsSold: sql<number>`ROUND(coalesce(sum(${orderItems.quantity}), 0), 3)`,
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
            returnOrderShopCond,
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
            payShopCond,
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
      const unitsSold = toDecQty(unitRow?.unitsSold);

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
        assignedShopId: u.assignedShopId,
        shopCode: u.shopCode ?? null,
        shopName: u.shopName ?? null,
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
    .filter(
      (u) =>
        u.role !== 'owner' ||
        u.orderCount > 0 ||
        u.attributedReturnsCount > 0 ||
        u.returnsProcessedCount > 0 ||
        u.paymentsCollectedPaisa > 0
    )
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
  const { customers, orderItems, orders, returns, shops, users } = getRuntimeTables();
  const [sellerRow] = await db
    .select({
      id: users.id,
      fullName: users.fullName,
      username: users.username,
      role: users.role,
      isActive: users.isActive,
      assignedShopId: users.assignedShopId,
      shopCode: shops.code,
      shopName: shops.name,
      lastLoginAt: users.lastLoginAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .leftJoin(shops, eq(users.assignedShopId, shops.id))
    .where(eq(users.id, sellerId))
    .limit(1);

  if (!sellerRow) return null;

  const scopedFilters: OwnerAnalyticsFilters = { ...filters, sellerId };
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const orderShopCond = buildShopColumnCond(orders.shopId, filters);

  const [perfList, trends, recentOrders, processedReturns, topProducts] = await Promise.all([
    getOwnerSellerPerformance(scopedFilters),
    getOwnerSalesTrends(scopedFilters),
    db
      .select({
        id: orders.id,
        shopId: orders.shopId,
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
          orderShopCond,
          gte(orders.soldAt, bounds.start),
          lte(orders.soldAt, bounds.end)
        )
      )
      .orderBy(desc(orders.soldAt))
      .limit(15),
    db
      .select({
        id: returns.id,
        shopId: returns.shopId,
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
          orderShopCond,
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
        unitsSold: sql<number>`ROUND(coalesce(sum(${orderItems.quantity}), 0), 3)`,
        revenuePaisa: sqlCastInt(sql`coalesce(sum(${orderItems.netLineTotalPaisa}), 0)`),
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(
        and(
          eq(orders.sellerId, sellerId),
          eq(orders.orderStatus, 'completed'),
          orderShopCond,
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
      unitsSold: toDecQty(p.unitsSold),
      revenuePaisa: toInt(p.revenuePaisa),
    })),
    recentOrders,
    processedReturns,
  };
}

export async function getOwnerInventorySummary(filters: {
  shopId?: number | null;
  shopIds?: number[] | null;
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
    shops,
    stockCounts,
    stockPurchases,
    users,
  } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const todayYmd = todayKarachiYmd();
  const plus30Ymd = shiftKarachiDays(todayYmd, 30);
  const scopeNorm = normalizeScope(filters);

  const productShopCond = buildShopColumnCond(products.shopId, filters);
  const movShopCond = buildShopColumnCond(inventoryMovements.shopId, filters);
  const stockCountShopCond = buildShopColumnCond(stockCounts.shopId, filters);
  const returnShopCond = buildShopColumnCond(returns.shopId, filters);
  const purchaseShopCond = buildShopColumnCond(stockPurchases.shopId, filters);
  const orderShopCond = buildShopColumnCond(orders.shopId, filters);
  const rawBatchShopClause = buildRawShopClause('b.shop_id', filters);

  const movWhere: SQL[] = [
    gte(inventoryMovements.createdAt, bounds.start),
    lte(inventoryMovements.createdAt, bounds.end),
  ];
  if (movShopCond) movWhere.push(movShopCond);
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
      .where(and(eq(products.status, 'active'), productShopCond)),
    getProductStockBreakdownMap(db, undefined, {
      skipEnsureLegacy: true,
      shopId: scopeNorm.shopId,
      shopIds: scopeNorm.shopIds,
    }),
    executeRawRows(
      db,
      sql`
      SELECT
        CAST(COUNT(*) FILTER (WHERE b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd}) AS INTEGER) AS expired_batches,
        ROUND(COALESCE(SUM(CASE WHEN b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd} THEN b.remaining_quantity ELSE 0 END), 0), 3) AS expired_units,
        CAST(ROUND(COALESCE(SUM(CASE WHEN b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd} THEN COALESCE(b.remaining_quantity, 0) * COALESCE(b.unit_cost_snapshot_paisa, 0) ELSE 0 END), 0)) AS INTEGER) AS expired_cost_paisa,
        CAST(COUNT(*) FILTER (WHERE b.status = 'active' AND b.remaining_quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30Ymd}) AS INTEGER) AS exp30_batches,
        ROUND(COALESCE(SUM(CASE WHEN b.status = 'active' AND b.remaining_quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30Ymd} THEN b.remaining_quantity ELSE 0 END), 0), 3) AS exp30_units,
        ROUND(COALESCE(SUM(CASE WHEN b.status = 'quarantined' AND b.remaining_quantity > 0 THEN b.remaining_quantity ELSE 0 END), 0), 3) AS quarantined_units,
        CAST(ROUND(COALESCE(SUM(CASE WHEN b.status = 'quarantined' AND b.remaining_quantity > 0 THEN COALESCE(b.remaining_quantity, 0) * COALESCE(b.unit_cost_snapshot_paisa, 0) ELSE 0 END), 0)) AS INTEGER) AS quarantined_cost_paisa
      FROM inventory_batches b
      INNER JOIN products p ON p.id = b.product_id
      WHERE p.status = 'active'
        ${rawBatchShopClause ? sql`AND ${rawBatchShopClause}` : sql``}
    `
    ),
    db
      .select({ count: sqlCountAllInt() })
      .from(stockCounts)
      .where(and(inArray(stockCounts.status, ['draft', 'in_progress']), stockCountShopCond)),
    db
      .select({
        damagedUnits: sql<number>`ROUND(coalesce(sum(case when ${inventoryMovements.movementType} = 'damaged' then abs(${inventoryMovements.quantityChange}) else 0 end), 0), 3)`,
        damagedCostPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${inventoryMovements.movementType} = 'damaged' then ${inventoryMovements.totalCostPaisa} else 0 end), 0)`
        ),
        expiredUnits: sql<number>`ROUND(coalesce(sum(case when ${inventoryMovements.movementType} = 'expired' then abs(${inventoryMovements.quantityChange}) else 0 end), 0), 3)`,
        expiredCostPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${inventoryMovements.movementType} = 'expired' then ${inventoryMovements.totalCostPaisa} else 0 end), 0)`
        ),
      })
      .from(inventoryMovements)
      .where(and(gte(inventoryMovements.createdAt, bounds.start), lte(inventoryMovements.createdAt, bounds.end), movShopCond)),
    db
      .select({
        damagedReturnUnits: sql<number>`ROUND(coalesce(sum(case when ${returnItems.disposition} = 'damaged' then ${returnItems.quantity} else 0 end), 0), 3)`,
        damagedReturnCostPaisa: sqlCastInt(
          sql`ROUND(coalesce(sum(case when ${returnItems.disposition} = 'damaged' then coalesce(${returnItems.quantity}, 0) * coalesce(${returnItems.unitPurchaseCostPaisa}, 0) else 0 end), 0))`
        ),
        expiredReturnUnits: sql<number>`ROUND(coalesce(sum(case when ${returnItems.disposition} = 'expired' then ${returnItems.quantity} else 0 end), 0), 3)`,
        expiredReturnCostPaisa: sqlCastInt(
          sql`ROUND(coalesce(sum(case when ${returnItems.disposition} = 'expired' then coalesce(${returnItems.quantity}, 0) * coalesce(${returnItems.unitPurchaseCostPaisa}, 0) else 0 end), 0))`
        ),
      })
      .from(returnItems)
      .innerJoin(returns, eq(returnItems.returnId, returns.id))
      .where(and(gte(returns.createdAt, bounds.start), lte(returns.createdAt, bounds.end), returnShopCond)),
    db
      .select({
        movementType: inventoryMovements.movementType,
        entryCount: sqlCountAllInt(),
        netQuantityChange: sql<number>`ROUND(coalesce(sum(${inventoryMovements.quantityChange}), 0), 3)`,
        totalCostPaisa: sqlCastInt(sql`coalesce(sum(${inventoryMovements.totalCostPaisa}), 0)`),
      })
      .from(inventoryMovements)
      .where(and(gte(inventoryMovements.createdAt, bounds.start), lte(inventoryMovements.createdAt, bounds.end), movShopCond))
      .groupBy(inventoryMovements.movementType),
    db
      .select({
        date: invDayBucket,
        inboundUnits: sql<number>`ROUND(coalesce(sum(case when ${inventoryMovements.quantityChange} > 0 then ${inventoryMovements.quantityChange} else 0 end), 0), 3)`,
        outboundUnits: sql<number>`ROUND(coalesce(sum(case when ${inventoryMovements.quantityChange} < 0 then abs(${inventoryMovements.quantityChange}) else 0 end), 0), 3)`,
      })
      .from(inventoryMovements)
      .where(and(...movWhere))
      .groupBy(invDayBucket)
      .orderBy(asc(invDayBucket)),
    db
      .select({
        id: stockPurchases.id,
        shopId: stockPurchases.shopId,
        shopCode: shops.code,
        shopName: shops.name,
        purchaseNumber: stockPurchases.purchaseNumber,
        supplierName: stockPurchases.supplierName,
        purchaseStatus: stockPurchases.purchaseStatus,
        paymentStatus: stockPurchases.paymentStatus,
        totalAmountPaisa: stockPurchases.totalAmountPaisa,
        purchaseDate: stockPurchases.purchaseDate,
      })
      .from(stockPurchases)
      .leftJoin(shops, eq(stockPurchases.shopId, shops.id))
      .where(purchaseShopCond)
      .orderBy(desc(stockPurchases.purchaseDate), desc(stockPurchases.id))
      .limit(8),
    db
      .select({
        id: inventoryMovements.id,
        shopId: inventoryMovements.shopId,
        shopCode: shops.code,
        shopName: shops.name,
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
      .leftJoin(shops, eq(inventoryMovements.shopId, shops.id))
      .innerJoin(products, eq(inventoryMovements.productId, products.id))
      .innerJoin(users, eq(inventoryMovements.userId, users.id))
      .where(
        and(
          movShopCond,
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
      )
      .orderBy(desc(inventoryMovements.createdAt))
      .limit(8),
    db
      .select({
        productId: orderItems.productId,
        productName: sql<string>`max(${orderItems.productNameSnapshot})`,
        sku: sql<string>`max(${orderItems.skuSnapshot})`,
        unitsSold: sql<number>`ROUND(coalesce(sum(${orderItems.quantity} - ${orderItems.returnedQty}), 0), 3)`,
        currentQty: sql<number>`coalesce(max(${inventoryBalances.quantityOnHand}), max(${products.currentQty}))`,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .innerJoin(products, eq(orderItems.productId, products.id))
      .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
      .where(
        and(
          eq(orders.orderStatus, 'completed'),
          orderShopCond,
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
        shopId: inventoryMovements.shopId,
        shopCode: shops.code,
        shopName: shops.name,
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
      .leftJoin(shops, eq(inventoryMovements.shopId, shops.id))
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
    const onHand = Math.max(0, toDecQty(p.balanceQty ?? p.currentQty));
    const bd = breakdownMap.get(p.id);
    const saleable = bd ? normalizeQty(bd.saleableQty) : onHand;
    const wac = Math.max(0, toInt(p.wacPaisa ?? p.purchasePricePaisa));

    totalOnHandUnits = addQty(totalOnHandUnits, onHand);
    totalSaleableUnits = addQty(totalSaleableUnits, saleable);
    inventoryCostBigInt += BigInt(calcAmountPaisaForQty(wac, onHand));
    inventoryRetailBigInt += BigInt(calcAmountPaisaForQty(Math.max(0, toInt(p.sellingPricePaisa)), saleable));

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
      expiredOnHandUnits: toDecQty(bh.expired_units),
      expiredOnHandCostPaisa: toInt(bh.expired_cost_paisa),
      expiring30dBatches: toInt(bh.exp30_batches),
      expiring30dUnits: toDecQty(bh.exp30_units),
      quarantinedUnits: toDecQty(bh.quarantined_units),
      quarantinedCostPaisa: toInt(bh.quarantined_cost_paisa),
      pendingStockCountsCount: toInt(pendingCountsRes[0]?.count),
      damagedStockUnits: addQty(toDecQty(dm?.damagedUnits), toDecQty(dr?.damagedReturnUnits)),
      damagedStockCostPaisa: toInt(dm?.damagedCostPaisa) + toInt(dr?.damagedReturnCostPaisa),
      expiredStockUnits: addQty(toDecQty(dm?.expiredUnits), toDecQty(dr?.expiredReturnUnits)),
      expiredStockCostPaisa: toInt(dm?.expiredCostPaisa) + toInt(dr?.expiredReturnCostPaisa),
    },
    movementBreakdown: movementBreakdown.map((m) => ({
      movementType: m.movementType,
      entryCount: toInt(m.entryCount),
      netQuantityChange: toDecQty(m.netQuantityChange),
      totalCostPaisa: toInt(m.totalCostPaisa),
    })),
    movementTrend: dailyTrendRows.map((d) => ({
      date: d.date,
      inboundUnits: toDecQty(d.inboundUnits),
      outboundUnits: toDecQty(d.outboundUnits),
    })),
    recentPurchases,
    recentAdjustments,
    mostSoldProducts: topSoldRows.map((p) => ({
      productId: p.productId,
      productName: p.productName,
      sku: p.sku,
      unitsSold: toDecQty(p.unitsSold),
      currentQty: toDecQty(p.currentQty),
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
  const expenseShopCond = buildShopColumnCond(expenses.shopId, filters);
  const purchaseShopCond = buildShopColumnCond(stockPurchases.shopId, filters);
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
          expenseShopCond,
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
          purchaseShopCond,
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

export async function getOwnerRecentActivity(limit = 20, scope?: AnalyticsShopScope) {
  const db = getRuntimeDb();
  const { auditLogs, inventoryMovements, orders, products, refunds, returns, shops, stockPurchases, users } = getRuntimeTables();
  const perSourceLimit = Math.min(12, Math.max(5, Math.ceil(limit / 2)));

  const orderShopCond = buildShopColumnCond(orders.shopId, scope);
  const returnShopCond = buildShopColumnCond(returns.shopId, scope);
  const refundShopCond = buildShopColumnCond(refunds.shopId, scope);
  const purchaseShopCond = buildShopColumnCond(stockPurchases.shopId, scope);
  const movShopCond = buildShopColumnCond(inventoryMovements.shopId, scope);
  const prodShopCond = buildShopColumnCond(products.shopId, scope);
  const auditShopCond = buildShopColumnCond(auditLogs.shopId, scope);

  const [recentOrders, recentReturns, recentRefunds, recentPurchases, recentMovements, recentProducts] =
    await Promise.all([
      db
        .select({
          id: orders.id,
          shopId: orders.shopId,
          shopCode: shops.code,
          shopName: shops.name,
          ref: orders.invoiceNumber,
          actorName: users.fullName,
          amountPaisa: orders.grandTotalPaisa,
          subtitle: sql<string>`coalesce(${orders.customerNameSnapshot}, 'Customer') || ' · ' || ${orders.paymentStatus}`,
          at: orders.soldAt,
        })
        .from(orders)
        .leftJoin(shops, eq(orders.shopId, shops.id))
        .innerJoin(users, eq(orders.sellerId, users.id))
        .where(and(eq(orders.orderStatus, 'completed'), orderShopCond))
        .orderBy(desc(orders.soldAt))
        .limit(perSourceLimit),
      db
        .select({
          id: returns.id,
          shopId: returns.shopId,
          shopCode: shops.code,
          shopName: shops.name,
          ref: returns.returnNumber,
          actorName: users.fullName,
          amountPaisa: returns.totalRefundPaisa,
          subtitle: sql<string>`${returns.invoiceNumber} || ' · ' || ${returns.reason}`,
          at: returns.createdAt,
        })
        .from(returns)
        .leftJoin(shops, eq(returns.shopId, shops.id))
        .innerJoin(users, eq(returns.sellerId, users.id))
        .where(returnShopCond)
        .orderBy(desc(returns.createdAt))
        .limit(perSourceLimit),
      db
        .select({
          id: refunds.returnId,
          shopId: refunds.shopId,
          shopCode: shops.code,
          shopName: shops.name,
          ref: refunds.refundNumber,
          actorName: users.fullName,
          amountPaisa: refunds.amountPaisa,
          subtitle: refunds.refundMethod,
          at: refunds.refundedAt,
        })
        .from(refunds)
        .leftJoin(shops, eq(refunds.shopId, shops.id))
        .innerJoin(users, eq(refunds.processedByUserId, users.id))
        .where(refundShopCond)
        .orderBy(desc(refunds.refundedAt))
        .limit(perSourceLimit),
      db
        .select({
          id: stockPurchases.id,
          shopId: stockPurchases.shopId,
          shopCode: shops.code,
          shopName: shops.name,
          ref: stockPurchases.purchaseNumber,
          actorName: users.fullName,
          amountPaisa: stockPurchases.totalAmountPaisa,
          subtitle: sql<string>`coalesce(${stockPurchases.supplierName}, 'Supplier') || ' · ' || ${stockPurchases.purchaseStatus}`,
          at: stockPurchases.createdAt,
        })
        .from(stockPurchases)
        .leftJoin(shops, eq(stockPurchases.shopId, shops.id))
        .innerJoin(users, eq(stockPurchases.createdBy, users.id))
        .where(purchaseShopCond)
        .orderBy(desc(stockPurchases.createdAt))
        .limit(perSourceLimit),
      db
        .select({
          id: inventoryMovements.id,
          shopId: inventoryMovements.shopId,
          shopCode: shops.code,
          shopName: shops.name,
          productId: inventoryMovements.productId,
          ref: products.sku,
          actorName: users.fullName,
          quantityChange: inventoryMovements.quantityChange,
          movementType: inventoryMovements.movementType,
          subtitle: products.name,
          at: inventoryMovements.createdAt,
        })
        .from(inventoryMovements)
        .leftJoin(shops, eq(inventoryMovements.shopId, shops.id))
        .innerJoin(products, eq(inventoryMovements.productId, products.id))
        .innerJoin(users, eq(inventoryMovements.userId, users.id))
        .where(and(ne(inventoryMovements.movementType, 'sale'), movShopCond))
        .orderBy(desc(inventoryMovements.createdAt))
        .limit(perSourceLimit),
      db
        .select({
          id: products.id,
          shopId: products.shopId,
          shopCode: shops.code,
          shopName: shops.name,
          ref: products.sku,
          name: products.name,
          sellingPricePaisa: products.sellingPricePaisa,
          at: products.createdAt,
        })
        .from(products)
        .leftJoin(shops, eq(products.shopId, shops.id))
        .where(prodShopCond)
        .orderBy(desc(products.createdAt))
        .limit(5),
    ]);

  const events: Array<{
    key: string;
    shopId: number | null;
    shopCode: string | null;
    shopName: string | null;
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
      shopId: o.shopId ?? null,
      shopCode: o.shopCode ?? null,
      shopName: o.shopName ?? null,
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
      shopId: r.shopId ?? null,
      shopCode: r.shopCode ?? null,
      shopName: r.shopName ?? null,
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
      shopId: rf.shopId ?? null,
      shopCode: rf.shopCode ?? null,
      shopName: rf.shopName ?? null,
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
      shopId: sp.shopId ?? null,
      shopCode: sp.shopCode ?? null,
      shopName: sp.shopName ?? null,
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
      shopId: m.shopId ?? null,
      shopCode: m.shopCode ?? null,
      shopName: m.shopName ?? null,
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
      shopId: p.shopId ?? null,
      shopCode: p.shopCode ?? null,
      shopName: p.shopName ?? null,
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

  // Also grab latest high-level login/account event count cleanly without exposing sensitive payloads
  const auditCountQuery = db.select({ count: sqlCountAllInt() }).from(auditLogs);
  const auditCountRes = auditShopCond ? await auditCountQuery.where(auditShopCond) : await auditCountQuery;

  return {
    events: events.slice(0, limit),
    totalAuditEvents: toInt(auditCountRes[0]?.count),
  };
}

// =============================================================================
// SELLER / SHOPKEEPER ANALYTICS (Strictly scoped by actor.id + assigned shopId; zero costs, COGS, or profit)
// =============================================================================

export async function getSellerSummaryAnalytics(
  sellerId: number,
  filters: { preset: string; start?: string; end?: string },
  shopId?: number | null
) {
  const db = getRuntimeDb();
  const { inventoryBalances, orderItems, orders, payments, products, returns, stockCounts } = getRuntimeTables();
  const todayBounds = getDateRangeBounds('today');
  const weekBounds = getDateRangeBounds('this_week');
  const monthBounds = getDateRangeBounds('this_month');
  const selectedBounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const validShopId = shopId && Number.isInteger(shopId) && shopId > 0 ? shopId : null;
  const todayYmd = todayKarachiYmd();
  const plus30Ymd = shiftKarachiDays(todayYmd, 30);

  const orderScopeCond = validShopId ? and(eq(orders.shopId, validShopId), eq(orders.sellerId, sellerId)) : eq(orders.sellerId, sellerId);
  const returnScopeCond = validShopId ? and(eq(returns.shopId, validShopId), eq(returns.sellerId, sellerId)) : eq(returns.sellerId, sellerId);
  const payScopeCond = validShopId ? and(eq(payments.shopId, validShopId), eq(payments.userId, sellerId)) : eq(payments.userId, sellerId);

  const [
    todayRes,
    weekRes,
    monthRes,
    periodOrdersRes,
    periodUnitsRes,
    periodReturnsRes,
    periodPaymentsRes,
    shopProdRows,
    shopBreakdownMap,
    shopBatchRes,
    shopPendingCountsRes,
  ] = await Promise.all([
    db
      .select({
        grossSalesPaisa: sqlCastInt(sql`coalesce(sum(${orders.grandTotalPaisa}), 0)`),
        orderCount: sqlCountAllInt(),
      })
      .from(orders)
      .where(
        and(
          orderScopeCond,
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
          orderScopeCond,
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
          orderScopeCond,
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
          orderScopeCond,
          eq(orders.orderStatus, 'completed'),
          gte(orders.soldAt, selectedBounds.start),
          lte(orders.soldAt, selectedBounds.end)
        )
      ),
    db
      .select({
        unitsSold: sql<number>`ROUND(coalesce(sum(${orderItems.quantity}), 0), 3)`,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(
        and(
          orderScopeCond,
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
          returnScopeCond,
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
          payScopeCond,
          gte(payments.receivedAt, selectedBounds.start),
          lte(payments.receivedAt, selectedBounds.end),
          inArray(payments.transactionType, ['sale_payment', 'partial_payment', 'payment_reversal', 'adjustment'])
        )
      ),
    validShopId
      ? db
          .select({
            id: products.id,
            minStockLevel: products.minStockLevel,
            currentQty: products.currentQty,
            balanceQty: inventoryBalances.quantityOnHand,
          })
          .from(products)
          .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
          .where(and(eq(products.status, 'active'), eq(products.shopId, validShopId)))
      : Promise.resolve([]),
    validShopId
      ? getProductStockBreakdownMap(db, undefined, { skipEnsureLegacy: true, shopId: validShopId })
      : Promise.resolve(new Map()),
    validShopId
      ? executeRawRows(
          db,
          sql`
          SELECT
            CAST(COUNT(*) FILTER (WHERE b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd}) AS INTEGER) AS expired_batches,
            CAST(COUNT(*) FILTER (WHERE b.status = 'active' AND b.remaining_quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30Ymd}) AS INTEGER) AS exp30_batches
          FROM inventory_batches b
          INNER JOIN products p ON p.id = b.product_id
          WHERE p.status = 'active' AND b.shop_id = ${validShopId}
        `
        )
      : Promise.resolve([]),
    validShopId
      ? db
          .select({ count: sqlCountAllInt() })
          .from(stockCounts)
          .where(and(eq(stockCounts.shopId, validShopId), inArray(stockCounts.status, ['draft', 'in_progress'])))
      : Promise.resolve([]),
  ]);

  let lowStockCount = 0;
  let outOfStockCount = 0;
  for (const p of shopProdRows) {
    const bd = shopBreakdownMap.get(p.id);
    const saleable = bd ? normalizeQty(bd.saleableQty) : Math.max(0, toDecQty(p.balanceQty ?? p.currentQty));
    if (saleable <= 0) outOfStockCount += 1;
    else if (saleable <= p.minStockLevel) lowStockCount += 1;
  }
  const batchAlertRow = (shopBatchRes[0] || {}) as Record<string, unknown>;

  const periodGrossSalesPaisa = toInt(periodOrdersRes[0]?.grossSalesPaisa);
  const periodReturnsProcessedPaisa = toInt(periodReturnsRes[0]?.returnsProcessedPaisa);
  const periodOrderCount = toInt(periodOrdersRes[0]?.orderCount);
  const periodNetSalesPaisa = periodGrossSalesPaisa - periodReturnsProcessedPaisa;

  return {
    shopId: validShopId,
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
      myUnitsSold: toDecQty(periodUnitsRes[0]?.unitsSold),
      myAverageOrderValuePaisa: periodOrderCount > 0 ? Math.round(periodNetSalesPaisa / periodOrderCount) : 0,
      myPaymentsCollectedPaisa: Math.max(
        0,
        toInt(periodPaymentsRes[0]?.incomingPaisa) - toInt(periodPaymentsRes[0]?.reversedPaisa)
      ),
    },
    alerts: {
      lowStockCount,
      outOfStockCount,
      expiredBatchesCount: toInt(batchAlertRow.expired_batches),
      expiringSoonBatchesCount: toInt(batchAlertRow.exp30_batches),
      pendingStockCountsCount: toInt(shopPendingCountsRes[0]?.count),
    },
  };
}

export async function getSellerSalesTrends(
  sellerId: number,
  filters: { preset: string; start?: string; end?: string; granularity: AnalyticsGranularity },
  shopId?: number | null
) {
  const db = getRuntimeDb();
  const { orders, payments, returns } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const salesBucketExpr = getBucketExpression(orders.soldAt, filters.granularity);
  const returnBucketExpr = getBucketExpression(returns.createdAt, filters.granularity);
  const validShopId = shopId && Number.isInteger(shopId) && shopId > 0 ? shopId : null;

  const orderScopeCond = validShopId ? and(eq(orders.shopId, validShopId), eq(orders.sellerId, sellerId)) : eq(orders.sellerId, sellerId);
  const returnScopeCond = validShopId ? and(eq(returns.shopId, validShopId), eq(returns.sellerId, sellerId)) : eq(returns.sellerId, sellerId);
  const payScopeCond = validShopId ? and(eq(payments.shopId, validShopId), eq(payments.userId, sellerId)) : eq(payments.userId, sellerId);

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
          orderScopeCond,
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
          returnScopeCond,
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
          payScopeCond,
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
  filters: { preset: string; start?: string; end?: string },
  shopId?: number | null
) {
  const db = getRuntimeDb();
  const { orderItems, orders } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const validShopId = shopId && Number.isInteger(shopId) && shopId > 0 ? shopId : null;
  const orderScopeCond = validShopId ? and(eq(orders.shopId, validShopId), eq(orders.sellerId, sellerId)) : eq(orders.sellerId, sellerId);

  // Strictly units & selling revenue; NEVER select unitPurchaseCostPaisa or totalCostSnapshotPaisa
  const rows = await db
    .select({
      productId: orderItems.productId,
      productName: sql<string>`max(${orderItems.productNameSnapshot})`,
      sku: sql<string>`max(${orderItems.skuSnapshot})`,
      unit: sql<string>`max(${orderItems.unitSnapshot})`,
      unitsSold: sql<number>`ROUND(coalesce(sum(${orderItems.quantity}), 0), 3)`,
      returnedUnits: sql<number>`ROUND(coalesce(sum(${orderItems.returnedQty}), 0), 3)`,
      grossRevenuePaisa: sqlCastInt(sql`coalesce(sum(${orderItems.netLineTotalPaisa}), 0)`),
    })
    .from(orderItems)
    .innerJoin(orders, eq(orderItems.orderId, orders.id))
    .where(
      and(
        orderScopeCond,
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
    products: rows.map((r) => {
      const sold = toDecQty(r.unitsSold);
      const returned = toDecQty(r.returnedUnits);
      return {
        productId: r.productId,
        productName: r.productName,
        sku: r.sku,
        unit: r.unit,
        unitsSold: sold,
        returnedUnits: returned,
        netUnitsSold: Math.max(0, subQty(sold, returned)),
        grossRevenuePaisa: toInt(r.grossRevenuePaisa),
      };
    }),
  };
}

export async function getSellerRecentActivity(sellerId: number, shopId?: number | null) {
  const db = getRuntimeDb();
  const { customers, invoices, orders, payments, returns } = getRuntimeTables();
  const validShopId = shopId && Number.isInteger(shopId) && shopId > 0 ? shopId : null;
  const orderScopeCond = validShopId ? and(eq(orders.shopId, validShopId), eq(orders.sellerId, sellerId)) : eq(orders.sellerId, sellerId);
  const returnScopeCond = validShopId ? and(eq(returns.shopId, validShopId), eq(returns.sellerId, sellerId)) : eq(returns.sellerId, sellerId);
  const invoiceScopeCond = validShopId ? and(eq(invoices.shopId, validShopId), eq(invoices.sellerId, sellerId)) : eq(invoices.sellerId, sellerId);
  const payScopeCond = validShopId ? and(eq(payments.shopId, validShopId), eq(payments.userId, sellerId)) : eq(payments.userId, sellerId);

  const [recentOrders, recentReturns, recentInvoices, recentPayments] = await Promise.all([
    db
      .select({
        id: orders.id,
        shopId: orders.shopId,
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
      .where(and(orderScopeCond, eq(orders.orderStatus, 'completed')))
      .orderBy(desc(orders.soldAt))
      .limit(10),
    db
      .select({
        id: returns.id,
        shopId: returns.shopId,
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
      .where(returnScopeCond)
      .orderBy(desc(returns.createdAt))
      .limit(10),
    db
      .select({
        id: invoices.id,
        shopId: invoices.shopId,
        invoiceNumber: invoices.invoiceNumber,
        orderId: invoices.orderId,
        customerName: invoices.customerNameSnapshot,
        grandTotalPaisa: invoices.grandTotalPaisa,
        invoiceStatus: invoices.invoiceStatus,
        issuedAt: invoices.issuedAt,
      })
      .from(invoices)
      .where(invoiceScopeCond)
      .orderBy(desc(invoices.issuedAt))
      .limit(8),
    db
      .select({
        id: payments.id,
        shopId: payments.shopId,
        paymentNumber: payments.paymentNumber,
        orderId: payments.orderId,
        paymentMethod: payments.paymentMethod,
        transactionType: payments.transactionType,
        amountPaisa: payments.amountPaisa,
        receivedAt: payments.receivedAt,
      })
      .from(payments)
      .where(payScopeCond)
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
