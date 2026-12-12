import { and, asc, desc, eq, gte, inArray, lte, ne, or, sql } from 'drizzle-orm';
import {
  ciLike,
  sqlCastInt,
  sqlCountAllInt,
  sqlCountFilterInt,
  sqlGreatestZero,
  toBool,
  toDateValue,
} from '../../db/dialect.ts';
import { getRuntimeDb, getRuntimeTables } from '../../db/runtime.ts';
import {
  diffKarachiDays,
  ensureShopDefaults,
  getDateRangeBounds,
  getKarachiDateParts,
  shiftKarachiDays,
  todayKarachiYmd,
} from '../format.ts';
import type { ReportFilterInput, ReportType } from '../lib/validations/reports.ts';
import {
  getCashBankOverview,
  getCashFlowReport,
  getCustomerReceivablesReport,
  getFinancialProfitAndLoss,
  getSupplierPayablesReport,
} from './accounting.service.ts';
import {
  ensureLegacyStockBatches,
  getExpirySummaryAndList,
  getProductStockBreakdownMap,
} from './batch.service.ts';
import { getCustomerReportsAndInsights } from './customer.service.ts';
import { listExpenses } from './expense.service.ts';
import { getSupplierReports } from './supplier.service.ts';

export interface ReportMeta {
  reportType: ReportType;
  title: string;
  range: {
    preset: string;
    label: string;
    startYmd: string;
    endYmd: string;
    startIso: string;
    endIso: string;
  };
  timezone: 'Asia/Karachi';
  currency: 'PKR';
  generatedAt: string;
  scope: 'owner' | 'seller_scoped';
  notes: string[];
}

export interface PaginationMeta {
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

function buildMeta(
  reportType: ReportType,
  title: string,
  filters: ReportFilterInput,
  scope: 'owner' | 'seller_scoped' = 'owner',
  notes: string[] = []
): ReportMeta {
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  return {
    reportType,
    title,
    range: {
      preset: filters.preset,
      label: bounds.label,
      startYmd: bounds.startYmd,
      endYmd: bounds.endYmd,
      startIso: bounds.start.toISOString(),
      endIso: bounds.end.toISOString(),
    },
    timezone: 'Asia/Karachi',
    currency: 'PKR',
    generatedAt: new Date().toISOString(),
    scope,
    notes,
  };
}

function paginateArray<T>(items: T[], page: number, pageSize: number): { rows: T[]; pagination: PaginationMeta } {
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const offset = (safePage - 1) * pageSize;
  return {
    rows: items.slice(offset, offset + pageSize),
    pagination: {
      total,
      page: safePage,
      pageSize,
      totalPages,
    },
  };
}

function getBucketKey(date: Date, granularity: 'daily' | 'weekly' | 'monthly'): string {
  const { year, month, ymdDashed } = getKarachiDateParts(date);
  if (granularity === 'monthly') return `${year}-${month}`;
  if (granularity === 'weekly') {
    const d = new Date(`${ymdDashed}T12:00:00.000+05:00`);
    const dow = d.getUTCDay();
    const diffToMon = dow === 0 ? -6 : 1 - dow;
    d.setUTCDate(d.getUTCDate() + diffToMon);
    return getKarachiDateParts(d).ymdDashed;
  }
  return ymdDashed;
}

function normalizeSearch(q?: string): string {
  return (q || '').trim().toLowerCase();
}

export async function getReportFilterOptions() {
  const db = getRuntimeDb();
  const { users, categories, customers, suppliers, expenseCategories, products } = getRuntimeTables();
  const [sellerRows, categoryRows, customerRows, supplierRows, expCategoryRows, productRows] =
    await Promise.all([
      db
        .select({ id: users.id, fullName: users.fullName, username: users.username, role: users.role, isActive: users.isActive })
        .from(users)
        .orderBy(asc(users.fullName)),
      db.select({ id: categories.id, name: categories.name }).from(categories).orderBy(asc(categories.name)),
      db
        .select({ id: customers.id, customerCode: customers.customerCode, name: customers.name, isWalkIn: customers.isWalkIn })
        .from(customers)
        .where(eq(customers.status, 'active'))
        .orderBy(asc(customers.name))
        .limit(200),
      db
        .select({ id: suppliers.id, supplierCode: suppliers.supplierCode, name: suppliers.name })
        .from(suppliers)
        .where(ne(suppliers.status, 'archived'))
        .orderBy(asc(suppliers.name))
        .limit(200),
      db
        .select({ id: expenseCategories.id, name: expenseCategories.name })
        .from(expenseCategories)
        .where(eq(expenseCategories.status, 'active'))
        .orderBy(asc(expenseCategories.name)),
      db
        .select({ id: products.id, sku: products.sku, name: products.name })
        .from(products)
        .where(eq(products.status, 'active'))
        .orderBy(asc(products.name))
        .limit(300),
    ]);

  return {
    sellers: sellerRows.map((s) => ({ ...s, isActive: toBool(s.isActive) })),
    categories: categoryRows,
    customers: customerRows.map((c) => ({ ...c, isWalkIn: toBool(c.isWalkIn) })),
    suppliers: supplierRows,
    expenseCategories: expCategoryRows,
    products: productRows,
    paymentMethods: ['cash', 'bank_transfer', 'digital_payment', 'card', 'store_credit', 'balance_adjustment'],
  };
}

// ============================================================================
// 1. SALES REPORT (preserves legacy /api/reports/sales keys + adds Phase 13)
// ============================================================================
export async function getSalesReportData(
  filters: ReportFilterInput,
  options: { sellerScopeId?: number | null; paginationDisabled?: boolean } = {}
) {
  const db = getRuntimeDb();
  const { orders, users, customers, orderItems, returns, payments } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const sellerFilter = options.sellerScopeId || filters.sellerId || null;
  const search = normalizeSearch(filters.q);

  const orderConditions = [
    gte(orders.soldAt, bounds.start),
    lte(orders.soldAt, bounds.end),
  ];

  if (filters.orderStatus === 'cancelled') {
    orderConditions.push(eq(orders.orderStatus, 'cancelled'));
  } else {
    orderConditions.push(ne(orders.orderStatus, 'cancelled'));
    if (filters.orderStatus === 'returned') {
      orderConditions.push(eq(orders.returnStatus, 'full'));
    } else if (filters.orderStatus === 'partially_returned') {
      orderConditions.push(eq(orders.returnStatus, 'partial'));
    } else if (filters.orderStatus === 'completed') {
      orderConditions.push(eq(orders.orderStatus, 'completed'));
    }
  }

  if (sellerFilter) orderConditions.push(eq(orders.sellerId, sellerFilter));
  if (filters.customerId) orderConditions.push(eq(orders.customerId, filters.customerId));
  if (filters.paymentStatus !== 'all') orderConditions.push(eq(orders.paymentStatus, filters.paymentStatus));
  if (filters.paymentMethod && filters.paymentMethod !== 'all') {
    orderConditions.push(ciLike(orders.paymentMethodSummary, `%${filters.paymentMethod}%`));
  }

  const rawOrders = await db
    .select({
      id: orders.id,
      orderNumber: orders.orderNumber,
      invoiceNumber: orders.invoiceNumber,
      customerId: orders.customerId,
      customerName: sql<string>`coalesce(${orders.customerNameSnapshot}, ${customers.name}, 'Walk-in Customer')`,
      sellerId: orders.sellerId,
      sellerName: users.fullName,
      subtotalPaisa: orders.subtotalPaisa,
      discountPaisa: orders.discountPaisa,
      extraChargesPaisa: orders.extraChargesPaisa,
      grandTotalPaisa: orders.grandTotalPaisa,
      paidAmountPaisa: orders.paidAmountPaisa,
      returnedAmountPaisa: orders.returnedAmountPaisa,
      paymentStatus: orders.paymentStatus,
      paymentMethodSummary: orders.paymentMethodSummary,
      returnStatus: orders.returnStatus,
      orderStatus: orders.orderStatus,
      soldAt: orders.soldAt,
      createdAt: orders.createdAt,
    })
    .from(orders)
    .innerJoin(users, eq(orders.sellerId, users.id))
    .leftJoin(customers, eq(orders.customerId, customers.id))
    .where(and(...orderConditions))
    .orderBy(desc(orders.soldAt), desc(orders.id));

  const orderIds = rawOrders.map((o) => o.id);
  const rawItems =
    orderIds.length > 0
      ? await db.select().from(orderItems).where(inArray(orderItems.orderId, orderIds))
      : [];

  // Category / Product filter across orders
  let matchingOrderIdsByCatalog: Set<number> | null = null;
  if (filters.categoryId || filters.productId) {
    matchingOrderIdsByCatalog = new Set<number>();
    for (const item of rawItems) {
      if (filters.categoryId && item.categoryIdSnapshot !== filters.categoryId) continue;
      if (filters.productId && item.productId !== filters.productId) continue;
      matchingOrderIdsByCatalog.add(item.orderId);
    }
  }

  const filteredOrders = rawOrders.filter((o) => {
    if (matchingOrderIdsByCatalog && !matchingOrderIdsByCatalog.has(o.id)) return false;
    if (search) {
      const hay = `${o.orderNumber} ${o.invoiceNumber} ${o.customerName} ${o.sellerName} ${o.paymentMethodSummary || ''}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  const filteredOrderIdSet = new Set(filteredOrders.map((o) => o.id));
  const filteredItems = rawItems.filter((i) => {
    if (!filteredOrderIdSet.has(i.orderId)) return false;
    if (filters.categoryId && i.categoryIdSnapshot !== filters.categoryId) return false;
    if (filters.productId && i.productId !== filters.productId) return false;
    return true;
  });

  const returnConds = [gte(returns.createdAt, bounds.start), lte(returns.createdAt, bounds.end)];
  if (sellerFilter) returnConds.push(eq(returns.sellerId, sellerFilter));
  if (filters.customerId) returnConds.push(eq(returns.customerId, filters.customerId));

  const periodReturnsByDate = await db
    .select({
      id: returns.id,
      orderId: returns.orderId,
      sellerId: returns.sellerId,
      sellerName: users.fullName,
      totalRefundPaisa: returns.totalRefundPaisa,
      refundedAmountPaisa: returns.refundedAmountPaisa,
      createdAt: returns.createdAt,
    })
    .from(returns)
    .innerJoin(users, eq(returns.sellerId, users.id))
    .where(and(...returnConds));

  const paymentConds = [gte(payments.receivedAt, bounds.start), lte(payments.receivedAt, bounds.end)];
  if (sellerFilter) paymentConds.push(eq(payments.sellerId, sellerFilter));
  if (filters.paymentMethod && filters.paymentMethod !== 'all') {
    paymentConds.push(ciLike(payments.paymentMethod, filters.paymentMethod));
  }
  const periodPayments = await db.select().from(payments).where(and(...paymentConds));

  const isCancelledQuery = filters.orderStatus === 'cancelled';
  const grossSalesPaisa = isCancelledQuery
    ? 0
    : filteredOrders.reduce((s, o) => s + o.grandTotalPaisa, 0);
  const discountsPaisa = isCancelledQuery
    ? 0
    : filteredOrders.reduce((s, o) => s + o.discountPaisa, 0);

  const returnsPaisa = isCancelledQuery
    ? 0
    : filters.viewMode === 'original_order'
    ? filteredOrders.reduce((s, o) => s + o.returnedAmountPaisa, 0)
    : periodReturnsByDate.reduce((s, r) => s + r.totalRefundPaisa, 0);

  const returnedOrderCount = isCancelledQuery
    ? 0
    : filters.viewMode === 'original_order'
    ? filteredOrders.filter((o) => o.returnStatus !== 'none').length
    : new Set(periodReturnsByDate.map((r) => r.orderId)).size;

  const netSalesPaisa = grossSalesPaisa - returnsPaisa;
  const unitsSold = isCancelledQuery ? 0 : filteredItems.reduce((s, i) => s + i.quantity, 0);
  const distinctProductsSold = isCancelledQuery ? 0 : new Set(filteredItems.map((i) => i.productId)).size;
  const averageOrderValuePaisa =
    !isCancelledQuery && filteredOrders.length > 0
      ? Math.round(grossSalesPaisa / filteredOrders.length)
      : 0;

  let collectedPaisa = 0;
  let outstandingPaisa = 0;
  const ordersWithBalances = filteredOrders.map((o) => {
    const netOrderPaisa = o.orderStatus === 'cancelled' ? 0 : Math.max(0, o.grandTotalPaisa - o.returnedAmountPaisa);
    const balanceDuePaisa =
      o.orderStatus === 'cancelled' ? 0 : Math.max(0, netOrderPaisa - o.paidAmountPaisa);
    if (o.orderStatus !== 'cancelled') {
      collectedPaisa += Math.min(netOrderPaisa, o.paidAmountPaisa);
      outstandingPaisa += balanceDuePaisa;
    }
    return {
      ...o,
      netOrderPaisa,
      balanceDuePaisa,
    };
  });

  // Payment breakdown
  const paymentMethodMap = new Map<string, { method: string; collectedPaisa: number; refundedPaisa: number; txCount: number }>();
  for (const p of periodPayments) {
    const entry = paymentMethodMap.get(p.paymentMethod) || {
      method: p.paymentMethod,
      collectedPaisa: 0,
      refundedPaisa: 0,
      txCount: 0,
    };
    entry.txCount += 1;
    if (p.transactionType === 'sale_payment' || p.transactionType === 'partial_payment') {
      entry.collectedPaisa += p.amountPaisa;
    } else if (p.transactionType === 'payment_reversal') {
      entry.collectedPaisa = Math.max(0, entry.collectedPaisa - p.amountPaisa);
    } else if (p.transactionType === 'refund' || p.transactionType === 'store_credit') {
      entry.refundedPaisa += p.amountPaisa;
    }
    paymentMethodMap.set(p.paymentMethod, entry);
  }

  // Seller breakdown (preserving original sale seller attribution cleanly)
  const sellerMap = new Map<
    number,
    {
      sellerId: number;
      sellerName: string;
      orderCount: number;
      grossSalesPaisa: number;
      returnsCount: number;
      returnsPaisa: number;
      netSalesPaisa: number;
    }
  >();
  for (const o of ordersWithBalances) {
    if (o.orderStatus === 'cancelled') continue;
    const s = sellerMap.get(o.sellerId) || {
      sellerId: o.sellerId,
      sellerName: o.sellerName,
      orderCount: 0,
      grossSalesPaisa: 0,
      returnsCount: 0,
      returnsPaisa: 0,
      netSalesPaisa: 0,
    };
    s.orderCount += 1;
    s.grossSalesPaisa += o.grandTotalPaisa;
    if (filters.viewMode === 'original_order' && o.returnedAmountPaisa > 0) {
      s.returnsCount += 1;
      s.returnsPaisa += o.returnedAmountPaisa;
    }
    sellerMap.set(o.sellerId, s);
  }
  if (filters.viewMode === 'transaction_date' && !isCancelledQuery) {
    for (const r of periodReturnsByDate) {
      const s = sellerMap.get(r.sellerId) || {
        sellerId: r.sellerId,
        sellerName: r.sellerName,
        orderCount: 0,
        grossSalesPaisa: 0,
        returnsCount: 0,
        returnsPaisa: 0,
        netSalesPaisa: 0,
      };
      s.returnsCount += 1;
      s.returnsPaisa += r.totalRefundPaisa;
      sellerMap.set(r.sellerId, s);
    }
  }
  for (const s of sellerMap.values()) {
    s.netSalesPaisa = s.grossSalesPaisa - s.returnsPaisa;
  }

  // Trend series
  const trendMap = new Map<
    string,
    { period: string; orderCount: number; grossSalesPaisa: number; returnsPaisa: number; netSalesPaisa: number }
  >();
  for (const o of ordersWithBalances) {
    if (o.orderStatus === 'cancelled') continue;
    const key = getBucketKey(toDateValue(o.soldAt), filters.granularity);
    const cur = trendMap.get(key) || {
      period: key,
      orderCount: 0,
      grossSalesPaisa: 0,
      returnsPaisa: 0,
      netSalesPaisa: 0,
    };
    cur.orderCount += 1;
    cur.grossSalesPaisa += o.grandTotalPaisa;
    if (filters.viewMode === 'original_order') cur.returnsPaisa += o.returnedAmountPaisa;
    trendMap.set(key, cur);
  }
  if (filters.viewMode === 'transaction_date' && !isCancelledQuery) {
    for (const r of periodReturnsByDate) {
      const key = getBucketKey(toDateValue(r.createdAt), filters.granularity);
      const cur = trendMap.get(key) || {
        period: key,
        orderCount: 0,
        grossSalesPaisa: 0,
        returnsPaisa: 0,
        netSalesPaisa: 0,
      };
      cur.returnsPaisa += r.totalRefundPaisa;
      trendMap.set(key, cur);
    }
  }
  const trends = Array.from(trendMap.values())
    .sort((a, b) => a.period.localeCompare(b.period))
    .map((t) => ({ ...t, netSalesPaisa: t.grossSalesPaisa - t.returnsPaisa }));

  const sortMult = filters.sortDir === 'asc' ? 1 : -1;
  ordersWithBalances.sort((a, b) => {
    if (filters.sortBy === 'grandTotalPaisa') return (a.grandTotalPaisa - b.grandTotalPaisa) * sortMult;
    if (filters.sortBy === 'netOrderPaisa') return (a.netOrderPaisa - b.netOrderPaisa) * sortMult;
    if (filters.sortBy === 'invoiceNumber') return a.invoiceNumber.localeCompare(b.invoiceNumber) * sortMult;
    return (toDateValue(a.soldAt).getTime() - toDateValue(b.soldAt).getTime()) * sortMult;
  });

  const paged = options.paginationDisabled
    ? {
        rows: ordersWithBalances,
        pagination: {
          total: ordersWithBalances.length,
          page: 1,
          pageSize: Math.max(1, ordersWithBalances.length),
          totalPages: 1,
        },
      }
    : paginateArray(ordersWithBalances, filters.page, filters.pageSize);

  return {
    meta: buildMeta(
      'sales',
      'Sales Report',
      filters,
      options.sellerScopeId ? 'seller_scoped' : 'owner',
      [
        isCancelledQuery
          ? 'Showing cancelled orders only; cancelled orders are excluded from revenue totals.'
          : 'Cancelled orders are strictly excluded from gross and net sales totals.',
        `Returns view mode: ${filters.viewMode === 'original_order' ? 'Matched to original order date' : 'Recognized on return transaction date (PKT)'}.`,
      ]
    ),
    range: {
      label: bounds.label,
      start: bounds.start.toISOString(),
      end: bounds.end.toISOString(),
      viewMode: filters.viewMode,
    },
    summary: {
      grossSalesPaisa,
      returnsPaisa,
      netSalesPaisa,
      orderCount: isCancelledQuery ? 0 : ordersWithBalances.length,
      cancelledOrdersCount: isCancelledQuery ? ordersWithBalances.length : 0,
      returnedOrderCount,
      distinctProductsSold,
      unitsSold,
      averageOrderValuePaisa,
      discountsPaisa,
      collectedPaisa,
      outstandingPaisa,
    },
    paymentBreakdown: Array.from(paymentMethodMap.values()),
    sellerBreakdown: Array.from(sellerMap.values()),
    trends,
    orders: paged.rows,
    pagination: paged.pagination,
  };
}

// ============================================================================
// 2. RETURNS REPORT & REFUNDS REPORT (Strictly Separated)
// ============================================================================
export async function getReturnsReportData(
  filters: ReportFilterInput,
  options: { sellerScopeId?: number | null; paginationDisabled?: boolean } = {}
) {
  const db = getRuntimeDb();
  const { returns, orders, users, customers, returnItems } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const sellerFilter = options.sellerScopeId || filters.sellerId || null;
  const search = normalizeSearch(filters.q);

  const conds = [gte(returns.createdAt, bounds.start), lte(returns.createdAt, bounds.end)];
  if (sellerFilter) {
    conds.push(or(eq(returns.sellerId, sellerFilter), eq(orders.sellerId, sellerFilter))!);
  }
  if (filters.customerId) conds.push(eq(returns.customerId, filters.customerId));
  if (filters.returnStatus !== 'all') {
    if (filters.returnStatus === 'unrefunded') {
      conds.push(sql`(${returns.totalRefundPaisa} - ${returns.refundedAmountPaisa}) > 0`);
    } else if (filters.returnStatus === 'completed') {
      conds.push(eq(returns.refundStatus, 'refunded'));
    } else if (filters.returnStatus === 'store_credit') {
      conds.push(eq(returns.refundMethod, 'store_credit'));
    } else if (filters.returnStatus === 'pending') {
      conds.push(inArray(returns.refundStatus, ['pending', 'partial']));
    }
  }

  const allUsers = await db.select({ id: users.id, fullName: users.fullName }).from(users);
  const userMap = new Map(allUsers.map((u) => [u.id, u.fullName]));

  const rawReturns = await db
    .select({
      id: returns.id,
      returnNumber: returns.returnNumber,
      orderId: returns.orderId,
      orderNumber: orders.orderNumber,
      invoiceNumber: returns.invoiceNumber,
      originalSellerId: orders.sellerId,
      processedBySellerId: returns.sellerId,
      customerId: returns.customerId,
      customerName: sql<string>`coalesce(${customers.name}, ${orders.customerNameSnapshot}, 'Walk-in Customer')`,
      reason: returns.reason,
      reasonNote: returns.reasonNote,
      refundMethod: returns.refundMethod,
      refundStatus: returns.refundStatus,
      totalRefundPaisa: returns.totalRefundPaisa,
      refundedAmountPaisa: returns.refundedAmountPaisa,
      flaggedForReview: returns.flaggedForReview,
      createdAt: returns.createdAt,
    })
    .from(returns)
    .innerJoin(orders, eq(returns.orderId, orders.id))
    .leftJoin(customers, eq(returns.customerId, customers.id))
    .where(and(...conds))
    .orderBy(desc(returns.createdAt), desc(returns.id));

  const retIds = rawReturns.map((r) => r.id);
  const rItems =
    retIds.length > 0
      ? await db.select().from(returnItems).where(inArray(returnItems.returnId, retIds))
      : [];

  const itemsByReturn = new Map<number, typeof rItems>();
  for (const ri of rItems) {
    const arr = itemsByReturn.get(ri.returnId) || [];
    arr.push(ri);
    itemsByReturn.set(ri.returnId, arr);
  }

  const filtered = rawReturns
    .map((r) => {
      const items = itemsByReturn.get(r.id) || [];
      const qtyTotal = items.reduce((s, i) => s + i.quantity, 0);
      const restockQty = items.filter((i) => i.disposition === 'restock').reduce((s, i) => s + i.quantity, 0);
      const damagedQty = items.filter((i) => i.disposition === 'damaged').reduce((s, i) => s + i.quantity, 0);
      const expiredQty = items.filter((i) => i.disposition === 'expired').reduce((s, i) => s + i.quantity, 0);
      const costImpactPaisa = items.reduce((s, i) => s + i.quantity * i.unitPurchaseCostPaisa, 0);
      return {
        ...r,
        originalSellerName: userMap.get(r.originalSellerId) || 'Staff',
        processedByName: userMap.get(r.processedBySellerId) || 'Staff',
        remainingLiabilityPaisa: Math.max(0, r.totalRefundPaisa - r.refundedAmountPaisa),
        itemCount: items.length,
        totalUnitsReturned: qtyTotal,
        restockQty,
        damagedQty,
        expiredQty,
        costImpactPaisa,
      };
    })
    .filter((r) => {
      if (filters.productId) {
        const items = itemsByReturn.get(r.id) || [];
        if (!items.some((i) => i.productId === filters.productId)) return false;
      }
      if (search) {
        const hay = `${r.returnNumber} ${r.orderNumber} ${r.invoiceNumber} ${r.customerName} ${r.reason} ${r.processedByName} ${r.originalSellerName}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

  const reasonMap = new Map<string, { reason: string; count: number; amountPaisa: number }>();
  const dispositionTotals = { restock: 0, damaged: 0, expired: 0 };

  for (const r of filtered) {
    const re = reasonMap.get(r.reason) || { reason: r.reason, count: 0, amountPaisa: 0 };
    re.count += 1;
    re.amountPaisa += r.totalRefundPaisa;
    reasonMap.set(r.reason, re);
    dispositionTotals.restock += r.restockQty;
    dispositionTotals.damaged += r.damagedQty;
    dispositionTotals.expired += r.expiredQty;
  }

  const totalReturnValuePaisa = filtered.reduce((s, r) => s + r.totalRefundPaisa, 0);
  const refundedAgainstReturnsPaisa = filtered.reduce((s, r) => s + r.refundedAmountPaisa, 0);
  const pendingLiabilityPaisa = filtered.reduce((s, r) => s + r.remainingLiabilityPaisa, 0);

  const paged = options.paginationDisabled
    ? {
        rows: filtered,
        pagination: { total: filtered.length, page: 1, pageSize: Math.max(1, filtered.length), totalPages: 1 },
      }
    : paginateArray(filtered, filters.page, filters.pageSize);

  return {
    meta: buildMeta(
      'returns',
      'Customer Returns Report',
      filters,
      options.sellerScopeId ? 'seller_scoped' : 'owner',
      [
        'Return creation value is tracked separately from actual cash/bank/store-credit refund payouts.',
        'Original Sale Seller and Return Processing Staff are tracked independently.',
      ]
    ),
    summary: {
      returnCount: filtered.length,
      totalUnitsReturned: filtered.reduce((s, r) => s + r.totalUnitsReturned, 0),
      totalReturnValuePaisa,
      refundedAgainstReturnsPaisa,
      pendingLiabilityPaisa,
      flaggedCount: filtered.filter((r) => r.flaggedForReview).length,
      dispositionTotals,
    },
    reasonBreakdown: Array.from(reasonMap.values()).sort((a, b) => b.amountPaisa - a.amountPaisa),
    returns: paged.rows.map((row) =>
      options.sellerScopeId
        ? {
            ...row,
            costImpactPaisa: undefined,
          }
        : row
    ),
    pagination: paged.pagination,
  };
}

export async function getRefundsReportData(
  filters: ReportFilterInput,
  options: { sellerScopeId?: number | null; paginationDisabled?: boolean } = {}
) {
  const db = getRuntimeDb();
  const { refunds, returns, orders, customers, users } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const sellerFilter = options.sellerScopeId || filters.sellerId || null;
  const search = normalizeSearch(filters.q);

  const conds = [gte(refunds.refundedAt, bounds.start), lte(refunds.refundedAt, bounds.end)];
  if (sellerFilter) conds.push(eq(refunds.processedByUserId, sellerFilter));
  if (filters.customerId) conds.push(eq(refunds.customerId, filters.customerId));
  if (filters.paymentMethod && filters.paymentMethod !== 'all') {
    conds.push(ciLike(refunds.refundMethod, filters.paymentMethod));
  }
  if (filters.refundStatus !== 'all') {
    conds.push(eq(refunds.status, filters.refundStatus));
  }

  const [refundRows, pendingReturnsRes] = await Promise.all([
    db
      .select({
        id: refunds.id,
        refundNumber: refunds.refundNumber,
        returnId: refunds.returnId,
        returnNumber: returns.returnNumber,
        orderId: refunds.orderId,
        invoiceNumber: orders.invoiceNumber,
        customerId: refunds.customerId,
        customerName: sql<string>`coalesce(${customers.name}, 'Walk-in Customer')`,
        amountPaisa: refunds.amountPaisa,
        refundMethod: refunds.refundMethod,
        status: refunds.status,
        referenceNumber: refunds.referenceNumber,
        processedByUserId: refunds.processedByUserId,
        processedByName: users.fullName,
        notes: refunds.notes,
        refundedAt: refunds.refundedAt,
      })
      .from(refunds)
      .innerJoin(returns, eq(refunds.returnId, returns.id))
      .innerJoin(orders, eq(refunds.orderId, orders.id))
      .leftJoin(customers, eq(refunds.customerId, customers.id))
      .innerJoin(users, eq(refunds.processedByUserId, users.id))
      .where(and(...conds))
      .orderBy(desc(refunds.refundedAt), desc(refunds.id)),
    db
      .select({
        pendingCount: sqlCountFilterInt(sql`(${returns.totalRefundPaisa} - ${returns.refundedAmountPaisa}) > 0`),
        pendingLiabilityPaisa: sqlCastInt(
          sql`coalesce(sum(${sqlGreatestZero(sql`${returns.totalRefundPaisa} - ${returns.refundedAmountPaisa}`)}), 0)`
        ),
      })
      .from(returns)
      .where(
        and(
          gte(returns.createdAt, bounds.start),
          lte(returns.createdAt, bounds.end),
          sellerFilter ? eq(returns.sellerId, sellerFilter) : undefined
        )
      ),
  ]);

  const filtered = refundRows.filter((rf) => {
    if (!search) return true;
    const hay = `${rf.refundNumber} ${rf.returnNumber} ${rf.invoiceNumber} ${rf.customerName} ${rf.refundMethod} ${rf.processedByName} ${rf.referenceNumber || ''}`.toLowerCase();
    return hay.includes(search);
  });

  const methodMap = new Map<string, { method: string; count: number; amountPaisa: number }>();
  let totalRefundsPaidPaisa = 0;
  let cashBankOutflowPaisa = 0;
  let storeCreditIssuedPaisa = 0;

  for (const rf of filtered) {
    if (rf.status === 'voided') continue;
    totalRefundsPaidPaisa += rf.amountPaisa;
    if (rf.refundMethod === 'store_credit' || rf.refundMethod === 'balance_adjustment') {
      if (rf.refundMethod === 'store_credit') storeCreditIssuedPaisa += rf.amountPaisa;
    } else {
      cashBankOutflowPaisa += rf.amountPaisa;
    }
    const cur = methodMap.get(rf.refundMethod) || { method: rf.refundMethod, count: 0, amountPaisa: 0 };
    cur.count += 1;
    cur.amountPaisa += rf.amountPaisa;
    methodMap.set(rf.refundMethod, cur);
  }

  const paged = options.paginationDisabled
    ? {
        rows: filtered,
        pagination: { total: filtered.length, page: 1, pageSize: Math.max(1, filtered.length), totalPages: 1 },
      }
    : paginateArray(filtered, filters.page, filters.pageSize);

  return {
    meta: buildMeta(
      'refunds',
      'Refund Disbursements Report',
      filters,
      options.sellerScopeId ? 'seller_scoped' : 'owner',
      [
        'Shows settled refund payouts recorded in the refunds ledger; unpaid pending return liabilities are shown separately.',
      ]
    ),
    summary: {
      refundCount: filtered.length,
      totalRefundsPaidPaisa,
      cashBankOutflowPaisa,
      storeCreditIssuedPaisa,
      pendingUnrefundedReturnsCount: Number(pendingReturnsRes[0]?.pendingCount || 0),
      pendingReturnLiabilityPaisa: Number(pendingReturnsRes[0]?.pendingLiabilityPaisa || 0),
    },
    methodBreakdown: Array.from(methodMap.values()).sort((a, b) => b.amountPaisa - a.amountPaisa),
    refunds: paged.rows,
    pagination: paged.pagination,
  };
}

// ============================================================================
// 3. PROFIT & LOSS REPORT (Wraps Phase 9 accounting engine + legacy fields)
// ============================================================================
export async function getProfitLossReportData(filters: ReportFilterInput) {
  const pl = await getFinancialProfitAndLoss({
    preset: filters.preset,
    start: filters.start,
    end: filters.end,
  });

  // Also return legacy keys expected by older /api/reports/profit-loss consumers
  return {
    meta: buildMeta('profit-loss', 'Profit & Loss Statement', filters, 'owner', [
      pl.accountingBasis.cogsMethod,
      pl.accountingBasis.inventoryPurchasesNote,
      pl.accountingBasis.netProfitCaveat,
    ]),
    range: pl.range,
    costingMethod: pl.accountingBasis.cogsMethod,
    accountingBasis: pl.accountingBasis,
    statement: {
      ...pl.statement,
      grossSalesPaisa: pl.statement.invoicedGrossSalesPaisa,
      totalDiscountsPaisa: pl.statement.salesDiscountsPaisa,
      returnsPaisa: pl.statement.salesReturnsPaisa,
      netRevenuePaisa: pl.statement.netSalesRevenuePaisa,
      damagedReturnCostLossPaisa: pl.statement.damagedExpiredReturnCostPaisa,
      retainedCogsPaisa: pl.statement.netCogsPaisa,
    },
    expenseBreakdown: pl.expenseBreakdown.map((e) => ({
      ...e,
      category: e.categoryName,
    })),
  };
}

// ============================================================================
// 4. INVENTORY STOCK, MOVEMENTS & EXPIRY REPORTS
// ============================================================================
export async function getInventoryStockReportData(
  filters: ReportFilterInput,
  options: { paginationDisabled?: boolean } = {}
) {
  const db = getRuntimeDb();
  const { products, categories, inventoryBalances, inventoryBatches } = getRuntimeTables();
  await ensureLegacyStockBatches();
  const todayYmd = todayKarachiYmd();
  const plus30Ymd = shiftKarachiDays(todayYmd, 30);
  const [rows, breakdownMap, expiring30Rows] = await Promise.all([
    db
      .select({
        id: products.id,
        sku: products.sku,
        name: products.name,
        brand: products.brand,
        categoryId: products.categoryId,
        categoryName: categories.name,
        unit: products.unit,
        currentQty: sql<number>`coalesce(${inventoryBalances.quantityOnHand}, ${products.currentQty})`,
        minStockLevel: products.minStockLevel,
        targetStockLevel: products.targetStockLevel,
        purchasePricePaisa: sql<number>`coalesce(${inventoryBalances.weightedAverageCostPaisa}, ${products.purchasePricePaisa})`,
        sellingPricePaisa: products.sellingPricePaisa,
        status: products.status,
        expiryTrackingEnabled: products.expiryTrackingEnabled,
      })
      .from(products)
      .leftJoin(categories, eq(products.categoryId, categories.id))
      .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
      .orderBy(asc(products.name)),
    getProductStockBreakdownMap(),
    db
      .select({
        productId: inventoryBatches.productId,
        qty: sqlCastInt(sql`coalesce(sum(${inventoryBatches.remainingQuantity}), 0)`),
      })
      .from(inventoryBatches)
      .where(
        and(
          eq(inventoryBatches.status, 'active'),
          sql`${inventoryBatches.remainingQuantity} > 0`,
          sql`${inventoryBatches.expiryDate} IS NOT NULL`,
          sql`${inventoryBatches.expiryDate} >= ${todayYmd}`,
          sql`${inventoryBatches.expiryDate} <= ${plus30Ymd}`
        )
      )
      .groupBy(inventoryBatches.productId),
  ]);
  const expiring30Map = new Map(expiring30Rows.map((r) => [r.productId, Number(r.qty || 0)]));

  const search = normalizeSearch(filters.q);
  const active = rows.filter((p) => {
    if (p.status !== 'active') return false;
    if (filters.categoryId && p.categoryId !== filters.categoryId) return false;
    if (filters.productId && p.id !== filters.productId) return false;
    if (search) {
      const hay = `${p.sku} ${p.name} ${p.brand || ''} ${p.categoryName || ''}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  let totalUnits = 0;
  let saleableUnits = 0;
  let expiredUnits = 0;
  let quarantinedUnits = 0;
  let totalCostValuePaisa = 0;
  let totalRetailValuePaisa = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;

  const categoryValuationMap = new Map<
    string,
    { categoryName: string; productCount: number; totalUnits: number; costValuePaisa: number; retailValuePaisa: number }
  >();

  const enrichedItems = active.map((p) => {
    const bd = breakdownMap.get(p.id);
    const saleableQty = bd?.saleableQty ?? p.currentQty;
    const expiredQty = bd?.expiredOnHandQty ?? 0;
    const quarantinedQty = bd?.quarantinedQty ?? 0;
    const nearestExpiryDate = bd?.nearestExpiryDate ?? null;
    const expiringWithin30DaysQty = expiring30Map.get(p.id) ?? 0;
    const costVal = p.currentQty * p.purchasePricePaisa;
    const retailVal = p.currentQty * p.sellingPricePaisa;
    totalUnits += p.currentQty;
    saleableUnits += saleableQty;
    expiredUnits += expiredQty;
    quarantinedUnits += quarantinedQty;
    totalCostValuePaisa += costVal;
    totalRetailValuePaisa += retailVal;

    let stockState: 'out_of_stock' | 'low_stock' | 'healthy' = 'healthy';
    if (p.currentQty <= 0 || saleableQty <= 0) {
      outOfStockCount += 1;
      stockState = 'out_of_stock';
    } else if (saleableQty <= p.minStockLevel) {
      lowStockCount += 1;
      stockState = 'low_stock';
    }

    const catName = p.categoryName || 'Uncategorized';
    const cv = categoryValuationMap.get(catName) || {
      categoryName: catName,
      productCount: 0,
      totalUnits: 0,
      costValuePaisa: 0,
      retailValuePaisa: 0,
    };
    cv.productCount += 1;
    cv.totalUnits += p.currentQty;
    cv.costValuePaisa += costVal;
    cv.retailValuePaisa += retailVal;
    categoryValuationMap.set(catName, cv);

    return {
      ...p,
      saleableQty,
      expiredQty,
      quarantinedQty,
      nearestExpiryDate,
      expiringWithin30DaysQty,
      stockState,
      costValuePaisa: costVal,
      retailValuePaisa: retailVal,
      potentialMarginPaisa: retailVal - costVal,
    };
  });

  const sortMult = filters.sortDir === 'asc' ? 1 : -1;
  enrichedItems.sort((a, b) => {
    if (filters.sortBy === 'costValuePaisa') return (a.costValuePaisa - b.costValuePaisa) * sortMult;
    if (filters.sortBy === 'currentQty') return (a.currentQty - b.currentQty) * sortMult;
    if (filters.sortBy === 'retailValuePaisa') return (a.retailValuePaisa - b.retailValuePaisa) * sortMult;
    return a.name.localeCompare(b.name) * (filters.sortBy === 'name' ? sortMult : 1);
  });

  const paged = options.paginationDisabled
    ? {
        rows: enrichedItems,
        pagination: { total: enrichedItems.length, page: 1, pageSize: Math.max(1, enrichedItems.length), totalPages: 1 },
      }
    : paginateArray(enrichedItems, filters.page, filters.pageSize);

  return {
    meta: buildMeta('inventory', 'Inventory Stock & WAC Valuation Report', filters, 'owner', [
      'Stock valuation uses Weighted Average Cost (WAC) synchronized with inventory ledger movements.',
      'Saleable qty excludes expired and quarantined batches.',
    ]),
    summary: {
      activeProducts: active.length,
      totalUnits,
      saleableUnits,
      expiredUnits,
      quarantinedUnits,
      totalCostValuePaisa,
      totalRetailValuePaisa,
      potentialGrossProfitPaisa: totalRetailValuePaisa - totalCostValuePaisa,
      lowStockCount,
      outOfStockCount,
    },
    categoryValuation: Array.from(categoryValuationMap.values()).sort(
      (a, b) => b.costValuePaisa - a.costValuePaisa
    ),
    items: paged.rows,
    pagination: paged.pagination,
  };
}

export async function getInventoryMovementsReportData(
  filters: ReportFilterInput,
  options: { paginationDisabled?: boolean } = {}
) {
  const db = getRuntimeDb();
  const { inventoryMovements, products, categories, inventoryBatches, users } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const search = normalizeSearch(filters.q);

  const conds = [gte(inventoryMovements.createdAt, bounds.start), lte(inventoryMovements.createdAt, bounds.end)];
  if (filters.productId) conds.push(eq(inventoryMovements.productId, filters.productId));
  if (filters.categoryId) conds.push(eq(products.categoryId, filters.categoryId));
  if (filters.movementType !== 'all') conds.push(eq(inventoryMovements.movementType, filters.movementType));

  const rows = await db
    .select({
      id: inventoryMovements.id,
      productId: inventoryMovements.productId,
      sku: products.sku,
      productName: products.name,
      categoryName: categories.name,
      batchId: inventoryMovements.batchId,
      batchNumber: sql<string>`coalesce(${inventoryMovements.batchNumberSnapshot}, ${inventoryBatches.batchNumber})`,
      movementType: inventoryMovements.movementType,
      quantityChange: inventoryMovements.quantityChange,
      previousQty: inventoryMovements.previousQty,
      newQty: inventoryMovements.newQty,
      unitCostSnapshotPaisa: inventoryMovements.unitCostSnapshotPaisa,
      totalCostPaisa: inventoryMovements.totalCostPaisa,
      referenceType: inventoryMovements.referenceType,
      referenceId: inventoryMovements.referenceId,
      reason: inventoryMovements.reason,
      notes: inventoryMovements.notes,
      userName: users.fullName,
      createdAt: inventoryMovements.createdAt,
    })
    .from(inventoryMovements)
    .innerJoin(products, eq(inventoryMovements.productId, products.id))
    .leftJoin(categories, eq(products.categoryId, categories.id))
    .leftJoin(inventoryBatches, eq(inventoryMovements.batchId, inventoryBatches.id))
    .innerJoin(users, eq(inventoryMovements.userId, users.id))
    .where(and(...conds))
    .orderBy(desc(inventoryMovements.createdAt), desc(inventoryMovements.id));

  const filtered = rows.filter((m) => {
    if (!search) return true;
    const hay = `${m.sku} ${m.productName} ${m.batchNumber || ''} ${m.movementType} ${m.reason} ${m.userName}`.toLowerCase();
    return hay.includes(search);
  });

  let unitsIn = 0;
  let unitsOut = 0;
  let costInPaisa = 0;
  let costOutPaisa = 0;
  const byTypeMap = new Map<string, { movementType: string; count: number; netUnits: number; totalCostPaisa: number }>();

  for (const m of filtered) {
    if (m.quantityChange >= 0) {
      unitsIn += m.quantityChange;
      costInPaisa += m.totalCostPaisa;
    } else {
      unitsOut += Math.abs(m.quantityChange);
      costOutPaisa += m.totalCostPaisa;
    }
    const bt = byTypeMap.get(m.movementType) || {
      movementType: m.movementType,
      count: 0,
      netUnits: 0,
      totalCostPaisa: 0,
    };
    bt.count += 1;
    bt.netUnits += m.quantityChange;
    bt.totalCostPaisa += m.totalCostPaisa;
    byTypeMap.set(m.movementType, bt);
  }

  const paged = options.paginationDisabled
    ? {
        rows: filtered,
        pagination: { total: filtered.length, page: 1, pageSize: Math.max(1, filtered.length), totalPages: 1 },
      }
    : paginateArray(filtered, filters.page, filters.pageSize);

  return {
    meta: buildMeta('inventory-movements', 'Inventory Stock Movement Ledger', filters, 'owner', [
      'Immutable ledger of all stock increases and deductions with WAC unit cost snapshot.',
    ]),
    summary: {
      movementCount: filtered.length,
      unitsIn,
      unitsOut,
      netUnits: unitsIn - unitsOut,
      costInPaisa,
      costOutPaisa,
    },
    typeBreakdown: Array.from(byTypeMap.values()).sort((a, b) => b.count - a.count),
    movements: paged.rows,
    pagination: paged.pagination,
  };
}

export async function getExpiryReportData(
  filters: ReportFilterInput,
  options: { paginationDisabled?: boolean } = {}
) {
  const windowMap: Record<string, 'all' | 'expired' | '7' | '30' | '60' | '90' | 'missing'> = {
    all: 'all',
    expired: 'expired',
    '7d': '7',
    '30d': '30',
    '60d': '60',
    '90d': '90',
    missing: 'missing',
  };

  const data = await getExpirySummaryAndList({
    window: windowMap[filters.expiryWindow] || 'all',
    q: filters.q,
    categoryId: filters.categoryId,
    supplierId: filters.supplierId,
    status: 'all',
    page: options.paginationDisabled ? 1 : filters.page,
    pageSize: options.paginationDisabled ? 10000 : filters.pageSize,
  });

  return {
    meta: buildMeta('expiry', 'Batch & Expiry Monitoring Report', filters, 'owner', [
      `Evaluated against today in Asia/Karachi (${data.todayYmd}).`,
      'Expired or quarantined batches are blocked from normal FEFO POS sale allocation.',
    ]),
    todayYmd: data.todayYmd,
    summary: data.summary,
    items: data.items,
    pagination: data.pagination,
  };
}

// ============================================================================
// 5. PRODUCT PERFORMANCE REPORT (Includes 0-sale products + Owner margin)
// ============================================================================
export async function getProductPerformanceReportData(
  filters: ReportFilterInput,
  options: { sellerScopeId?: number | null; paginationDisabled?: boolean } = {}
) {
  const db = getRuntimeDb();
  const { products, categories, inventoryBalances, orderItems, orders, returnItems, returns } = getRuntimeTables();
  await ensureLegacyStockBatches();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const sellerFilter = options.sellerScopeId || filters.sellerId || null;
  const search = normalizeSearch(filters.q);

  const [allProducts, breakdownMap, soldRows, returnRows] = await Promise.all([
    db
      .select({
        id: products.id,
        sku: products.sku,
        name: products.name,
        brand: products.brand,
        categoryId: products.categoryId,
        categoryName: categories.name,
        unit: products.unit,
        sellingPricePaisa: products.sellingPricePaisa,
        purchasePricePaisa: sql<number>`coalesce(${inventoryBalances.weightedAverageCostPaisa}, ${products.purchasePricePaisa})`,
        currentQty: sql<number>`coalesce(${inventoryBalances.quantityOnHand}, ${products.currentQty})`,
        status: products.status,
      })
      .from(products)
      .leftJoin(categories, eq(products.categoryId, categories.id))
      .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
      .where(
        and(
          ne(products.status, 'archived'),
          filters.categoryId ? eq(products.categoryId, filters.categoryId) : undefined,
          filters.productId ? eq(products.id, filters.productId) : undefined
        )
      ),
    getProductStockBreakdownMap(),
    db
      .select({
        productId: orderItems.productId,
        unitsSold: sqlCastInt(sql`coalesce(sum(${orderItems.quantity}), 0)`),
        grossRevenuePaisa: sqlCastInt(sql`coalesce(sum(${orderItems.netLineTotalPaisa}), 0)`),
        discountsPaisa: sqlCastInt(sql`coalesce(sum(${orderItems.allocatedDiscountPaisa}), 0)`),
        grossCogsPaisa: sqlCastInt(sql`coalesce(sum(${orderItems.totalCostSnapshotPaisa}), 0)`),
        orderCount: sqlCastInt(sql`count(distinct ${orderItems.orderId})`),
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(
        and(
          ne(orders.orderStatus, 'cancelled'),
          gte(orders.soldAt, bounds.start),
          lte(orders.soldAt, bounds.end),
          sellerFilter ? eq(orders.sellerId, sellerFilter) : undefined
        )
      )
      .groupBy(orderItems.productId),
    db
      .select({
        productId: returnItems.productId,
        unitsReturned: sqlCastInt(sql`coalesce(sum(${returnItems.quantity}), 0)`),
        restockedUnits: sqlCastInt(
          sql`coalesce(sum(case when ${returnItems.disposition} = 'restock' then ${returnItems.quantity} else 0 end), 0)`
        ),
        returnsPaisa: sqlCastInt(sql`coalesce(sum(${returnItems.refundAmountPaisa}), 0)`),
        restockedCostPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${returnItems.disposition} = 'restock' then CAST(${returnItems.quantity} AS INTEGER) * CAST(${returnItems.unitPurchaseCostPaisa} AS INTEGER) else 0 end), 0)`
        ),
      })
      .from(returnItems)
      .innerJoin(returns, eq(returnItems.returnId, returns.id))
      .innerJoin(orders, eq(returns.orderId, orders.id))
      .where(
        and(
          ne(orders.orderStatus, 'cancelled'),
          gte(returns.createdAt, bounds.start),
          lte(returns.createdAt, bounds.end),
          sellerFilter ? eq(returns.sellerId, sellerFilter) : undefined
        )
      )
      .groupBy(returnItems.productId),
  ]);

  const soldMap = new Map(soldRows.map((s) => [s.productId, s]));
  const retMap = new Map(returnRows.map((r) => [r.productId, r]));

  const rows = allProducts
    .filter((p) => {
      if (!search) return true;
      const hay = `${p.sku} ${p.name} ${p.brand || ''} ${p.categoryName || ''}`.toLowerCase();
      return hay.includes(search);
    })
    .map((p) => {
      const s = soldMap.get(p.id);
      const r = retMap.get(p.id);
      const bd = breakdownMap.get(p.id);

      const unitsSold = Number(s?.unitsSold || 0);
      const unitsReturned = Number(r?.unitsReturned || 0);
      const netUnitsSold = unitsSold - unitsReturned;
      const grossRevenuePaisa = Number(s?.grossRevenuePaisa || 0);
      const returnsPaisa = Number(r?.returnsPaisa || 0);
      const netRevenuePaisa = grossRevenuePaisa - returnsPaisa;
      const grossCogsPaisa = Number(s?.grossCogsPaisa || 0);
      const retainedCogsPaisa = Math.max(0, grossCogsPaisa - Number(r?.restockedCostPaisa || 0));
      const grossProfitPaisa = netRevenuePaisa - retainedCogsPaisa;
      const marginPercent =
        netRevenuePaisa > 0 ? Math.round((grossProfitPaisa / netRevenuePaisa) * 1000) / 10 : null;
      const returnRatePercent =
        unitsSold > 0 ? Math.round((unitsReturned / unitsSold) * 1000) / 10 : 0;

      const base = {
        id: p.id,
        sku: p.sku,
        name: p.name,
        brand: p.brand,
        categoryId: p.categoryId,
        categoryName: p.categoryName || 'Uncategorized',
        unit: p.unit,
        sellingPricePaisa: p.sellingPricePaisa,
        currentQty: p.currentQty,
        saleableQty: bd?.saleableQty ?? p.currentQty,
        orderCount: Number(s?.orderCount || 0),
        unitsSold,
        unitsReturned,
        netUnitsSold,
        discountsPaisa: Number(s?.discountsPaisa || 0),
        grossRevenuePaisa,
        returnsPaisa,
        netRevenuePaisa,
        returnRatePercent,
      };

      if (options.sellerScopeId) {
        return base;
      }

      return {
        ...base,
        unitCostPaisa: p.purchasePricePaisa,
        retainedCogsPaisa,
        grossProfitPaisa,
        marginPercent,
      };
    });

  const sortBy = filters.sortBy || 'netRevenuePaisa';
  const mult = filters.sortDir === 'asc' ? 1 : -1;
  rows.sort((a, b) => {
    if (sortBy === 'lowest_sales') return a.netRevenuePaisa - b.netRevenuePaisa || a.unitsSold - b.unitsSold;
    if (sortBy === 'unitsSold') return (a.unitsSold - b.unitsSold) * mult;
    if (sortBy === 'unitsReturned') return (a.unitsReturned - b.unitsReturned) * mult;
    if (sortBy === 'grossProfitPaisa' && 'grossProfitPaisa' in a && 'grossProfitPaisa' in b) {
      return ((a.grossProfitPaisa as number) - (b.grossProfitPaisa as number)) * mult;
    }
    if (sortBy === 'name') return a.name.localeCompare(b.name) * mult;
    return (a.netRevenuePaisa - b.netRevenuePaisa) * mult;
  });

  const totalGrossRevenuePaisa = rows.reduce((s, r) => s + r.grossRevenuePaisa, 0);
  const totalReturnsPaisa = rows.reduce((s, r) => s + r.returnsPaisa, 0);
  const totalNetRevenuePaisa = rows.reduce((s, r) => s + r.netRevenuePaisa, 0);
  const totalCogsPaisa = options.sellerScopeId
    ? undefined
    : rows.reduce((s, r) => s + (('retainedCogsPaisa' in r ? (r.retainedCogsPaisa as number) : 0) || 0), 0);
  const totalProfitPaisa = options.sellerScopeId
    ? undefined
    : rows.reduce((s, r) => s + (('grossProfitPaisa' in r ? (r.grossProfitPaisa as number) : 0) || 0), 0);

  const paged = options.paginationDisabled
    ? {
        rows,
        pagination: { total: rows.length, page: 1, pageSize: Math.max(1, rows.length), totalPages: 1 },
      }
    : paginateArray(rows, filters.page, filters.pageSize);

  return {
    meta: buildMeta(
      'products',
      'Product Performance Report',
      filters,
      options.sellerScopeId ? 'seller_scoped' : 'owner',
      [
        'Includes all active products (even zero-sale / slow-moving items) for accurate merchandising decisions.',
        options.sellerScopeId
          ? 'Purchase cost, COGS, and gross profit are hidden for seller counter access.'
          : 'COGS & Gross Profit use historical sale cost snapshots minus restocked return cost reversals.',
      ]
    ),
    summary: {
      totalProducts: rows.length,
      productsWithSales: rows.filter((r) => r.unitsSold > 0).length,
      zeroSaleProducts: rows.filter((r) => r.unitsSold === 0).length,
      totalUnitsSold: rows.reduce((s, r) => s + r.unitsSold, 0),
      totalUnitsReturned: rows.reduce((s, r) => s + r.unitsReturned, 0),
      totalGrossRevenuePaisa,
      totalReturnsPaisa,
      totalNetRevenuePaisa,
      ...(totalCogsPaisa !== undefined ? { totalCogsPaisa } : {}),
      ...(totalProfitPaisa !== undefined ? { totalGrossProfitPaisa: totalProfitPaisa } : {}),
    },
    products: paged.rows,
    pagination: paged.pagination,
  };
}

// ============================================================================
// 6. CATEGORY PERFORMANCE REPORT (Owner only)
// ============================================================================
export async function getCategoryPerformanceReportData(filters: ReportFilterInput) {
  const productPerf = await getProductPerformanceReportData(
    { ...filters, page: 1, pageSize: 10000 },
    { paginationDisabled: true }
  );

  const catMap = new Map<
    string,
    {
      categoryId: number | null;
      categoryName: string;
      productCount: number;
      currentStockUnits: number;
      unitsSold: number;
      unitsReturned: number;
      netUnitsSold: number;
      discountsPaisa: number;
      grossRevenuePaisa: number;
      returnsPaisa: number;
      netRevenuePaisa: number;
      retainedCogsPaisa: number;
      grossProfitPaisa: number;
    }
  >();

  for (const p of productPerf.products) {
    const key = String(p.categoryId ?? 'uncat');
    const cur = catMap.get(key) || {
      categoryId: p.categoryId,
      categoryName: p.categoryName,
      productCount: 0,
      currentStockUnits: 0,
      unitsSold: 0,
      unitsReturned: 0,
      netUnitsSold: 0,
      discountsPaisa: 0,
      grossRevenuePaisa: 0,
      returnsPaisa: 0,
      netRevenuePaisa: 0,
      retainedCogsPaisa: 0,
      grossProfitPaisa: 0,
    };
    cur.productCount += 1;
    cur.currentStockUnits += p.currentQty;
    cur.unitsSold += p.unitsSold;
    cur.unitsReturned += p.unitsReturned;
    cur.netUnitsSold += p.netUnitsSold;
    cur.discountsPaisa += p.discountsPaisa;
    cur.grossRevenuePaisa += p.grossRevenuePaisa;
    cur.returnsPaisa += p.returnsPaisa;
    cur.netRevenuePaisa += p.netRevenuePaisa;
    cur.retainedCogsPaisa += ('retainedCogsPaisa' in p ? Number(p.retainedCogsPaisa || 0) : 0);
    cur.grossProfitPaisa += ('grossProfitPaisa' in p ? Number(p.grossProfitPaisa || 0) : 0);
    catMap.set(key, cur);
  }

  const totalNet = Math.max(0, Array.from(catMap.values()).reduce((s, c) => s + c.netRevenuePaisa, 0));

  const rows = Array.from(catMap.values())
    .map((c) => ({
      ...c,
      marginPercent:
        c.netRevenuePaisa > 0 ? Math.round((c.grossProfitPaisa / c.netRevenuePaisa) * 1000) / 10 : null,
      returnRatePercent:
        c.unitsSold > 0 ? Math.round((c.unitsReturned / c.unitsSold) * 1000) / 10 : 0,
      revenueSharePercent:
        totalNet > 0 ? Math.round((c.netRevenuePaisa / totalNet) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.netRevenuePaisa - a.netRevenuePaisa);

  return {
    meta: buildMeta('categories', 'Category Performance Report', filters, 'owner', [
      'Aggregated across active products with historical net sales, returns, and WAC COGS.',
    ]),
    summary: {
      categoryCount: rows.length,
      totalGrossRevenuePaisa: rows.reduce((s, c) => s + c.grossRevenuePaisa, 0),
      totalReturnsPaisa: rows.reduce((s, c) => s + c.returnsPaisa, 0),
      totalNetRevenuePaisa: totalNet,
      totalGrossProfitPaisa: rows.reduce((s, c) => s + c.grossProfitPaisa, 0),
    },
    categories: rows,
    pagination: { total: rows.length, page: 1, pageSize: Math.max(1, rows.length), totalPages: 1 },
  };
}

// ============================================================================
// 7. SELLER PERFORMANCE REPORT (Owner only — Original Seller vs Return Processor)
// ============================================================================
export async function getSellerPerformanceReportData(filters: ReportFilterInput) {
  const db = getRuntimeDb();
  const { users, orders, returns, refunds, payments } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const search = normalizeSearch(filters.q);

  const [allUsers, periodOrders, periodReturns, periodRefunds, periodPayments] = await Promise.all([
    db
      .select({
        id: users.id,
        fullName: users.fullName,
        username: users.username,
        role: users.role,
        isActive: users.isActive,
      })
      .from(users)
      .where(filters.sellerId ? eq(users.id, filters.sellerId) : undefined)
      .orderBy(asc(users.fullName)),
    db
      .select({
        id: orders.id,
        sellerId: orders.sellerId,
        grandTotalPaisa: orders.grandTotalPaisa,
        discountPaisa: orders.discountPaisa,
        paidAmountPaisa: orders.paidAmountPaisa,
        returnedAmountPaisa: orders.returnedAmountPaisa,
      })
      .from(orders)
      .where(
        and(
          ne(orders.orderStatus, 'cancelled'),
          gte(orders.soldAt, bounds.start),
          lte(orders.soldAt, bounds.end),
          filters.sellerId ? eq(orders.sellerId, filters.sellerId) : undefined
        )
      ),
    db
      .select({
        id: returns.id,
        orderId: returns.orderId,
        originalSellerId: orders.sellerId,
        processedBySellerId: returns.sellerId,
        totalRefundPaisa: returns.totalRefundPaisa,
      })
      .from(returns)
      .innerJoin(orders, eq(returns.orderId, orders.id))
      .where(and(gte(returns.createdAt, bounds.start), lte(returns.createdAt, bounds.end))),
    db
      .select({
        id: refunds.id,
        processedByUserId: refunds.processedByUserId,
        amountPaisa: refunds.amountPaisa,
        status: refunds.status,
      })
      .from(refunds)
      .where(
        and(
          gte(refunds.refundedAt, bounds.start),
          lte(refunds.refundedAt, bounds.end),
          ne(refunds.status, 'voided')
        )
      ),
    db
      .select({
        sellerId: payments.sellerId,
        transactionType: payments.transactionType,
        amountPaisa: payments.amountPaisa,
      })
      .from(payments)
      .where(and(gte(payments.receivedAt, bounds.start), lte(payments.receivedAt, bounds.end))),
  ]);

  const map = new Map<
    number,
    {
      sellerId: number;
      fullName: string;
      username: string;
      role: string;
      isActive: boolean;
      ordersCount: number;
      grossSalesPaisa: number;
      discountsGivenPaisa: number;
      originalOrderReturnsPaisa: number;
      netSalesAfterOrigReturnsPaisa: number;
      collectedOnPeriodOrdersPaisa: number;
      outstandingOnPeriodOrdersPaisa: number;
      paymentReceiptsCollectedPaisa: number;
      returnsProcessedCount: number;
      returnsProcessedPaisa: number;
      refundsDisbursedCount: number;
      refundsDisbursedPaisa: number;
    }
  >();

  for (const u of allUsers) {
    map.set(u.id, {
      sellerId: u.id,
      fullName: u.fullName,
      username: u.username,
      role: u.role,
      isActive: toBool(u.isActive),
      ordersCount: 0,
      grossSalesPaisa: 0,
      discountsGivenPaisa: 0,
      originalOrderReturnsPaisa: 0,
      netSalesAfterOrigReturnsPaisa: 0,
      collectedOnPeriodOrdersPaisa: 0,
      outstandingOnPeriodOrdersPaisa: 0,
      paymentReceiptsCollectedPaisa: 0,
      returnsProcessedCount: 0,
      returnsProcessedPaisa: 0,
      refundsDisbursedCount: 0,
      refundsDisbursedPaisa: 0,
    });
  }

  for (const o of periodOrders) {
    const cur = map.get(o.sellerId);
    if (!cur) continue;
    cur.ordersCount += 1;
    cur.grossSalesPaisa += o.grandTotalPaisa;
    cur.discountsGivenPaisa += o.discountPaisa;
    const netOrd = Math.max(0, o.grandTotalPaisa - o.returnedAmountPaisa);
    cur.collectedOnPeriodOrdersPaisa += Math.min(netOrd, o.paidAmountPaisa);
    cur.outstandingOnPeriodOrdersPaisa += Math.max(0, netOrd - o.paidAmountPaisa);
  }

  for (const r of periodReturns) {
    // Original sale seller attribution
    const orig = map.get(r.originalSellerId);
    if (orig) {
      orig.originalOrderReturnsPaisa += r.totalRefundPaisa;
    }
    // Counter processor attribution
    const proc = map.get(r.processedBySellerId);
    if (proc) {
      proc.returnsProcessedCount += 1;
      proc.returnsProcessedPaisa += r.totalRefundPaisa;
    }
  }

  for (const rf of periodRefunds) {
    const proc = map.get(rf.processedByUserId);
    if (proc) {
      proc.refundsDisbursedCount += 1;
      proc.refundsDisbursedPaisa += rf.amountPaisa;
    }
  }

  for (const p of periodPayments) {
    const cur = map.get(p.sellerId);
    if (!cur) continue;
    if (p.transactionType === 'sale_payment' || p.transactionType === 'partial_payment') {
      cur.paymentReceiptsCollectedPaisa += p.amountPaisa;
    } else if (p.transactionType === 'payment_reversal') {
      cur.paymentReceiptsCollectedPaisa = Math.max(0, cur.paymentReceiptsCollectedPaisa - p.amountPaisa);
    }
  }

  const rows = Array.from(map.values())
    .map((s) => {
      const netSalesAfterOrigReturnsPaisa = s.grossSalesPaisa - s.originalOrderReturnsPaisa;
      return {
        ...s,
        netSalesAfterOrigReturnsPaisa,
        averageOrderValuePaisa: s.ordersCount > 0 ? Math.round(s.grossSalesPaisa / s.ordersCount) : 0,
      };
    })
    .filter((s) => {
      if (!search) return true;
      return `${s.fullName} ${s.username} ${s.role}`.toLowerCase().includes(search);
    })
    .sort((a, b) => b.grossSalesPaisa - a.grossSalesPaisa || b.ordersCount - a.ordersCount);

  return {
    meta: buildMeta('sellers', 'Seller Performance Report', filters, 'owner', [
      'Original Order Returns reflects returns against sales originally made by that staff member.',
      'Returns Processed & Refunds Disbursed tracks counter activity executed by that staff member.',
    ]),
    summary: {
      staffCount: rows.length,
      totalOrders: rows.reduce((s, r) => s + r.ordersCount, 0),
      totalGrossSalesPaisa: rows.reduce((s, r) => s + r.grossSalesPaisa, 0),
      totalOriginalReturnsPaisa: rows.reduce((s, r) => s + r.originalOrderReturnsPaisa, 0),
      totalNetSalesPaisa: rows.reduce((s, r) => s + r.netSalesAfterOrigReturnsPaisa, 0),
      totalCollectedPaisa: rows.reduce((s, r) => s + r.paymentReceiptsCollectedPaisa, 0),
      totalReturnsProcessedPaisa: rows.reduce((s, r) => s + r.returnsProcessedPaisa, 0),
      totalRefundsDisbursedPaisa: rows.reduce((s, r) => s + r.refundsDisbursedPaisa, 0),
    },
    sellers: rows,
    pagination: { total: rows.length, page: 1, pageSize: Math.max(1, rows.length), totalPages: 1 },
  };
}

// ============================================================================
// 8. CUSTOMER REPORT (Reuses Customer CRM report engine)
// ============================================================================
export async function getCustomerReportData(
  filters: ReportFilterInput,
  options: { sellerScopeId?: number | null; paginationDisabled?: boolean } = {}
) {
  await ensureShopDefaults();
  const insights = await getCustomerReportsAndInsights({
    preset: filters.preset,
    start: filters.start,
    end: filters.end,
    customerId: filters.customerId,
    balanceStatus: filters.paymentStatus === 'unpaid' ? 'has_balance' : 'all',
  });

  const search = normalizeSearch(filters.q);
  const filtered = insights.customers.filter((c) => {
    if (!search) return true;
    const hay = `${c.customerCode || ''} ${c.name} ${c.phone || ''} ${c.city || ''}`.toLowerCase();
    return hay.includes(search);
  });

  const sortMult = filters.sortDir === 'asc' ? 1 : -1;
  filtered.sort((a, b) => {
    if (filters.sortBy === 'outstandingBalancePaisa') return (a.outstandingBalancePaisa - b.outstandingBalancePaisa) * sortMult;
    if (filters.sortBy === 'lifetimeNetPurchasesPaisa') return (a.lifetimeNetPurchasesPaisa - b.lifetimeNetPurchasesPaisa) * sortMult;
    if (filters.sortBy === 'periodOrderCount') return (a.periodOrderCount - b.periodOrderCount) * sortMult;
    return (a.periodNetPurchasesPaisa - b.periodNetPurchasesPaisa) * sortMult;
  });

  const paged = options.paginationDisabled
    ? {
        rows: filtered,
        pagination: { total: filtered.length, page: 1, pageSize: Math.max(1, filtered.length), totalPages: 1 },
      }
    : paginateArray(filtered, filters.page, filters.pageSize);

  return {
    meta: buildMeta(
      'customers',
      'Customer Performance & Balances Report',
      filters,
      options.sellerScopeId ? 'seller_scoped' : 'owner',
      [insights.inactiveRuleDescription]
    ),
    summary: insights.summary,
    topBuyers: insights.highestPurchasingCustomers.slice(0, 10),
    customersWithBalances: insights.customersWithBalances.slice(0, 20),
    frequentReturners: insights.frequentReturnsCustomers.slice(0, 10),
    dormantCustomers: insights.dormantCustomers.slice(0, 15),
    customers: paged.rows,
    pagination: paged.pagination,
  };
}

// ============================================================================
// 9. SUPPLIER REPORT & PURCHASES REPORT (Owner only)
// ============================================================================
export async function getSupplierReportData(
  filters: ReportFilterInput,
  options: { paginationDisabled?: boolean } = {}
) {
  const data = await getSupplierReports({
    preset: filters.preset,
    start: filters.start,
    end: filters.end,
    supplierId: filters.supplierId,
    purchaseStatus: filters.purchaseStatus,
    balanceStatus: filters.paymentStatus === 'unpaid' ? 'has_balance' : 'all',
  });

  const search = normalizeSearch(filters.q);
  const filtered = data.suppliers.filter((s) => {
    if (!search) return true;
    const hay = `${s.supplierCode || ''} ${s.name} ${s.contactPerson || ''} ${s.phone || ''} ${s.city || ''}`.toLowerCase();
    return hay.includes(search);
  });

  const paged = options.paginationDisabled
    ? {
        rows: filtered,
        pagination: { total: filtered.length, page: 1, pageSize: Math.max(1, filtered.length), totalPages: 1 },
      }
    : paginateArray(filtered, filters.page, filters.pageSize);

  return {
    meta: buildMeta('suppliers', 'Supplier Performance & Payables Report', filters, 'owner', [
      'Outstanding payables include received stock purchase bills minus settled supplier payments.',
    ]),
    summary: data.summary,
    topSuppliers: data.topSuppliersByVolume.slice(0, 10),
    outstandingPayables: data.outstandingPayables,
    suppliers: paged.rows,
    pagination: paged.pagination,
  };
}

export async function getPurchaseReportData(
  filters: ReportFilterInput,
  options: { paginationDisabled?: boolean } = {}
) {
  const db = getRuntimeDb();
  const { stockPurchases, suppliers, users, stockPurchaseItems } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const search = normalizeSearch(filters.q);

  const conds = [gte(stockPurchases.purchaseDate, bounds.start), lte(stockPurchases.purchaseDate, bounds.end)];
  if (filters.supplierId) conds.push(eq(stockPurchases.supplierId, filters.supplierId));
  if (filters.purchaseStatus !== 'all') {
    conds.push(eq(stockPurchases.purchaseStatus, filters.purchaseStatus));
  } else {
    conds.push(ne(stockPurchases.purchaseStatus, 'cancelled'));
  }
  if (filters.paymentStatus !== 'all') conds.push(eq(stockPurchases.paymentStatus, filters.paymentStatus));

  const [purchaseRows, itemAggRows] = await Promise.all([
    db
      .select({
        id: stockPurchases.id,
        purchaseNumber: stockPurchases.purchaseNumber,
        supplierId: stockPurchases.supplierId,
        supplierName: sql<string>`coalesce(${suppliers.name}, ${stockPurchases.supplierName}, 'Unspecified Supplier')`,
        supplierInvoiceNumber: stockPurchases.supplierInvoiceNumber,
        purchaseDate: stockPurchases.purchaseDate,
        receivedAt: stockPurchases.receivedAt,
        subtotalPaisa: stockPurchases.subtotalPaisa,
        discountAmountPaisa: stockPurchases.discountAmountPaisa,
        additionalExpensesPaisa: stockPurchases.additionalExpensesPaisa,
        totalAmountPaisa: stockPurchases.totalAmountPaisa,
        paidAmountPaisa: stockPurchases.paidAmountPaisa,
        paymentStatus: stockPurchases.paymentStatus,
        purchaseStatus: stockPurchases.purchaseStatus,
        createdByName: users.fullName,
      })
      .from(stockPurchases)
      .leftJoin(suppliers, eq(stockPurchases.supplierId, suppliers.id))
      .innerJoin(users, eq(stockPurchases.createdBy, users.id))
      .where(and(...conds))
      .orderBy(desc(stockPurchases.purchaseDate), desc(stockPurchases.id)),
    db
      .select({
        purchaseId: stockPurchaseItems.purchaseId,
        lineCount: sqlCountAllInt(),
        totalUnits: sqlCastInt(sql`coalesce(sum(${stockPurchaseItems.quantity}), 0)`),
      })
      .from(stockPurchaseItems)
      .groupBy(stockPurchaseItems.purchaseId),
  ]);

  const itemAggMap = new Map(itemAggRows.map((i) => [i.purchaseId, i]));

  const filtered = purchaseRows
    .map((p) => {
      const agg = itemAggMap.get(p.id);
      const balanceDuePaisa = p.purchaseStatus === 'received' ? Math.max(0, p.totalAmountPaisa - p.paidAmountPaisa) : 0;
      return {
        ...p,
        lineCount: Number(agg?.lineCount || 0),
        totalUnits: Number(agg?.totalUnits || 0),
        balanceDuePaisa,
      };
    })
    .filter((p) => {
      if (!search) return true;
      const hay = `${p.purchaseNumber} ${p.supplierName} ${p.supplierInvoiceNumber || ''}`.toLowerCase();
      return hay.includes(search);
    });

  const received = filtered.filter((p) => p.purchaseStatus === 'received');
  const draftCount = filtered.filter((p) => p.purchaseStatus === 'draft').length;
  const receivedTotalPaisa = received.reduce((s, p) => s + p.totalAmountPaisa, 0);
  const receivedPaidPaisa = received.reduce((s, p) => s + p.paidAmountPaisa, 0);
  const totalPayablePaisa = received.reduce((s, p) => s + p.balanceDuePaisa, 0);

  const paged = options.paginationDisabled
    ? {
        rows: filtered,
        pagination: { total: filtered.length, page: 1, pageSize: Math.max(1, filtered.length), totalPages: 1 },
      }
    : paginateArray(filtered, filters.page, filters.pageSize);

  return {
    meta: buildMeta('purchases', 'Stock Purchases Report', filters, 'owner', [
      'Stock purchases represent Inventory Asset acquisitions and are strictly separated from Operating Expenses.',
    ]),
    summary: {
      purchaseCount: filtered.length,
      receivedCount: received.length,
      draftCount,
      totalUnitsReceived: received.reduce((s, p) => s + p.totalUnits, 0),
      receivedTotalPaisa,
      receivedPaidPaisa,
      totalPayablePaisa,
    },
    purchases: paged.rows,
    pagination: paged.pagination,
  };
}

// ============================================================================
// 10. EXPENSES REPORT (Owner only — Posted operating expenses only)
// ============================================================================
export async function getExpenseReportData(
  filters: ReportFilterInput,
  options: { paginationDisabled?: boolean } = {}
) {
  const paidStatus =
    filters.paymentStatus === 'all' ? 'all' : (filters.paymentStatus as 'paid' | 'partial' | 'unpaid');

  const res = await listExpenses({
    q: filters.q,
    categoryId: filters.categoryId,
    status: 'posted',
    paidStatus,
    paymentMethod: filters.paymentMethod,
    preset: filters.preset,
    start: filters.start,
    end: filters.end,
    page: options.paginationDisabled ? 1 : filters.page,
    pageSize: options.paginationDisabled ? 10000 : filters.pageSize,
  });

  return {
    meta: buildMeta('expenses', 'Operating Expenses Report', filters, 'owner', [
      'Includes posted operating expenses only (drafts and reversed entries are excluded).',
      'Inventory stock purchases are excluded from operating expenses.',
    ]),
    summary: res.summary,
    categoryBreakdown: res.categoryBreakdown,
    expenses: res.expenses,
    pagination: res.pagination,
  };
}

// ============================================================================
// 11. PAYMENTS & CASH MOVEMENT REPORT (Owner only)
// ============================================================================
export async function getPaymentCashReportData(
  filters: ReportFilterInput,
  options: { paginationDisabled?: boolean } = {}
) {
  const db = getRuntimeDb();
  const {
    payments,
    customers,
    users,
    refunds,
    purchasePayments,
    stockPurchases,
    expensePayments,
    expenses,
    cashAccountMovements,
    chartOfAccounts,
  } = getRuntimeTables();
  const bounds = getDateRangeBounds(filters.preset, filters.start, filters.end);
  const search = normalizeSearch(filters.q);

  const [
    cashOverview,
    cashFlow,
    salePayRows,
    refundRows,
    purchasePayRows,
    expensePayRows,
    cashMoveRows,
  ] = await Promise.all([
    getCashBankOverview(),
    getCashFlowReport({ preset: filters.preset, start: filters.start, end: filters.end }),
    db
      .select({
        id: payments.id,
        refNumber: payments.paymentNumber,
        stream: sql<string>`'customer_payment'`,
        transactionType: payments.transactionType,
        entryType: payments.entryType,
        paymentMethod: payments.paymentMethod,
        amountPaisa: payments.amountPaisa,
        counterparty: sql<string>`coalesce(${customers.name}, 'Customer')`,
        recordedByName: users.fullName,
        referenceNumber: payments.referenceNumber,
        notes: payments.notes,
        occurredAt: payments.receivedAt,
      })
      .from(payments)
      .leftJoin(customers, eq(payments.customerId, customers.id))
      .innerJoin(users, eq(payments.userId, users.id))
      .where(
        and(
          gte(payments.receivedAt, bounds.start),
          lte(payments.receivedAt, bounds.end),
          inArray(payments.transactionType, ['sale_payment', 'partial_payment', 'payment_reversal'])
        )
      ),
    db
      .select({
        id: refunds.id,
        refNumber: refunds.refundNumber,
        stream: sql<string>`'customer_refund'`,
        transactionType: refunds.status,
        entryType: sql<string>`'outflow'`,
        paymentMethod: refunds.refundMethod,
        amountPaisa: refunds.amountPaisa,
        counterparty: sql<string>`coalesce(${customers.name}, 'Customer')`,
        recordedByName: users.fullName,
        referenceNumber: refunds.referenceNumber,
        notes: refunds.notes,
        occurredAt: refunds.refundedAt,
      })
      .from(refunds)
      .leftJoin(customers, eq(refunds.customerId, customers.id))
      .innerJoin(users, eq(refunds.processedByUserId, users.id))
      .where(
        and(
          gte(refunds.refundedAt, bounds.start),
          lte(refunds.refundedAt, bounds.end),
          ne(refunds.status, 'voided')
        )
      ),
    db
      .select({
        id: purchasePayments.id,
        refNumber: purchasePayments.paymentNumber,
        stream: sql<string>`'supplier_payment'`,
        transactionType: purchasePayments.entryType,
        entryType: purchasePayments.entryType,
        paymentMethod: purchasePayments.paymentMethod,
        amountPaisa: purchasePayments.amountPaisa,
        counterparty: sql<string>`coalesce(${stockPurchases.supplierName}, 'Supplier')`,
        recordedByName: users.fullName,
        referenceNumber: purchasePayments.referenceNumber,
        notes: purchasePayments.notes,
        occurredAt: purchasePayments.paidAt,
      })
      .from(purchasePayments)
      .innerJoin(stockPurchases, eq(purchasePayments.purchaseId, stockPurchases.id))
      .innerJoin(users, eq(purchasePayments.recordedBy, users.id))
      .where(and(gte(purchasePayments.paidAt, bounds.start), lte(purchasePayments.paidAt, bounds.end))),
    db
      .select({
        id: expensePayments.id,
        refNumber: expensePayments.paymentNumber,
        stream: sql<string>`'expense_payment'`,
        transactionType: expensePayments.entryType,
        entryType: expensePayments.entryType,
        paymentMethod: expensePayments.paymentMethod,
        amountPaisa: expensePayments.amountPaisa,
        counterparty: expenses.description,
        recordedByName: users.fullName,
        referenceNumber: expensePayments.referenceNumber,
        notes: expensePayments.notes,
        occurredAt: expensePayments.paidAt,
      })
      .from(expensePayments)
      .innerJoin(expenses, eq(expensePayments.expenseId, expenses.id))
      .innerJoin(users, eq(expensePayments.recordedBy, users.id))
      .where(and(gte(expensePayments.paidAt, bounds.start), lte(expensePayments.paidAt, bounds.end))),
    db
      .select({
        id: cashAccountMovements.id,
        refNumber: cashAccountMovements.movementNumber,
        stream: cashAccountMovements.movementType,
        transactionType: cashAccountMovements.movementType,
        entryType: cashAccountMovements.direction,
        paymentMethod: chartOfAccounts.name,
        amountPaisa: cashAccountMovements.amountPaisa,
        counterparty: cashAccountMovements.reason,
        recordedByName: users.fullName,
        referenceNumber: cashAccountMovements.referenceNumber,
        notes: cashAccountMovements.notes,
        occurredAt: cashAccountMovements.movementDate,
      })
      .from(cashAccountMovements)
      .innerJoin(chartOfAccounts, eq(cashAccountMovements.accountId, chartOfAccounts.id))
      .innerJoin(users, eq(cashAccountMovements.createdBy, users.id))
      .where(and(gte(cashAccountMovements.movementDate, bounds.start), lte(cashAccountMovements.movementDate, bounds.end))),
  ]);

  type UnifiedCashEntry = {
    rowKey: string;
    refNumber: string;
    stream: string;
    direction: 'inflow' | 'outflow' | 'non_cash';
    paymentMethod: string;
    signedAmountPaisa: number;
    amountPaisa: number;
    counterparty: string;
    recordedByName: string;
    referenceNumber: string | null;
    notes: string | null;
    occurredAt: Date;
  };

  const unified: UnifiedCashEntry[] = [];

  for (const r of salePayRows) {
    const isRev = r.transactionType === 'payment_reversal' || r.entryType === 'reversal';
    unified.push({
      rowKey: `pay-${r.id}`,
      refNumber: r.refNumber,
      stream: isRev ? 'Customer Payment Reversal' : 'Customer Payment Collection',
      direction: isRev ? 'outflow' : 'inflow',
      paymentMethod: r.paymentMethod,
      signedAmountPaisa: isRev ? -r.amountPaisa : r.amountPaisa,
      amountPaisa: r.amountPaisa,
      counterparty: r.counterparty,
      recordedByName: r.recordedByName,
      referenceNumber: r.referenceNumber,
      notes: r.notes,
      occurredAt: toDateValue(r.occurredAt),
    });
  }

  for (const r of refundRows) {
    const isNonCash = r.paymentMethod === 'store_credit' || r.paymentMethod === 'balance_adjustment';
    unified.push({
      rowKey: `ref-${r.id}`,
      refNumber: r.refNumber,
      stream: isNonCash ? `Customer Credit/Adj (${r.paymentMethod})` : 'Customer Refund Paid',
      direction: isNonCash ? 'non_cash' : 'outflow',
      paymentMethod: r.paymentMethod,
      signedAmountPaisa: isNonCash ? 0 : -r.amountPaisa,
      amountPaisa: r.amountPaisa,
      counterparty: r.counterparty,
      recordedByName: r.recordedByName,
      referenceNumber: r.referenceNumber,
      notes: r.notes,
      occurredAt: toDateValue(r.occurredAt),
    });
  }

  for (const r of purchasePayRows) {
    const isRev = r.entryType === 'reversal';
    unified.push({
      rowKey: `ppay-${r.id}`,
      refNumber: r.refNumber,
      stream: isRev ? 'Supplier Payment Reversal' : 'Supplier Purchase Payment',
      direction: isRev ? 'inflow' : 'outflow',
      paymentMethod: r.paymentMethod,
      signedAmountPaisa: isRev ? r.amountPaisa : -r.amountPaisa,
      amountPaisa: r.amountPaisa,
      counterparty: r.counterparty,
      recordedByName: r.recordedByName,
      referenceNumber: r.referenceNumber,
      notes: r.notes,
      occurredAt: toDateValue(r.occurredAt),
    });
  }

  for (const r of expensePayRows) {
    const isRev = r.entryType === 'reversal';
    unified.push({
      rowKey: `epay-${r.id}`,
      refNumber: r.refNumber,
      stream: isRev ? 'Expense Payment Reversal' : 'Operating Expense Payment',
      direction: isRev ? 'inflow' : 'outflow',
      paymentMethod: r.paymentMethod,
      signedAmountPaisa: isRev ? r.amountPaisa : -r.amountPaisa,
      amountPaisa: r.amountPaisa,
      counterparty: r.counterparty,
      recordedByName: r.recordedByName,
      referenceNumber: r.referenceNumber,
      notes: r.notes,
      occurredAt: toDateValue(r.occurredAt),
    });
  }

  for (const r of cashMoveRows) {
    const isIn = r.entryType === 'inflow';
    unified.push({
      rowKey: `cm-${r.id}`,
      refNumber: r.refNumber,
      stream: `Treasury (${r.stream.replace(/_/g, ' ')})`,
      direction: isIn ? 'inflow' : 'outflow',
      paymentMethod: r.paymentMethod,
      signedAmountPaisa: isIn ? r.amountPaisa : -r.amountPaisa,
      amountPaisa: r.amountPaisa,
      counterparty: r.counterparty,
      recordedByName: r.recordedByName,
      referenceNumber: r.referenceNumber,
      notes: r.notes,
      occurredAt: toDateValue(r.occurredAt),
    });
  }

  const filtered = unified
    .filter((u) => {
      if (filters.paymentMethod && filters.paymentMethod !== 'all') {
        if (u.paymentMethod.toLowerCase() !== filters.paymentMethod.toLowerCase()) return false;
      }
      if (search) {
        const hay = `${u.refNumber} ${u.stream} ${u.paymentMethod} ${u.counterparty} ${u.recordedByName} ${u.referenceNumber || ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    })
    .sort((a, b) => toDateValue(b.occurredAt).getTime() - toDateValue(a.occurredAt).getTime());

  const methodSummaryMap = new Map<
    string,
    { method: string; inflowPaisa: number; outflowPaisa: number; netPaisa: number; txCount: number }
  >();
  for (const u of filtered) {
    if (u.direction === 'non_cash') continue;
    const m = methodSummaryMap.get(u.paymentMethod) || {
      method: u.paymentMethod,
      inflowPaisa: 0,
      outflowPaisa: 0,
      netPaisa: 0,
      txCount: 0,
    };
    m.txCount += 1;
    if (u.signedAmountPaisa >= 0) m.inflowPaisa += u.signedAmountPaisa;
    else m.outflowPaisa += Math.abs(u.signedAmountPaisa);
    m.netPaisa = m.inflowPaisa - m.outflowPaisa;
    methodSummaryMap.set(u.paymentMethod, m);
  }

  const paged = options.paginationDisabled
    ? {
        rows: filtered,
        pagination: { total: filtered.length, page: 1, pageSize: Math.max(1, filtered.length), totalPages: 1 },
      }
    : paginateArray(filtered, filters.page, filters.pageSize);

  const totalCashInflowsPaisa =
    cashFlow.summary.operatingCashInflowPaisa +
    cashFlow.summary.capitalOpeningInflowPaisa +
    Math.max(0, cashFlow.summary.otherCashAdjustmentsNetPaisa);
  const totalCashOutflowsPaisa =
    cashFlow.summary.operatingCashOutflowPaisa +
    cashFlow.summary.ownerDrawingsOutflowPaisa +
    Math.abs(Math.min(0, cashFlow.summary.otherCashAdjustmentsNetPaisa));

  return {
    meta: buildMeta('payments', 'Payments & Cash Movement Report', filters, 'owner', [
      cashOverview.bookBalanceDisclaimer,
      'Store credit and balance-adjustment refunds are labeled non-cash so actual cash/bank outflows remain accurate.',
    ]),
    bookBalanceDisclaimer: cashOverview.bookBalanceDisclaimer,
    accounts: cashOverview.accounts,
    totalCashPositionPaisa: cashOverview.totalCashPositionPaisa,
    cashFlowSummary: {
      ...cashFlow.summary,
      totalCashInflowsPaisa,
      totalCashOutflowsPaisa,
    },
    methodBreakdown: Array.from(methodSummaryMap.values()),
    transactions: paged.rows,
    pagination: paged.pagination,
  };
}

// ============================================================================
// 12. RECEIVABLES & PAYABLES AGING REPORTS (Owner only)
// ============================================================================
function bucketForAgeDays(ageDays: number): '0-7d' | '8-30d' | '31-60d' | '61-90d' | '90+d' {
  if (ageDays <= 7) return '0-7d';
  if (ageDays <= 30) return '8-30d';
  if (ageDays <= 60) return '31-60d';
  if (ageDays <= 90) return '61-90d';
  return '90+d';
}

export async function getReceivablesAgingReportData(
  filters: ReportFilterInput,
  options: { paginationDisabled?: boolean } = {}
) {
  const report = await getCustomerReceivablesReport();
  const search = normalizeSearch(filters.q);

  const agingTotals = { '0-7d': 0, '8-30d': 0, '31-60d': 0, '61-90d': 0, '90+d': 0 };
  const mappedOrders = report.orders
    .filter((o) => {
      if (filters.customerId && o.customerId !== filters.customerId) return false;
      if (search) {
        const hay = `${o.orderNumber} ${o.invoiceNumber} ${o.customerName} ${o.customerPhone || ''} ${o.sellerName}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    })
    .map((o) => {
      const bucket5 = bucketForAgeDays(o.ageDays);
      agingTotals[bucket5] += o.balanceDuePaisa;
      return {
        ...o,
        agingBucket: bucket5,
      };
    });

  const customerMap = new Map<
    number,
    {
      customerId: number;
      customerName: string;
      customerPhone: string | null;
      unpaidOrderCount: number;
      totalDuePaisa: number;
      oldestOrderDate: string;
      maxAgeDays: number;
    }
  >();
  for (const o of mappedOrders) {
    const cur = customerMap.get(o.customerId) || {
      customerId: o.customerId,
      customerName: o.customerName,
      customerPhone: o.customerPhone,
      unpaidOrderCount: 0,
      totalDuePaisa: 0,
      oldestOrderDate: o.soldAt,
      maxAgeDays: o.ageDays,
    };
    cur.unpaidOrderCount += 1;
    cur.totalDuePaisa += o.balanceDuePaisa;
    if (o.soldAt < cur.oldestOrderDate) cur.oldestOrderDate = o.soldAt;
    if (o.ageDays > cur.maxAgeDays) cur.maxAgeDays = o.ageDays;
    customerMap.set(o.customerId, cur);
  }

  const paged = options.paginationDisabled
    ? {
        rows: mappedOrders,
        pagination: { total: mappedOrders.length, page: 1, pageSize: Math.max(1, mappedOrders.length), totalPages: 1 },
      }
    : paginateArray(mappedOrders, filters.page, filters.pageSize);

  return {
    meta: buildMeta('receivables', 'Customer Receivables Aging Report', filters, 'owner', [
      'Aged from original sale/invoice date (PKT) because separate credit-term due dates are not stored on invoices.',
    ]),
    summary: {
      totalReceivablesPaisa: mappedOrders.reduce((s, o) => s + o.balanceDuePaisa, 0),
      unpaidOrdersCount: mappedOrders.length,
      customersWithBalanceCount: customerMap.size,
      agingTotals,
    },
    customers: Array.from(customerMap.values()).sort((a, b) => b.totalDuePaisa - a.totalDuePaisa),
    orders: paged.rows,
    pagination: paged.pagination,
  };
}

export async function getPayablesAgingReportData(
  filters: ReportFilterInput,
  options: { paginationDisabled?: boolean } = {}
) {
  const report = await getSupplierPayablesReport();
  const search = normalizeSearch(filters.q);

  const agingTotals = { '0-7d': 0, '8-30d': 0, '31-60d': 0, '61-90d': 0, '90+d': 0 };
  const mappedPurchases = report.unpaidPurchases
    .filter((p) => {
      if (filters.supplierId && p.supplierId !== filters.supplierId) return false;
      if (search) {
        const hay = `${p.purchaseNumber} ${p.supplierName} ${p.supplierInvoiceNumber || ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    })
    .map((p) => {
      const agingBucket = bucketForAgeDays(p.ageDays);
      agingTotals[agingBucket] += p.amountDuePaisa;
      return {
        ...p,
        agingBucket,
      };
    });

  const paged = options.paginationDisabled
    ? {
        rows: mappedPurchases,
        pagination: { total: mappedPurchases.length, page: 1, pageSize: Math.max(1, mappedPurchases.length), totalPages: 1 },
      }
    : paginateArray(mappedPurchases, filters.page, filters.pageSize);

  return {
    meta: buildMeta('payables', 'Supplier Payables Aging Report', filters, 'owner', [
      'Aged from supplier purchase date (PKT) because separate supplier due dates are not stored.',
    ]),
    summary: {
      totalPayablesPaisa: mappedPurchases.reduce((s, p) => s + p.amountDuePaisa, 0),
      unpaidPurchasesCount: mappedPurchases.length,
      suppliersWithPayableCount: new Set(mappedPurchases.map((p) => p.supplierName)).size,
      agingTotals,
    },
    suppliers: report.suppliers.filter((s) => s.totalPayablePaisa > 0),
    unpaidPurchases: paged.rows,
    pagination: paged.pagination,
  };
}

// ============================================================================
// 13. TAX REPORT NON-FABRICATION AVAILABILITY CHECK
// ============================================================================
export function getTaxReportStatus() {
  return {
    available: false,
    title: 'Tax / GST Report Not Applicable',
    currency: 'PKR',
    timezone: 'Asia/Karachi',
    reason:
      'VelaCore does not store sales tax, GST, or withholding tax rates or collected tax fields on orders, invoices, products, or purchases. Per reporting integrity policy, synthetic tax amounts are never fabricated.',
    guidance:
      'If statutory tax reporting is required in a future phase, tax fields must first be captured at checkout and purchase entry.',
    asOf: formatTaxDateStamp(),
  };
}

function formatTaxDateStamp(): string {
  const { ymdDashed } = getKarachiDateParts();
  return `${ymdDashed} (${diffKarachiDays(todayKarachiYmd(), ymdDashed) === 0 ? 'Today PKT' : 'PKT'})`;
}
