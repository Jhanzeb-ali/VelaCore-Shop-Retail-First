import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import {
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
} from '../../db/runtime.ts';
import {
  ciLike,
  sqlCountAllInt,
  sqlNullsFirstDesc,
  toDateValue,
} from '../../db/dialect.ts';
import {
  getDateRangeBounds,
  isBatchExpiredYmd,
  nextSequenceCode,
  todayKarachiYmd,
} from '../format.ts';
import { writeAuditLog } from '../security.ts';
import { lockProductAndBalance } from './inventory.service.ts';
import { normalizeCustomerPhone } from '../lib/validations/sales.ts';
import { postRefundJournalInTx, postReturnJournalInTx } from './accounting.service.ts';
import { triggerReturnCreatedNotificationSafe } from './notification-triggers.service.ts';
import { assertShopActiveForWrite, ShopAccessError } from './shop-scope.service.ts';
import {
  addQty,
  allocateProportionalPaisa,
  calcAmountPaisaForQty,
  compareQty,
  formatQty,
  normalizeQty,
  subQty,
  toMilliQty,
  type RefundMethod,
  type RefundStatus,
  type ReturnDisposition,
  type ReturnReason,
} from '../../shared/catalog.ts';

class ReturnAbortError extends Error {
  readonly payload: {
    ok: false;
    status: number;
    code: string;
    error: string;
  };

  constructor(payload: {
    ok: false;
    status: number;
    code: string;
    error: string;
  }) {
    super(payload.error);
    this.payload = payload;
  }
}

export interface ReturnActor {
  id: number;
  role: 'owner' | 'seller';
  shopId?: number | null;
}

function sanitizeReturnItemsForRole<
  T extends {
    unitPurchaseCostPaisa?: number;
  },
>(items: T[], role: 'owner' | 'seller') {
  if (role === 'owner') return items;
  return items.map(({ unitPurchaseCostPaisa: _hiddenCost, ...rest }) => rest);
}

function computeOrderPaymentStatusAfterReturn(params: {
  paidAmountPaisa: number;
  priorActualRefundsOutPaisa: number;
  netOrderAfterReturnPaisa: number;
}): 'paid' | 'partial' | 'unpaid' {
  const effectivePaid = Math.max(0, params.paidAmountPaisa - params.priorActualRefundsOutPaisa);
  if (params.netOrderAfterReturnPaisa === 0) {
    return params.paidAmountPaisa > 0 ? 'paid' : 'unpaid';
  }
  if (effectivePaid >= params.netOrderAfterReturnPaisa) return 'paid';
  if (effectivePaid > 0 || params.paidAmountPaisa > 0) return 'partial';
  return 'unpaid';
}

export async function getReturnsDashboardSummary(
  actor: ReturnActor,
  scope?: { shopId?: number | null; shopIds?: number[] | null; ownOnly?: boolean }
) {
  const db = getRuntimeDb();
  const { customers, orders, returns, shops, users } = getRuntimeTables();
  const todayBounds = getDateRangeBounds('today');

  const conditions: SQL[] = [];
  if (actor.role === 'seller') {
    if (actor.shopId && scope?.shopId && scope.shopId !== actor.shopId) {
      await writeAuditLog({
        shopId: actor.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'return',
        entityId: 'summary',
        newValues: { requestedShopId: scope.shopId, actorShopId: actor.shopId },
      }).catch(() => {});
      throw new ShopAccessError(
        403,
        'CROSS_SHOP_ACCESS_DENIED',
        'Access denied: Shopkeepers can only view returns for their assigned shop.'
      );
    }
    const effShopId = actor.shopId ?? scope?.shopId ?? null;
    if (effShopId) {
      conditions.push(eq(returns.shopId, effShopId));
      if (scope?.ownOnly) {
        conditions.push(eq(returns.sellerId, actor.id));
      }
    } else {
      conditions.push(eq(returns.sellerId, actor.id));
    }
  } else if (scope?.shopId && scope.shopId > 0) {
    conditions.push(eq(returns.shopId, scope.shopId));
  } else if (scope?.shopIds && scope.shopIds.length > 0) {
    conditions.push(inArray(returns.shopId, scope.shopIds));
  }

  const baseCond = conditions.length > 0 ? and(...conditions) : undefined;

  const [allRows, recentRows] = await Promise.all([
    db
      .select({
        id: returns.id,
        totalRefundPaisa: returns.totalRefundPaisa,
        refundedAmountPaisa: returns.refundedAmountPaisa,
        refundStatus: returns.refundStatus,
        flaggedForReview: returns.flaggedForReview,
        createdAt: returns.createdAt,
      })
      .from(returns)
      .where(baseCond),
    db
      .select({
        id: returns.id,
        shopId: returns.shopId,
        shopCode: shops.code,
        shopName: shops.name,
        returnNumber: returns.returnNumber,
        orderId: returns.orderId,
        orderNumber: orders.orderNumber,
        invoiceNumber: returns.invoiceNumber,
        customerName: sql<string>`coalesce(${orders.customerNameSnapshot}, ${customers.name})`,
        sellerId: returns.sellerId,
        sellerName: users.fullName,
        reason: returns.reason,
        refundMethod: returns.refundMethod,
        refundStatus: returns.refundStatus,
        totalRefundPaisa: returns.totalRefundPaisa,
        refundedAmountPaisa: returns.refundedAmountPaisa,
        flaggedForReview: returns.flaggedForReview,
        createdAt: returns.createdAt,
      })
      .from(returns)
      .leftJoin(shops, eq(returns.shopId, shops.id))
      .innerJoin(orders, eq(returns.orderId, orders.id))
      .innerJoin(customers, eq(returns.customerId, customers.id))
      .innerJoin(users, eq(returns.sellerId, users.id))
      .where(baseCond)
      .orderBy(desc(returns.createdAt), desc(returns.id))
      .limit(8),
  ]);

  let todayReturnCount = 0;
  let todayReturnValuePaisa = 0;
  let pendingRefundCount = 0;
  let pendingRefundAmountPaisa = 0;
  let partialRefundCount = 0;
  let partialRemainingPaisa = 0;
  let flaggedCount = 0;
  let totalReturnValuePaisa = 0;
  let totalRefundedPaisa = 0;

  for (const r of allRows) {
    totalReturnValuePaisa += r.totalRefundPaisa;
    totalRefundedPaisa += r.refundedAmountPaisa;
    const remaining = Math.max(0, r.totalRefundPaisa - r.refundedAmountPaisa);

    if (r.createdAt >= todayBounds.start && r.createdAt <= todayBounds.end) {
      todayReturnCount += 1;
      todayReturnValuePaisa += r.totalRefundPaisa;
    }
    if (r.refundStatus === 'pending') {
      pendingRefundCount += 1;
      pendingRefundAmountPaisa += remaining;
    } else if (r.refundStatus === 'partial') {
      partialRefundCount += 1;
      partialRemainingPaisa += remaining;
    }
    if (r.flaggedForReview) {
      flaggedCount += 1;
    }
  }

  return {
    todayReturnCount,
    todayReturnValuePaisa,
    pendingRefundCount,
    pendingRefundAmountPaisa,
    partialRefundCount,
    partialRemainingPaisa,
    outstandingRefundAmountPaisa: pendingRefundAmountPaisa + partialRemainingPaisa,
    flaggedCount: actor.role === 'owner' ? flaggedCount : 0,
    totalReturnsCount: allRows.length,
    totalReturnValuePaisa,
    totalRefundedPaisa,
    recentReturns: recentRows.map((r) => ({
      ...r,
      remainingRefundablePaisa: Math.max(0, r.totalRefundPaisa - r.refundedAmountPaisa),
    })),
  };
}

export async function lookupEligibleOrders(
  actor: ReturnActor,
  rawQuery: string,
  scope?: { shopId?: number | null; shopIds?: number[] | null; ownOnly?: boolean }
) {
  const db = getRuntimeDb();
  const {
    customers,
    inventoryBatches,
    orderItems,
    orders,
    returnItems,
    returns,
    saleBatchAllocations,
    shops,
    users,
  } = getRuntimeTables();
  const query = rawQuery.trim();
  const pattern = `%${query}%`;
  const normalizedPhone = normalizeCustomerPhone(query);

  const searchClauses: SQL[] = [
    ciLike(orders.invoiceNumber, pattern),
    ciLike(orders.orderNumber, pattern),
    ciLike(orders.customerNameSnapshot, pattern),
    ciLike(orders.customerPhoneSnapshot, pattern),
    ciLike(customers.name, pattern),
    ciLike(customers.phone, pattern),
  ];

  if (normalizedPhone) {
    searchClauses.push(ciLike(customers.normalizedPhone, `%${normalizedPhone}%`));
  }

  const conditions: SQL[] = [
    ne(orders.orderStatus, 'cancelled'),
    or(...searchClauses)!,
  ];

  if (actor.role === 'seller') {
    if (actor.shopId && scope?.shopId && scope.shopId !== actor.shopId) {
      await writeAuditLog({
        shopId: actor.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'order',
        entityId: 'return_lookup',
        newValues: { requestedShopId: scope.shopId, actorShopId: actor.shopId },
      }).catch(() => {});
      throw new ShopAccessError(
        403,
        'CROSS_SHOP_ACCESS_DENIED',
        'Access denied: Shopkeepers can only look up orders in their assigned shop.'
      );
    }
    const effShopId = actor.shopId ?? scope?.shopId ?? null;
    if (effShopId) {
      conditions.push(eq(orders.shopId, effShopId));
      if (scope?.ownOnly) {
        conditions.push(eq(orders.sellerId, actor.id));
      }
    } else {
      conditions.push(eq(orders.sellerId, actor.id));
    }
  } else if (scope?.shopId && scope.shopId > 0) {
    conditions.push(eq(orders.shopId, scope.shopId));
  } else if (scope?.shopIds && scope.shopIds.length > 0) {
    conditions.push(inArray(orders.shopId, scope.shopIds));
  }

  const matchedOrders = await db
    .select({
      id: orders.id,
      shopId: orders.shopId,
      shopCode: shops.code,
      shopName: shops.name,
      orderNumber: orders.orderNumber,
      invoiceNumber: orders.invoiceNumber,
      customerId: orders.customerId,
      customerName: sql<string>`coalesce(${orders.customerNameSnapshot}, ${customers.name})`,
      customerPhone: sql<string | null>`coalesce(${orders.customerPhoneSnapshot}, ${customers.phone})`,
      sellerId: orders.sellerId,
      sellerName: users.fullName,
      subtotalPaisa: orders.subtotalPaisa,
      discountPaisa: orders.discountPaisa,
      extraChargesPaisa: orders.extraChargesPaisa,
      grandTotalPaisa: orders.grandTotalPaisa,
      paidAmountPaisa: orders.paidAmountPaisa,
      returnedAmountPaisa: orders.returnedAmountPaisa,
      paymentStatus: orders.paymentStatus,
      returnStatus: orders.returnStatus,
      orderStatus: orders.orderStatus,
      soldAt: orders.soldAt,
      createdAt: orders.createdAt,
    })
    .from(orders)
    .leftJoin(shops, eq(orders.shopId, shops.id))
    .innerJoin(customers, eq(orders.customerId, customers.id))
    .innerJoin(users, eq(orders.sellerId, users.id))
    .where(and(...conditions))
    .orderBy(desc(orders.createdAt), desc(orders.id))
    .limit(15);

  if (matchedOrders.length === 0) {
    return [];
  }

  const orderIds = matchedOrders.map((o) => o.id);
  const items = await db
    .select({
      id: orderItems.id,
      orderId: orderItems.orderId,
      productId: orderItems.productId,
      productNameSnapshot: orderItems.productNameSnapshot,
      skuSnapshot: orderItems.skuSnapshot,
      unitSnapshot: orderItems.unitSnapshot,
      quantity: orderItems.quantity,
      unitSellingPricePaisa: orderItems.unitSellingPricePaisa,
      lineSubtotalPaisa: orderItems.lineSubtotalPaisa,
      lineDiscountPaisa: orderItems.lineDiscountPaisa,
      allocatedDiscountPaisa: orderItems.allocatedDiscountPaisa,
      netLineTotalPaisa: orderItems.netLineTotalPaisa,
      returnedQty: orderItems.returnedQty,
    })
    .from(orderItems)
    .where(inArray(orderItems.orderId, orderIds))
    .orderBy(asc(orderItems.id));

  const itemIds = items.map((i) => i.id);
  const [existingReturnItems, itemBatchAllocs] =
    itemIds.length > 0
      ? await Promise.all([
          db
            .select({
              orderItemId: returnItems.orderItemId,
              refundAmountPaisa: returnItems.refundAmountPaisa,
              allocatedDiscountPaisa: returnItems.allocatedDiscountPaisa,
            })
            .from(returnItems)
            .where(inArray(returnItems.orderItemId, itemIds)),
          db
            .select({
              id: saleBatchAllocations.id,
              orderItemId: saleBatchAllocations.orderItemId,
              batchId: saleBatchAllocations.batchId,
              batchNumberSnapshot: saleBatchAllocations.batchNumberSnapshot,
              expiryDateSnapshot: saleBatchAllocations.expiryDateSnapshot,
              quantityAllocated: saleBatchAllocations.quantityAllocated,
              returnedQuantity: saleBatchAllocations.returnedQuantity,
              unitCostSnapshotPaisa: saleBatchAllocations.unitCostSnapshotPaisa,
              currentBatchStatus: inventoryBatches.status,
              currentBatchExpiry: inventoryBatches.expiryDate,
            })
            .from(saleBatchAllocations)
            .leftJoin(inventoryBatches, eq(saleBatchAllocations.batchId, inventoryBatches.id))
            .where(inArray(saleBatchAllocations.orderItemId, itemIds))
            .orderBy(asc(saleBatchAllocations.id)),
        ])
      : [[], []];

  const todayYmd = todayKarachiYmd();
  const batchAllocsByItem = new Map<
    number,
    Array<{
      id: number;
      batchId: number;
      batchNumberSnapshot: string;
      expiryDateSnapshot: string | null;
      quantityAllocated: number;
      returnedQuantity: number;
      remainingQty: number;
      isExpired: boolean;
      unitCostSnapshotPaisa?: number;
    }>
  >();
  for (const a of itemBatchAllocs) {
    const expiry = a.currentBatchExpiry ?? a.expiryDateSnapshot ?? null;
    const isExpired =
      a.currentBatchStatus === 'expired' || isBatchExpiredYmd(expiry, todayYmd);
    const list = batchAllocsByItem.get(a.orderItemId) || [];
    list.push({
      id: a.id,
      batchId: a.batchId,
      batchNumberSnapshot: a.batchNumberSnapshot,
      expiryDateSnapshot: expiry,
      quantityAllocated: a.quantityAllocated,
      returnedQuantity: a.returnedQuantity,
      remainingQty: Math.max(0, a.quantityAllocated - a.returnedQuantity),
      isExpired,
      ...(actor.role === 'owner' ? { unitCostSnapshotPaisa: a.unitCostSnapshotPaisa } : {}),
    });
    batchAllocsByItem.set(a.orderItemId, list);
  }

  const refundedByItem = new Map<number, number>();
  const discountReturnedByItem = new Map<number, number>();
  for (const ri of existingReturnItems) {
    refundedByItem.set(
      ri.orderItemId,
      (refundedByItem.get(ri.orderItemId) || 0) + ri.refundAmountPaisa
    );
    discountReturnedByItem.set(
      ri.orderItemId,
      (discountReturnedByItem.get(ri.orderItemId) || 0) + ri.allocatedDiscountPaisa
    );
  }

  const existingReturns = await db
    .select({
      id: returns.id,
      returnNumber: returns.returnNumber,
      orderId: returns.orderId,
      reason: returns.reason,
      reasonNote: returns.reasonNote,
      refundMethod: returns.refundMethod,
      refundStatus: returns.refundStatus,
      totalRefundPaisa: returns.totalRefundPaisa,
      refundedAmountPaisa: returns.refundedAmountPaisa,
      flaggedForReview: returns.flaggedForReview,
      sellerName: users.fullName,
      createdAt: returns.createdAt,
    })
    .from(returns)
    .innerJoin(users, eq(returns.sellerId, users.id))
    .where(inArray(returns.orderId, orderIds))
    .orderBy(desc(returns.createdAt), desc(returns.id));

  return matchedOrders.map((o) => {
    const oItems = items
      .filter((i) => i.orderId === o.id)
      .map((i) => {
        const remainingQty = Math.max(0, i.quantity - i.returnedQty);
        const previouslyRefundedPaisa = refundedByItem.get(i.id) || 0;
        const remainingRefundablePaisa = Math.max(0, i.netLineTotalPaisa - previouslyRefundedPaisa);
        const previouslyReturnedDiscountPaisa = discountReturnedByItem.get(i.id) || 0;
        const remainingAllocatedDiscountPaisa = Math.max(
          0,
          i.allocatedDiscountPaisa - previouslyReturnedDiscountPaisa
        );
        const batchAllocations = batchAllocsByItem.get(i.id) || [];
        return {
          ...i,
          remainingQty,
          previouslyRefundedPaisa,
          remainingRefundablePaisa,
          remainingAllocatedDiscountPaisa,
          batchAllocations,
          hasExpiredBatch: batchAllocations.some((b) => b.remainingQty > 0 && b.isExpired),
        };
      });

    const oReturns = existingReturns
      .filter((r) => r.orderId === o.id)
      .map((r) => ({
        ...r,
        remainingRefundablePaisa: Math.max(0, r.totalRefundPaisa - r.refundedAmountPaisa),
      }));

    return {
      ...o,
      netAmountPaisa: Math.max(0, o.grandTotalPaisa - o.returnedAmountPaisa),
      hasReturnableItems: oItems.some((i) => i.remainingQty > 0),
      items: oItems,
      returns: oReturns,
    };
  });
}

export async function getOrderReturnEligibility(
  actor: ReturnActor,
  orderId: number,
  shopId?: number | null
) {
  const db = getRuntimeDb();
  const {
    customers,
    inventoryBatches,
    invoices,
    orderItems,
    orders,
    returnItems,
    returns,
    saleBatchAllocations,
    shops,
    users,
  } = getRuntimeTables();
  const orderRows = await db
    .select({
      id: orders.id,
      shopId: orders.shopId,
      shopCode: shops.code,
      shopName: shops.name,
      orderNumber: orders.orderNumber,
      invoiceNumber: orders.invoiceNumber,
      customerId: orders.customerId,
      customerName: sql<string>`coalesce(${orders.customerNameSnapshot}, ${customers.name})`,
      customerPhone: sql<string | null>`coalesce(${orders.customerPhoneSnapshot}, ${customers.phone})`,
      sellerId: orders.sellerId,
      sellerName: users.fullName,
      subtotalPaisa: orders.subtotalPaisa,
      discountPaisa: orders.discountPaisa,
      extraChargesPaisa: orders.extraChargesPaisa,
      grandTotalPaisa: orders.grandTotalPaisa,
      paidAmountPaisa: orders.paidAmountPaisa,
      returnedAmountPaisa: orders.returnedAmountPaisa,
      paymentStatus: orders.paymentStatus,
      returnStatus: orders.returnStatus,
      orderStatus: orders.orderStatus,
      soldAt: orders.soldAt,
      createdAt: orders.createdAt,
    })
    .from(orders)
    .leftJoin(shops, eq(orders.shopId, shops.id))
    .innerJoin(customers, eq(orders.customerId, customers.id))
    .innerJoin(users, eq(orders.sellerId, users.id))
    .where(eq(orders.id, orderId))
    .limit(1);

  if (orderRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Order not found' };
  }

  const order = orderRows[0];
  if (actor.role === 'seller') {
    const effShop = actor.shopId ?? shopId ?? null;
    if (effShop) {
      if (Number(order.shopId) !== effShop) {
        await writeAuditLog({
          shopId: effShop,
          userId: actor.id,
          userRole: actor.role,
          action: 'CROSS_SHOP_ACCESS_DENIED',
          actionResult: 'denied',
          entityType: 'order',
          entityId: orderId,
          newValues: { recordShopId: order.shopId, actorShopId: effShop },
        }).catch(() => {});
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Order belongs to another shop.',
        };
      }
    } else if (order.sellerId !== actor.id) {
      return {
        ok: false as const,
        status: 403,
        code: 'FORBIDDEN',
        error: 'Forbidden: You can only view return eligibility for your own orders',
      };
    }
  } else if (shopId && Number(order.shopId) !== shopId) {
    return {
      ok: false as const,
      status: 403,
      code: 'CROSS_SHOP_ACCESS_DENIED',
      error: 'Access denied: Order belongs to another shop.',
    };
  }

  const [items, existingReturns, invoiceRows] = await Promise.all([
    db
      .select({
        id: orderItems.id,
        orderId: orderItems.orderId,
        productId: orderItems.productId,
        productNameSnapshot: orderItems.productNameSnapshot,
        skuSnapshot: orderItems.skuSnapshot,
        unitSnapshot: orderItems.unitSnapshot,
        quantity: orderItems.quantity,
        unitSellingPricePaisa: orderItems.unitSellingPricePaisa,
        lineSubtotalPaisa: orderItems.lineSubtotalPaisa,
        lineDiscountPaisa: orderItems.lineDiscountPaisa,
        allocatedDiscountPaisa: orderItems.allocatedDiscountPaisa,
        netLineTotalPaisa: orderItems.netLineTotalPaisa,
        returnedQty: orderItems.returnedQty,
      })
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId))
      .orderBy(asc(orderItems.id)),
    db
      .select({
        id: returns.id,
        returnNumber: returns.returnNumber,
        reason: returns.reason,
        reasonNote: returns.reasonNote,
        refundMethod: returns.refundMethod,
        refundStatus: returns.refundStatus,
        totalRefundPaisa: returns.totalRefundPaisa,
        refundedAmountPaisa: returns.refundedAmountPaisa,
        flaggedForReview: returns.flaggedForReview,
        sellerName: users.fullName,
        createdAt: returns.createdAt,
      })
      .from(returns)
      .innerJoin(users, eq(returns.sellerId, users.id))
      .where(eq(returns.orderId, orderId))
      .orderBy(desc(returns.createdAt), desc(returns.id)),
    db
      .select({
        id: invoices.id,
        invoiceNumber: invoices.invoiceNumber,
        invoiceStatus: invoices.invoiceStatus,
      })
      .from(invoices)
      .where(eq(invoices.orderId, orderId))
      .limit(1),
  ]);

  const itemIds = items.map((i) => i.id);
  const [existingReturnItems, itemBatchAllocs] =
    itemIds.length > 0
      ? await Promise.all([
          db
            .select({
              orderItemId: returnItems.orderItemId,
              refundAmountPaisa: returnItems.refundAmountPaisa,
              allocatedDiscountPaisa: returnItems.allocatedDiscountPaisa,
            })
            .from(returnItems)
            .where(inArray(returnItems.orderItemId, itemIds)),
          db
            .select({
              id: saleBatchAllocations.id,
              orderItemId: saleBatchAllocations.orderItemId,
              batchId: saleBatchAllocations.batchId,
              batchNumberSnapshot: saleBatchAllocations.batchNumberSnapshot,
              expiryDateSnapshot: saleBatchAllocations.expiryDateSnapshot,
              quantityAllocated: saleBatchAllocations.quantityAllocated,
              returnedQuantity: saleBatchAllocations.returnedQuantity,
              unitCostSnapshotPaisa: saleBatchAllocations.unitCostSnapshotPaisa,
              currentBatchStatus: inventoryBatches.status,
              currentBatchExpiry: inventoryBatches.expiryDate,
            })
            .from(saleBatchAllocations)
            .leftJoin(inventoryBatches, eq(saleBatchAllocations.batchId, inventoryBatches.id))
            .where(inArray(saleBatchAllocations.orderItemId, itemIds))
            .orderBy(asc(saleBatchAllocations.id)),
        ])
      : [[], []];

  const todayYmd = todayKarachiYmd();
  const batchAllocsByItem = new Map<
    number,
    Array<{
      id: number;
      batchId: number;
      batchNumberSnapshot: string;
      expiryDateSnapshot: string | null;
      quantityAllocated: number;
      returnedQuantity: number;
      remainingQty: number;
      isExpired: boolean;
      unitCostSnapshotPaisa?: number;
    }>
  >();
  for (const a of itemBatchAllocs) {
    const expiry = a.currentBatchExpiry ?? a.expiryDateSnapshot ?? null;
    const isExpired =
      a.currentBatchStatus === 'expired' || isBatchExpiredYmd(expiry, todayYmd);
    const list = batchAllocsByItem.get(a.orderItemId) || [];
    list.push({
      id: a.id,
      batchId: a.batchId,
      batchNumberSnapshot: a.batchNumberSnapshot,
      expiryDateSnapshot: expiry,
      quantityAllocated: a.quantityAllocated,
      returnedQuantity: a.returnedQuantity,
      remainingQty: Math.max(0, a.quantityAllocated - a.returnedQuantity),
      isExpired,
      ...(actor.role === 'owner' ? { unitCostSnapshotPaisa: a.unitCostSnapshotPaisa } : {}),
    });
    batchAllocsByItem.set(a.orderItemId, list);
  }

  const refundedByItem = new Map<number, number>();
  const discountByItem = new Map<number, number>();
  for (const ri of existingReturnItems) {
    refundedByItem.set(
      ri.orderItemId,
      (refundedByItem.get(ri.orderItemId) || 0) + ri.refundAmountPaisa
    );
    discountByItem.set(
      ri.orderItemId,
      (discountByItem.get(ri.orderItemId) || 0) + ri.allocatedDiscountPaisa
    );
  }

  const enrichedItems = items.map((i) => {
    const remainingQty = order.orderStatus === 'cancelled' ? 0 : Math.max(0, i.quantity - i.returnedQty);
    const previouslyRefundedPaisa = refundedByItem.get(i.id) || 0;
    const remainingRefundablePaisa =
      order.orderStatus === 'cancelled' ? 0 : Math.max(0, i.netLineTotalPaisa - previouslyRefundedPaisa);
    const previouslyReturnedDiscountPaisa = discountByItem.get(i.id) || 0;
    const remainingAllocatedDiscountPaisa = Math.max(
      0,
      i.allocatedDiscountPaisa - previouslyReturnedDiscountPaisa
    );
    const batchAllocations = batchAllocsByItem.get(i.id) || [];

    return {
      ...i,
      remainingQty,
      previouslyRefundedPaisa,
      remainingRefundablePaisa,
      remainingAllocatedDiscountPaisa,
      batchAllocations,
      hasExpiredBatch: batchAllocations.some((b) => b.remainingQty > 0 && b.isExpired),
    };
  });

  const maxEligibleItemsValuePaisa = items.reduce((s, i) => s + i.netLineTotalPaisa, 0);
  const remainingReturnableValuePaisa =
    order.orderStatus === 'cancelled'
      ? 0
      : Math.max(0, maxEligibleItemsValuePaisa - order.returnedAmountPaisa);
  const eligible =
    order.orderStatus !== 'cancelled' && enrichedItems.some((i) => i.remainingQty > 0);

  return {
    ok: true as const,
    eligible,
    ineligibleReason:
      order.orderStatus === 'cancelled'
        ? 'Cancelled orders are not eligible for customer returns'
        : !eligible
        ? 'All items in this order have already been returned'
        : null,
    order: {
      ...order,
      netAmountPaisa:
        order.orderStatus === 'cancelled'
          ? 0
          : Math.max(0, order.grandTotalPaisa - order.returnedAmountPaisa),
      remainingReturnableValuePaisa,
      invoiceId: invoiceRows[0]?.id ?? null,
    },
    items: enrichedItems,
    returns: existingReturns.map((r) => ({
      ...r,
      remainingRefundablePaisa: Math.max(0, r.totalRefundPaisa - r.refundedAmountPaisa),
    })),
  };
}

export async function listOrderReturns(
  actor: ReturnActor,
  orderId: number,
  shopId?: number | null
) {
  const db = getRuntimeDb();
  const { orderItems, orders, returnItems, returns, users } = getRuntimeTables();
  const orderRows = await db
    .select({
      id: orders.id,
      shopId: orders.shopId,
      orderNumber: orders.orderNumber,
      invoiceNumber: orders.invoiceNumber,
      sellerId: orders.sellerId,
      grandTotalPaisa: orders.grandTotalPaisa,
      returnedAmountPaisa: orders.returnedAmountPaisa,
      returnStatus: orders.returnStatus,
    })
    .from(orders)
    .where(eq(orders.id, orderId))
    .limit(1);

  if (orderRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Order not found' };
  }

  const ord = orderRows[0];
  if (actor.role === 'seller') {
    const effShop = actor.shopId ?? shopId ?? null;
    if (effShop) {
      if (Number(ord.shopId) !== effShop) {
        await writeAuditLog({
          shopId: effShop,
          userId: actor.id,
          userRole: actor.role,
          action: 'CROSS_SHOP_ACCESS_DENIED',
          actionResult: 'denied',
          entityType: 'order',
          entityId: orderId,
          newValues: { recordShopId: ord.shopId, actorShopId: effShop },
        }).catch(() => {});
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Order belongs to another shop.',
        };
      }
    } else if (ord.sellerId !== actor.id) {
      return {
        ok: false as const,
        status: 403,
        code: 'FORBIDDEN',
        error: 'Forbidden: You can only view returns for your own orders',
      };
    }
  } else if (shopId && Number(ord.shopId) !== shopId) {
    return {
      ok: false as const,
      status: 403,
      code: 'CROSS_SHOP_ACCESS_DENIED',
      error: 'Access denied: Order belongs to another shop.',
    };
  }

  const rows = await db
    .select({
      id: returns.id,
      returnNumber: returns.returnNumber,
      orderId: returns.orderId,
      invoiceNumber: returns.invoiceNumber,
      sellerId: returns.sellerId,
      sellerName: users.fullName,
      reason: returns.reason,
      reasonNote: returns.reasonNote,
      refundMethod: returns.refundMethod,
      refundStatus: returns.refundStatus,
      totalRefundPaisa: returns.totalRefundPaisa,
      refundedAmountPaisa: returns.refundedAmountPaisa,
      flaggedForReview: returns.flaggedForReview,
      flagReason: returns.flagReason,
      notes: returns.notes,
      createdAt: returns.createdAt,
    })
    .from(returns)
    .innerJoin(users, eq(returns.sellerId, users.id))
    .where(eq(returns.orderId, orderId))
    .orderBy(desc(returns.createdAt), desc(returns.id));

  const returnIds = rows.map((r) => r.id);
  const rItems =
    returnIds.length > 0
      ? await db
          .select({
            id: returnItems.id,
            returnId: returnItems.returnId,
            orderItemId: returnItems.orderItemId,
            productId: returnItems.productId,
            productNameSnapshot: sql<string>`coalesce(nullif(${returnItems.productNameSnapshot}, ''), ${orderItems.productNameSnapshot})`,
            skuSnapshot: sql<string>`coalesce(nullif(${returnItems.skuSnapshot}, ''), ${orderItems.skuSnapshot})`,
            unitSnapshot: sql<string>`coalesce(nullif(${returnItems.unitSnapshot}, ''), ${orderItems.unitSnapshot})`,
            quantity: returnItems.quantity,
            unitSellingPricePaisa: returnItems.unitSellingPricePaisa,
            unitPurchaseCostPaisa: returnItems.unitPurchaseCostPaisa,
            allocatedDiscountPaisa: returnItems.allocatedDiscountPaisa,
            netReturnUnitAmountPaisa: returnItems.netReturnUnitAmountPaisa,
            refundAmountPaisa: returnItems.refundAmountPaisa,
            disposition: returnItems.disposition,
          })
          .from(returnItems)
          .innerJoin(orderItems, eq(returnItems.orderItemId, orderItems.id))
          .where(inArray(returnItems.returnId, returnIds))
      : [];

  const safeItems = sanitizeReturnItemsForRole(rItems, actor.role);

  return {
    ok: true as const,
    order: ord,
    returns: rows.map((r) => ({
      ...r,
      remainingRefundablePaisa: Math.max(0, r.totalRefundPaisa - r.refundedAmountPaisa),
      items: safeItems.filter((i) => i.returnId === r.id),
    })),
  };
}

export interface CreateReturnInput {
  shopId?: number | null;
  idempotencyKey?: string;
  orderId: number;
  reason: ReturnReason;
  reasonNote?: string | null;
  notes?: string | null;
  items: Array<{
    orderItemId: number;
    quantity: number;
    disposition: ReturnDisposition;
  }>;
  initialRefund?: {
    idempotencyKey?: string;
    amountPkr: number; // paisa via Zod transform
    refundMethod: RefundMethod;
    referenceNumber?: string | null;
    notes?: string | null;
  } | null;
}

export async function createReturn(
  actor: ReturnActor,
  input: CreateReturnInput,
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const {
    customers,
    inventoryBalances,
    inventoryBatches,
    inventoryMovements,
    orderItems,
    orders,
    payments,
    products,
    refunds,
    returnBatchAllocations,
    returnItems,
    returns,
    saleBatchAllocations,
    shopSettings,
  } = getRuntimeTables();

  if (input.idempotencyKey) {
    const existing = await db
      .select()
      .from(returns)
      .where(eq(returns.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (existing.length > 0) {
      if (actor.role === 'seller' && actor.shopId && Number(existing[0].shopId) !== actor.shopId) {
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Return record belongs to another shop.',
        };
      }
      const [items, linkedRefunds] = await Promise.all([
        db.select().from(returnItems).where(eq(returnItems.returnId, existing[0].id)),
        db.select().from(refunds).where(eq(refunds.returnId, existing[0].id)),
      ]);
      return {
        ok: true as const,
        status: 200 as const,
        returnRecord: existing[0],
        items: sanitizeReturnItemsForRole(items, actor.role),
        refunds: linkedRefunds,
        deduplicated: true,
      };
    }
  }

  // Consolidate duplicate orderItemIds in request
  const consolidatedMap = new Map<
    number,
    { orderItemId: number; quantity: number; disposition: ReturnDisposition }
  >();
  for (const item of input.items) {
    const prev = consolidatedMap.get(item.orderItemId);
    const qty = normalizeQty(item.quantity);
    if (prev) {
      prev.quantity = addQty(prev.quantity, qty);
      prev.disposition = item.disposition;
    } else {
      consolidatedMap.set(item.orderItemId, { ...item, quantity: qty });
    }
  }
  const requestedItems = Array.from(consolidatedMap.values());

  try {
    const txRes = await runInRuntimeTransaction(async (tx) => {
    if (input.idempotencyKey) {
      const existingInTx = await tx
        .select()
        .from(returns)
        .where(eq(returns.idempotencyKey, input.idempotencyKey))
        .limit(1);
      if (existingInTx.length > 0) {
        const [items, linkedRefunds] = await Promise.all([
          tx.select().from(returnItems).where(eq(returnItems.returnId, existingInTx[0].id)),
          tx.select().from(refunds).where(eq(refunds.returnId, existingInTx[0].id)),
        ]);
        return {
          ok: true as const,
          status: 200 as const,
          returnRecord: existingInTx[0],
          items: sanitizeReturnItemsForRole(items, actor.role),
          refunds: linkedRefunds,
          deduplicated: true,
        };
      }
    }

    // Lock original order row first
    const lockedOrderRows = await tx
      .select({
        id: orders.id,
        shopId: orders.shopId,
        orderNumber: orders.orderNumber,
        invoiceNumber: orders.invoiceNumber,
        customerId: orders.customerId,
        sellerId: orders.sellerId,
        grandTotalPaisa: orders.grandTotalPaisa,
        paidAmountPaisa: orders.paidAmountPaisa,
        returnedAmountPaisa: orders.returnedAmountPaisa,
        orderStatus: orders.orderStatus,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .where(eq(orders.id, input.orderId))
      .limit(1);

    if (lockedOrderRows.length === 0) {
      return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Original order not found' };
    }

    const ord = lockedOrderRows[0];
    const orderShopId = Number(ord.shopId);

    if (actor.role === 'seller') {
      if (!actor.shopId || actor.shopId <= 0) {
        return {
          ok: false as const,
          status: 403,
          code: 'SHOP_NOT_ASSIGNED',
          error: 'No active shop is assigned to this shopkeeper account.',
        };
      }
      if (orderShopId !== actor.shopId || (input.shopId && input.shopId !== actor.shopId)) {
        await writeAuditLog(
          {
            shopId: actor.shopId,
            userId: actor.id,
            userRole: actor.role,
            action: 'CROSS_SHOP_ACCESS_DENIED',
            actionResult: 'denied',
            entityType: 'order',
            entityId: input.orderId,
            newValues: {
              recordShopId: orderShopId,
              requestedShopId: input.shopId ?? null,
              actorShopId: actor.shopId,
            },
            ipAddress: ipAddress || null,
          },
          tx
        ).catch(() => {});
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Order belongs to another shop.',
        };
      }
    } else if (
      (input.shopId && orderShopId !== input.shopId) ||
      (actor.shopId && orderShopId !== actor.shopId)
    ) {
      return {
        ok: false as const,
        status: 403,
        code: 'CROSS_SHOP_ACCESS_DENIED',
        error: 'Access denied: Order belongs to another shop.',
      };
    }

    await assertShopActiveForWrite(tx, orderShopId, actor);

    if (ord.orderStatus === 'cancelled') {
      return {
        ok: false as const,
        status: 400,
        code: 'ORDER_CANCELLED',
        error: 'Cannot process a return against a cancelled order',
      };
    }

    const allOrderItems = await tx
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, input.orderId))
      .orderBy(asc(orderItems.id));

    const orderItemById = new Map(allOrderItems.map((oi) => [oi.id, oi]));
    const orderItemIds = allOrderItems.map((oi) => oi.id);

    const priorReturnItems =
      orderItemIds.length > 0
        ? await tx
            .select({
              orderItemId: returnItems.orderItemId,
              refundAmountPaisa: returnItems.refundAmountPaisa,
              allocatedDiscountPaisa: returnItems.allocatedDiscountPaisa,
            })
            .from(returnItems)
            .where(inArray(returnItems.orderItemId, orderItemIds))
        : [];

    const priorRefundByItem = new Map<number, number>();
    const priorDiscountByItem = new Map<number, number>();
    for (const pri of priorReturnItems) {
      priorRefundByItem.set(
        pri.orderItemId,
        (priorRefundByItem.get(pri.orderItemId) || 0) + pri.refundAmountPaisa
      );
      priorDiscountByItem.set(
        pri.orderItemId,
        (priorDiscountByItem.get(pri.orderItemId) || 0) + pri.allocatedDiscountPaisa
      );
    }

    let totalReturnValuePaisa = 0;
    const preparedLines: Array<{
      orderItem: (typeof allOrderItems)[number];
      returnQty: number;
      disposition: ReturnDisposition;
      lineRefundPaisa: number;
      lineAllocatedDiscountPaisa: number;
      netReturnUnitAmountPaisa: number;
    }> = [];

    for (const reqItem of requestedItems) {
      const oi = orderItemById.get(reqItem.orderItemId);
      if (!oi) {
        return {
          ok: false as const,
          status: 400,
          code: 'INVALID_ORDER_ITEM',
          error: `Order item #${reqItem.orderItemId} does not belong to order ${ord.invoiceNumber}`,
        };
      }

      const remainingQty = subQty(oi.quantity, oi.returnedQty);
      const reqQty = normalizeQty(reqItem.quantity);
      if (compareQty(remainingQty, 0) <= 0) {
        return {
          ok: false as const,
          status: 400,
          code: 'ITEM_ALREADY_RETURNED',
          error: `"${oi.productNameSnapshot}" has already been fully returned`,
        };
      }
      if (compareQty(reqQty, remainingQty) > 0) {
        return {
          ok: false as const,
          status: 400,
          code: 'EXCEEDS_RETURNABLE_QTY',
          error: `Cannot return ${formatQty(reqQty)} units of "${oi.productNameSnapshot}"; only ${formatQty(remainingQty)} remaining returnable`,
        };
      }

      const alreadyRefunded = priorRefundByItem.get(oi.id) || 0;
      const remainingLineValue = Math.max(0, oi.netLineTotalPaisa - alreadyRefunded);

      const alreadyReturnedDiscount = priorDiscountByItem.get(oi.id) || 0;
      const remainingLineDiscount = Math.max(0, oi.allocatedDiscountPaisa - alreadyReturnedDiscount);

      let lineRefundPaisa = 0;
      let lineAllocatedDiscountPaisa = 0;
      if (compareQty(reqQty, remainingQty) === 0) {
        lineRefundPaisa = remainingLineValue;
        lineAllocatedDiscountPaisa = remainingLineDiscount;
      } else {
        lineRefundPaisa = Math.min(
          remainingLineValue,
          allocateProportionalPaisa(oi.netLineTotalPaisa, reqQty, oi.quantity)
        );
        lineAllocatedDiscountPaisa = Math.min(
          remainingLineDiscount,
          allocateProportionalPaisa(oi.allocatedDiscountPaisa, reqQty, oi.quantity)
        );
      }

      const reqMilli = Math.max(1, toMilliQty(reqQty));
      const netReturnUnitAmountPaisa = Math.round((lineRefundPaisa * 1000) / reqMilli);

      totalReturnValuePaisa += lineRefundPaisa;
      preparedLines.push({
        orderItem: oi,
        returnQty: reqQty,
        disposition: reqItem.disposition,
        lineRefundPaisa,
        lineAllocatedDiscountPaisa,
        netReturnUnitAmountPaisa,
      });
    }

    const prevReturnedTotal = Number(ord.returnedAmountPaisa);
    const grandTotalPaisa = Number(ord.grandTotalPaisa);
    const maxEligibleItemsTotalPaisa = allOrderItems.reduce(
      (sum, oi) => sum + oi.netLineTotalPaisa,
      0
    );
    const newReturnedTotal = prevReturnedTotal + totalReturnValuePaisa;

    if (newReturnedTotal > maxEligibleItemsTotalPaisa || newReturnedTotal > grandTotalPaisa) {
      return {
        ok: false as const,
        status: 400,
        code: 'EXCEEDS_ORDER_VALUE',
        error: 'Cumulative return amount exceeds eligible original order item value',
      };
    }

    if (input.initialRefund && input.initialRefund.amountPkr > totalReturnValuePaisa) {
      return {
        ok: false as const,
        status: 400,
        code: 'REFUND_EXCEEDS_RETURN_VALUE',
        error: 'Initial refund amount cannot exceed the total return value',
      };
    }

    if (input.initialRefund && input.initialRefund.amountPkr > 0) {
      const [settingsRow] = await tx
        .select({ supportedRefundMethods: shopSettings.supportedRefundMethods })
        .from(shopSettings)
        .where(eq(shopSettings.shopId, orderShopId))
        .limit(1);
      if (
        settingsRow?.supportedRefundMethods?.length &&
        !settingsRow.supportedRefundMethods.includes(input.initialRefund.refundMethod)
      ) {
        return {
          ok: false as const,
          status: 400,
          code: 'REFUND_METHOD_DISABLED',
          error: `Refund method "${input.initialRefund.refundMethod}" is disabled in shop Returns & Refund Settings`,
        };
      }
    }

    // Lock products in sorted productId order to avoid deadlocks when restocking/recording movements
    const sortedLines = [...preparedLines].sort(
      (a, b) => a.orderItem.productId - b.orderItem.productId
    );

    // Pre-validate batch traceability & expired-batch restock protection BEFORE inserting returns
    const todayYmd = todayKarachiYmd();
    const lockedSaleAllocRows =
      orderItemIds.length > 0
        ? await tx
            .select({
              id: saleBatchAllocations.id,
              orderItemId: saleBatchAllocations.orderItemId,
              productId: saleBatchAllocations.productId,
              batchId: saleBatchAllocations.batchId,
              batchNumberSnapshot: saleBatchAllocations.batchNumberSnapshot,
              expiryDateSnapshot: saleBatchAllocations.expiryDateSnapshot,
              quantityAllocated: saleBatchAllocations.quantityAllocated,
              returnedQuantity: saleBatchAllocations.returnedQuantity,
              unitCostSnapshotPaisa: saleBatchAllocations.unitCostSnapshotPaisa,
            })
            .from(saleBatchAllocations)
            .where(inArray(saleBatchAllocations.orderItemId, orderItemIds))
            .orderBy(asc(saleBatchAllocations.id))
        : [];

    const saleAllocsByOrderItem = new Map<
      number,
      Array<{
        id: number;
        orderItemId: number;
        productId: number;
        batchId: number;
        batchNumberSnapshot: string;
        expiryDateSnapshot: string | null;
        quantityAllocated: number;
        returnedQuantity: number;
        unitCostSnapshotPaisa: number;
      }>
    >();
    for (const r of lockedSaleAllocRows) {
      const oid = Number(r.orderItemId);
      const arr = saleAllocsByOrderItem.get(oid) || [];
      arr.push({
        id: Number(r.id),
        orderItemId: oid,
        productId: Number(r.productId),
        batchId: Number(r.batchId),
        batchNumberSnapshot: r.batchNumberSnapshot,
        expiryDateSnapshot: r.expiryDateSnapshot || null,
        quantityAllocated: Number(r.quantityAllocated),
        returnedQuantity: Number(r.returnedQuantity),
        unitCostSnapshotPaisa: Number(r.unitCostSnapshotPaisa || 0),
      });
      saleAllocsByOrderItem.set(oid, arr);
    }

    type BatchReturnSlice = {
      saleBatchAllocationId: number;
      batchId: number;
      batchNumber: string;
      expiryDate: string | null;
      quantity: number;
      unitCostSnapshotPaisa: number;
      batchStatusBefore: string;
    };

    const slicesByOrderItem = new Map<number, BatchReturnSlice[]>();
    const lockedBatchesById = new Map<
      number,
      { id: number; batchNumber: string; remainingQuantity: number; expiryDate: string | null; status: string }
    >();

    for (const line of sortedLines) {
      const allocs = saleAllocsByOrderItem.get(line.orderItem.id) || [];
      if (allocs.length === 0) {
        slicesByOrderItem.set(line.orderItem.id, []);
        continue;
      }

      let needed = line.returnQty;
      const lineSlices: BatchReturnSlice[] = [];
      for (const alloc of allocs) {
        if (compareQty(needed, 0) <= 0) break;
        const availableToReturn = Math.max(0, subQty(alloc.quantityAllocated, alloc.returnedQuantity));
        if (compareQty(availableToReturn, 0) <= 0) continue;

        let batchRow = lockedBatchesById.get(alloc.batchId);
        if (!batchRow) {
          const batchLockRows = await tx
            .select({
              id: inventoryBatches.id,
              batchNumber: inventoryBatches.batchNumber,
              remainingQuantity: inventoryBatches.remainingQuantity,
              expiryDate: inventoryBatches.expiryDate,
              status: inventoryBatches.status,
            })
            .from(inventoryBatches)
            .where(eq(inventoryBatches.id, alloc.batchId))
            .limit(1);
          if (batchLockRows.length > 0) {
            const br = batchLockRows[0];
            batchRow = {
              id: Number(br.id),
              batchNumber: br.batchNumber,
              remainingQuantity: Number(br.remainingQuantity),
              expiryDate: br.expiryDate || null,
              status: br.status,
            };
            lockedBatchesById.set(batchRow.id, batchRow);
          }
        }

        const effectiveExpiry = batchRow?.expiryDate ?? alloc.expiryDateSnapshot ?? null;
        const isExpiredBatch =
          batchRow?.status === 'expired' || isBatchExpiredYmd(effectiveExpiry, todayYmd);

        if (line.disposition === 'restock' && isExpiredBatch) {
          throw new ReturnAbortError({
            ok: false,
            status: 400,
            code: 'EXPIRED_BATCH_RESTOCK_FORBIDDEN',
            error: `Batch ${alloc.batchNumberSnapshot} for "${line.orderItem.productNameSnapshot}" is expired (${effectiveExpiry || 'expired'}) and cannot be returned to saleable stock. Select "Expired" or "Damaged" disposition instead.`,
          });
        }

        const take = compareQty(needed, availableToReturn) <= 0 ? needed : availableToReturn;
        lineSlices.push({
          saleBatchAllocationId: alloc.id,
          batchId: alloc.batchId,
          batchNumber: alloc.batchNumberSnapshot,
          expiryDate: effectiveExpiry,
          quantity: take,
          unitCostSnapshotPaisa: alloc.unitCostSnapshotPaisa,
          batchStatusBefore: batchRow?.status || 'active',
        });
        needed = subQty(needed, take);
      }

      slicesByOrderItem.set(line.orderItem.id, lineSlices);
    }

    // Unusual return activity detection (audit visibility for Owner without blocking Sellers)
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const recentSellerReturns = await tx
      .select({ id: returns.id })
      .from(returns)
      .where(
        and(
          eq(returns.shopId, orderShopId),
          eq(returns.sellerId, actor.id),
          gte(returns.createdAt, oneHourAgo)
        )
      );

    const flagReasons: string[] = [];
    if (recentSellerReturns.length >= 3) {
      flagReasons.push('High frequency: 3+ returns by staff member within 1 hour');
    }
    if (totalReturnValuePaisa >= 1_000_000) {
      flagReasons.push('High value return (>= Rs. 10,000)');
    }
    const orderAgeDays =
      (Date.now() - toDateValue(ord.createdAt).getTime()) / (1000 * 60 * 60 * 24);
    if (orderAgeDays > 7) {
      flagReasons.push(`Late return (${Math.floor(orderAgeDays)} days after original sale)`);
    }

    const now = new Date();
    const returnNumber = await nextSequenceCode(tx, 'RET', 'returns', 'return_number', {
      shopId: orderShopId,
    });

    const initialRefundAmountPaisa = input.initialRefund ? input.initialRefund.amountPkr : 0;
    const initialRefundStatus: RefundStatus =
      initialRefundAmountPaisa <= 0
        ? 'pending'
        : initialRefundAmountPaisa >= totalReturnValuePaisa
        ? 'refunded'
        : 'partial';

    const [returnRecord] = await tx
      .insert(returns)
      .values({
        shopId: orderShopId,
        returnNumber,
        idempotencyKey: input.idempotencyKey || null,
        orderId: input.orderId,
        invoiceNumber: ord.invoiceNumber,
        sellerId: actor.id,
        customerId: ord.customerId,
        reason: input.reason,
        reasonNote: input.reasonNote?.trim() || null,
        refundMethod: input.initialRefund ? input.initialRefund.refundMethod : 'pending',
        refundStatus: initialRefundStatus,
        totalRefundPaisa: totalReturnValuePaisa,
        refundedAmountPaisa: initialRefundAmountPaisa,
        flaggedForReview: flagReasons.length > 0,
        flagReason: flagReasons.length > 0 ? flagReasons.join('; ') : null,
        notes: input.notes?.trim() || null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    const insertedReturnItems = [];
    const movementSummaries: Array<{
      productId: number;
      sku: string;
      disposition: ReturnDisposition;
      quantity: number;
      quantityChange: number;
      movementType: string;
    }> = [];

    for (const line of sortedLines) {
      const [ri] = await tx
        .insert(returnItems)
        .values({
          returnId: returnRecord.id,
          orderItemId: line.orderItem.id,
          productId: line.orderItem.productId,
          productNameSnapshot: line.orderItem.productNameSnapshot,
          skuSnapshot: line.orderItem.skuSnapshot,
          unitSnapshot: line.orderItem.unitSnapshot,
          quantity: line.returnQty,
          unitSellingPricePaisa: line.orderItem.unitSellingPricePaisa,
          unitPurchaseCostPaisa: line.orderItem.unitPurchaseCostPaisa,
          allocatedDiscountPaisa: line.lineAllocatedDiscountPaisa,
          netReturnUnitAmountPaisa: line.netReturnUnitAmountPaisa,
          refundAmountPaisa: line.lineRefundPaisa,
          disposition: line.disposition,
          createdAt: now,
        })
        .returning();
      insertedReturnItems.push(ri);

      // Update returnedQty on order item without altering original quantity or price snapshots
      await tx
        .update(orderItems)
        .set({ returnedQty: addQty(line.orderItem.returnedQty || 0, line.returnQty) })
        .where(eq(orderItems.id, line.orderItem.id));

      // Handle inventory disposition cleanly via locked balance & traced batches
      const locked = await lockProductAndBalance(tx, line.orderItem.productId);
      const currentQty = locked ? normalizeQty(locked.balance.quantityOnHand) : 0;
      const unitCostSnapshot = line.orderItem.unitPurchaseCostPaisa;
      const totalCostSnapshot = calcAmountPaisaForQty(unitCostSnapshot, line.returnQty);
      const slices = slicesByOrderItem.get(line.orderItem.id) || [];

      if (line.disposition === 'restock') {
        const newQty = addQty(currentQty, line.returnQty);
        await tx
          .update(products)
          .set({ currentQty: newQty, updatedAt: now })
          .where(eq(products.id, line.orderItem.productId));

        await tx
          .update(inventoryBalances)
          .set({ quantityOnHand: newQty, updatedAt: now })
          .where(eq(inventoryBalances.productId, line.orderItem.productId));

        if (slices.length > 0) {
          let runningQty = currentQty;
          for (const slice of slices) {
            await tx
              .update(saleBatchAllocations)
              .set({
                returnedQuantity: sql`ROUND(${saleBatchAllocations.returnedQuantity} + ${slice.quantity}, 3)`,
              })
              .where(eq(saleBatchAllocations.id, slice.saleBatchAllocationId));

            const restockStatus =
              slice.batchStatusBefore === 'quarantined' ? 'quarantined' : 'restocked';

            const batchRow = lockedBatchesById.get(slice.batchId);
            if (batchRow) {
              const nextBatchRem = addQty(batchRow.remainingQuantity, slice.quantity);
              batchRow.remainingQuantity = nextBatchRem;
              const nextBatchStatus =
                batchRow.status === 'quarantined' ? 'quarantined' : 'active';
              batchRow.status = nextBatchStatus;

              await tx
                .update(inventoryBatches)
                .set({
                  remainingQuantity: nextBatchRem,
                  status: nextBatchStatus,
                  updatedAt: now,
                })
                .where(eq(inventoryBatches.id, slice.batchId));
            }

            await tx.insert(returnBatchAllocations).values({
              returnId: returnRecord.id,
              returnItemId: ri.id,
              orderItemId: line.orderItem.id,
              saleBatchAllocationId: slice.saleBatchAllocationId,
              productId: line.orderItem.productId,
              batchId: slice.batchId,
              batchNumberSnapshot: slice.batchNumber,
              quantity: slice.quantity,
              disposition: line.disposition,
              restockStatus,
              createdAt: now,
            });

            const nextRunningQty = addQty(runningQty, slice.quantity);
            await tx.insert(inventoryMovements).values({
              shopId: orderShopId,
              productId: line.orderItem.productId,
              batchId: slice.batchId,
              batchNumberSnapshot: slice.batchNumber,
              movementType: 'return_restock',
              quantityChange: slice.quantity,
              previousQty: runningQty,
              newQty: nextRunningQty,
              unitCostSnapshotPaisa: unitCostSnapshot,
              totalCostPaisa: calcAmountPaisaForQty(unitCostSnapshot, slice.quantity),
              referenceType: 'return',
              referenceId: returnRecord.id,
              reason: `Restocked from return ${returnNumber} (${ord.invoiceNumber})`,
              notes: `Batch ${slice.batchNumber} restocked (+${formatQty(slice.quantity)} ${line.orderItem.unitSnapshot})`,
              userId: actor.id,
              createdAt: now,
            });
            runningQty = nextRunningQty;
          }
        } else {
          // Pre-batch legacy order restock: keep inventory_batches aligned with inventory_balances
          const fallbackBatchRows = await tx
            .select({
              id: inventoryBatches.id,
              batchNumber: inventoryBatches.batchNumber,
              remainingQuantity: inventoryBatches.remainingQuantity,
              expiryDate: inventoryBatches.expiryDate,
              status: inventoryBatches.status,
            })
            .from(inventoryBatches)
            .where(
              and(
                eq(inventoryBatches.productId, line.orderItem.productId),
                inArray(inventoryBatches.status, ['active', 'depleted', 'quarantined']),
                or(
                  isNull(inventoryBatches.expiryDate),
                  gte(inventoryBatches.expiryDate, todayYmd)
                )
              )
            )
            .orderBy(
              sqlNullsFirstDesc(inventoryBatches.expiryDate),
              desc(inventoryBatches.id)
            )
            .limit(1);
          let targetBatchId: number | null = null;
          let targetBatchNumber: string | null = null;
          if (fallbackBatchRows.length > 0) {
            const fb = fallbackBatchRows[0];
            targetBatchId = Number(fb.id);
            targetBatchNumber = fb.batchNumber;
            await tx
              .update(inventoryBatches)
              .set({
                remainingQuantity: addQty(Number(fb.remainingQuantity), line.returnQty),
                status: fb.status === 'quarantined' ? 'quarantined' : 'active',
                updatedAt: now,
              })
              .where(eq(inventoryBatches.id, targetBatchId));
          } else {
            const [createdRetBatch] = await tx
              .insert(inventoryBatches)
              .values({
                shopId: orderShopId,
                batchNumber: `LEGACY-RET-${returnNumber}`,
                productId: line.orderItem.productId,
                manufacturingDate: null,
                expiryDate: null,
                receivedDate: now,
                initialQuantity: line.returnQty,
                remainingQuantity: line.returnQty,
                unitCostSnapshotPaisa: unitCostSnapshot,
                status: 'active',
                isLegacy: true,
                notes: `Restocked pre-batch return ${returnNumber} (${ord.invoiceNumber})`,
                createdAt: now,
                updatedAt: now,
              })
              .returning();
            targetBatchId = createdRetBatch.id;
            targetBatchNumber = createdRetBatch.batchNumber;
          }

          await tx.insert(inventoryMovements).values({
            shopId: orderShopId,
            productId: line.orderItem.productId,
            batchId: targetBatchId,
            batchNumberSnapshot: targetBatchNumber,
            movementType: 'return_restock',
            quantityChange: line.returnQty,
            previousQty: currentQty,
            newQty,
            unitCostSnapshotPaisa: unitCostSnapshot,
            totalCostPaisa: totalCostSnapshot,
            referenceType: 'return',
            referenceId: returnRecord.id,
            reason: `Restocked from return ${returnNumber} (${ord.invoiceNumber})`,
            notes: `Saleable return restocked (+${formatQty(line.returnQty)} ${line.orderItem.unitSnapshot})`,
            userId: actor.id,
            createdAt: now,
          });
        }

        movementSummaries.push({
          productId: line.orderItem.productId,
          sku: line.orderItem.skuSnapshot,
          disposition: line.disposition,
          quantity: line.returnQty,
          quantityChange: line.returnQty,
          movementType: 'return_restock',
        });
      } else {
        const movementType = line.disposition === 'expired' ? 'return_expired' : 'return_damaged';
        const dispLabel = line.disposition === 'expired' ? 'Expired' : 'Damaged';

        if (slices.length > 0) {
          for (const slice of slices) {
            await tx
              .update(saleBatchAllocations)
              .set({
                returnedQuantity: sql`ROUND(${saleBatchAllocations.returnedQuantity} + ${slice.quantity}, 3)`,
              })
              .where(eq(saleBatchAllocations.id, slice.saleBatchAllocationId));

            await tx.insert(returnBatchAllocations).values({
              returnId: returnRecord.id,
              returnItemId: ri.id,
              orderItemId: line.orderItem.id,
              saleBatchAllocationId: slice.saleBatchAllocationId,
              productId: line.orderItem.productId,
              batchId: slice.batchId,
              batchNumberSnapshot: slice.batchNumber,
              quantity: slice.quantity,
              disposition: line.disposition,
              restockStatus: 'non_saleable',
              createdAt: now,
            });

            await tx.insert(inventoryMovements).values({
              shopId: orderShopId,
              productId: line.orderItem.productId,
              batchId: slice.batchId,
              batchNumberSnapshot: slice.batchNumber,
              movementType,
              quantityChange: 0,
              previousQty: currentQty,
              newQty: currentQty,
              unitCostSnapshotPaisa: unitCostSnapshot,
              totalCostPaisa: calcAmountPaisaForQty(unitCostSnapshot, slice.quantity),
              referenceType: 'return',
              referenceId: returnRecord.id,
              reason: `${dispLabel} customer return ${returnNumber} (${ord.invoiceNumber})`,
              notes: `Not restocked (${dispLabel}, batch ${slice.batchNumber}): ${formatQty(slice.quantity)} ${line.orderItem.unitSnapshot}`,
              userId: actor.id,
              createdAt: now,
            });
          }
        } else {
          await tx.insert(inventoryMovements).values({
            shopId: orderShopId,
            productId: line.orderItem.productId,
            movementType,
            quantityChange: 0,
            previousQty: currentQty,
            newQty: currentQty,
            unitCostSnapshotPaisa: unitCostSnapshot,
            totalCostPaisa: totalCostSnapshot,
            referenceType: 'return',
            referenceId: returnRecord.id,
            reason: `${dispLabel} customer return ${returnNumber} (${ord.invoiceNumber})`,
            notes: `Not restocked (${dispLabel}): ${formatQty(line.returnQty)} ${line.orderItem.unitSnapshot}`,
            userId: actor.id,
            createdAt: now,
          });
        }

        movementSummaries.push({
          productId: line.orderItem.productId,
          sku: line.orderItem.skuSnapshot,
          disposition: line.disposition,
          quantity: line.returnQty,
          quantityChange: 0,
          movementType,
        });
      }
    }

    // Capture pre-refund order receivable/overpayment snapshot for exact double-entry journal attribution
    const priorRefundPaymentsBefore = await tx
      .select({ amountPaisa: payments.amountPaisa })
      .from(payments)
      .where(
        and(
          eq(payments.orderId, input.orderId),
          inArray(payments.transactionType, ['refund', 'store_credit'])
        )
      );
    const priorActualRefundsOutBeforeThis = priorRefundPaymentsBefore.reduce(
      (s, p) => s + p.amountPaisa,
      0
    );
    const effectivePaidBeforeReturn = Math.max(
      0,
      Number(ord.paidAmountPaisa) - priorActualRefundsOutBeforeThis
    );
    const netOrderBeforeReturn = Math.max(0, grandTotalPaisa - prevReturnedTotal);
    const unpaidOrderReceivableBeforeReturnPaisa = Math.max(
      0,
      netOrderBeforeReturn - effectivePaidBeforeReturn
    );
    const restockedCostPaisa = sortedLines.reduce(
      (s, l) =>
        l.disposition === 'restock'
          ? s + calcAmountPaisaForQty(l.orderItem.unitPurchaseCostPaisa, l.returnQty)
          : s,
      0
    );

    await postReturnJournalInTx(tx, {
      shopId: orderShopId,
      returnId: returnRecord.id,
      returnNumber,
      invoiceNumber: ord.invoiceNumber,
      returnDate: now,
      totalReturnValuePaisa,
      restockedCostPaisa,
      unpaidOrderReceivableBeforeReturnPaisa,
      createdBy: actor.id,
    });

    // Record optional initial refund transaction atomically if supplied
    const createdRefunds = [];
    let newActualRefundsOutDelta = 0;

    if (input.initialRefund && initialRefundAmountPaisa > 0) {
      const refIdemKey =
        input.initialRefund.idempotencyKey ||
        (input.idempotencyKey ? `${input.idempotencyKey}-rfd` : null);
      const refundNumber = await nextSequenceCode(tx, 'RFD', 'refunds', 'refund_number', {
        shopId: orderShopId,
      });
      const [refundRow] = await tx
        .insert(refunds)
        .values({
          shopId: orderShopId,
          refundNumber,
          returnId: returnRecord.id,
          orderId: input.orderId,
          customerId: ord.customerId,
          amountPaisa: initialRefundAmountPaisa,
          refundMethod: input.initialRefund.refundMethod,
          status: 'completed',
          referenceNumber: input.initialRefund.referenceNumber?.trim() || null,
          idempotencyKey: refIdemKey,
          processedByUserId: actor.id,
          notes:
            input.initialRefund.notes?.trim() ||
            `Initial refund for ${returnNumber} (${ord.invoiceNumber})`,
          refundedAt: now,
          createdAt: now,
        })
        .returning();
      createdRefunds.push(refundRow);

      const isStoreCredit = input.initialRefund.refundMethod === 'store_credit';
      const isAdjustment = input.initialRefund.refundMethod === 'balance_adjustment';
      const payNum = await nextSequenceCode(tx, 'PAY', 'payments', 'payment_number', {
        shopId: orderShopId,
      });

      await tx.insert(payments).values({
        shopId: orderShopId,
        paymentNumber: payNum,
        referenceType: 'return',
        referenceId: returnRecord.id,
        orderId: input.orderId,
        returnId: returnRecord.id,
        customerId: ord.customerId,
        paymentMethod: input.initialRefund.refundMethod,
        transactionType: isStoreCredit ? 'store_credit' : isAdjustment ? 'adjustment' : 'refund',
        entryType: isAdjustment ? 'adjustment' : 'reversal',
        amountPaisa: initialRefundAmountPaisa,
        referenceNumber: input.initialRefund.referenceNumber?.trim() || refundNumber,
        idempotencyKey: refIdemKey ? `${refIdemKey}-pay` : null,
        sellerId: actor.id,
        userId: actor.id,
        notes: `Refund ${refundNumber} for return ${returnNumber} (${ord.invoiceNumber})`,
        receivedAt: now,
        createdAt: now,
      });

      if (isStoreCredit) {
        await tx
          .update(customers)
          .set({
            storeCreditPaisa: sql`${customers.storeCreditPaisa} + ${initialRefundAmountPaisa}`,
            updatedAt: now,
          })
          .where(eq(customers.id, ord.customerId));
      }

      if (!isAdjustment) {
        newActualRefundsOutDelta = initialRefundAmountPaisa;
      }

      const netOrderAfterReturnForJe = Math.max(0, grandTotalPaisa - (prevReturnedTotal + totalReturnValuePaisa));
      const overpaidOnOrderBeforeRefundPaisa = Math.max(
        0,
        effectivePaidBeforeReturn - netOrderAfterReturnForJe
      );

      await postRefundJournalInTx(tx, {
        shopId: orderShopId,
        refundId: refundRow.id,
        refundNumber,
        returnNumber,
        invoiceNumber: ord.invoiceNumber,
        refundMethod: input.initialRefund.refundMethod,
        amountPaisa: initialRefundAmountPaisa,
        overpaidOnOrderBeforeRefundPaisa,
        refundedAt: now,
        createdBy: actor.id,
      });
    }

    // Update order returnStatus, returnedAmountPaisa, paymentStatus without modifying invoice snapshot
    const updatedOrderItems = await tx
      .select({ quantity: orderItems.quantity, returnedQty: orderItems.returnedQty })
      .from(orderItems)
      .where(eq(orderItems.orderId, input.orderId));
    const allReturned = updatedOrderItems.every((i) => compareQty(i.returnedQty, i.quantity) >= 0);

    const priorRefundPayments = await tx
      .select({ amountPaisa: payments.amountPaisa })
      .from(payments)
      .where(
        and(
          eq(payments.orderId, input.orderId),
          inArray(payments.transactionType, ['refund', 'store_credit'])
        )
      );
    const totalRefundsOutForOrder = priorRefundPayments.reduce((s, p) => s + p.amountPaisa, 0);
    const paidAmountPaisa = Number(ord.paidAmountPaisa);
    const netOrderAfterReturnPaisa = Math.max(0, grandTotalPaisa - newReturnedTotal);

    const nextPaymentStatus = computeOrderPaymentStatusAfterReturn({
      paidAmountPaisa,
      priorActualRefundsOutPaisa: totalRefundsOutForOrder,
      netOrderAfterReturnPaisa,
    });

    await tx
      .update(orders)
      .set({
        returnedAmountPaisa: newReturnedTotal,
        returnStatus: allReturned ? 'full' : 'partial',
        paymentStatus: nextPaymentStatus,
        updatedAt: now,
      })
      .where(eq(orders.id, input.orderId));

    await writeAuditLog(
      {
        shopId: orderShopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'RETURN_CREATED',
        entityType: 'return',
        entityId: returnRecord.id,
        newValues: {
          shopId: orderShopId,
          returnNumber,
          orderId: input.orderId,
          invoiceNumber: ord.invoiceNumber,
          reason: input.reason,
          reasonNote: input.reasonNote || null,
          totalReturnValuePaisa,
          refundStatus: initialRefundStatus,
          refundedAmountPaisa: initialRefundAmountPaisa,
          flaggedForReview: returnRecord.flaggedForReview,
          flagReason: returnRecord.flagReason,
          items: preparedLines.map((l) => ({
            productId: l.orderItem.productId,
            sku: l.orderItem.skuSnapshot,
            quantity: l.returnQty,
            disposition: l.disposition,
            refundAmountPaisa: l.lineRefundPaisa,
          })),
        },
        ipAddress: ipAddress || null,
      },
      tx
    );

    await writeAuditLog(
      {
        shopId: orderShopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'RETURN_INVENTORY_MOVED',
        entityType: 'return',
        entityId: returnRecord.id,
        newValues: {
          shopId: orderShopId,
          returnNumber,
          movements: movementSummaries,
        },
        ipAddress: ipAddress || null,
      },
      tx
    );

    if (createdRefunds.length > 0) {
      const rfd = createdRefunds[0];
      await writeAuditLog(
        {
          shopId: orderShopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'REFUND_RECORDED',
          entityType: 'refund',
          entityId: rfd.id,
          newValues: {
            shopId: orderShopId,
            refundNumber: rfd.refundNumber,
            returnId: returnRecord.id,
            returnNumber,
            amountPaisa: rfd.amountPaisa,
            refundMethod: rfd.refundMethod,
            newRefundedTotalPaisa: initialRefundAmountPaisa,
            refundStatus: initialRefundStatus,
            cashOutDeltaPaisa: newActualRefundsOutDelta,
          },
          ipAddress: ipAddress || null,
        },
        tx
      );
    }

      return {
        ok: true as const,
        status: 201 as const,
        returnRecord: {
          ...returnRecord,
          remainingRefundablePaisa: Math.max(0, returnRecord.totalRefundPaisa - returnRecord.refundedAmountPaisa),
        },
        items: sanitizeReturnItemsForRole(insertedReturnItems, actor.role),
        refunds: createdRefunds,
        deduplicated: false,
        _productIds: preparedLines.map((l) => l.orderItem.productId),
      };
    });

    if (
      txRes.ok &&
      !txRes.deduplicated &&
      '_productIds' in txRes &&
      Array.isArray(txRes._productIds)
    ) {
      await triggerReturnCreatedNotificationSafe({
        shopId: txRes.returnRecord.shopId,
        returnId: txRes.returnRecord.id,
        returnNumber: txRes.returnRecord.returnNumber,
        invoiceNumber: txRes.returnRecord.invoiceNumber,
        sellerId: txRes.returnRecord.sellerId,
        totalRefundPaisa: txRes.returnRecord.totalRefundPaisa,
        refundedAmountPaisa: txRes.returnRecord.refundedAmountPaisa,
        refundStatus: txRes.returnRecord.refundStatus,
        flaggedForReview: txRes.returnRecord.flaggedForReview,
        flagReason: txRes.returnRecord.flagReason,
        productIds: txRes._productIds,
      });
      const { _productIds: _omitted, ...clean } = txRes;
      void _omitted;
      return clean;
    }
    return txRes;
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    if (err instanceof ReturnAbortError) {
      return err.payload;
    }
    throw err;
  }
}

export async function listReturns(
  actor: ReturnActor,
  params: {
    q?: string;
    preset: string;
    start?: string;
    end?: string;
    sellerId?: number;
    shopId?: number | null;
    shopIds?: number[] | null;
    ownOnly?: boolean;
    reason?: string;
    refundStatus: 'all' | RefundStatus;
    flagged?: boolean;
    page: number;
    pageSize: number;
  }
) {
  const db = getRuntimeDb();
  const { customers, orders, returns, shops, users } = getRuntimeTables();
  const conditions: SQL[] = [];

  if (actor.role === 'seller') {
    if (actor.shopId && params.shopId && params.shopId !== actor.shopId) {
      await writeAuditLog({
        shopId: actor.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'return',
        entityId: 'list',
        newValues: { requestedShopId: params.shopId, actorShopId: actor.shopId },
      }).catch(() => {});
      throw new ShopAccessError(
        403,
        'CROSS_SHOP_ACCESS_DENIED',
        'Access denied: Shopkeepers can only view returns for their assigned shop.'
      );
    }
    const effShopId = actor.shopId ?? params.shopId ?? null;
    if (effShopId) {
      conditions.push(eq(returns.shopId, effShopId));
      if (params.ownOnly) {
        conditions.push(eq(returns.sellerId, actor.id));
      } else if (params.sellerId) {
        conditions.push(eq(returns.sellerId, params.sellerId));
      }
    } else {
      conditions.push(eq(returns.sellerId, actor.id));
    }
  } else {
    if (params.shopId && params.shopId > 0) {
      conditions.push(eq(returns.shopId, params.shopId));
    } else if (params.shopIds && params.shopIds.length > 0) {
      conditions.push(inArray(returns.shopId, params.shopIds));
    }
    if (params.sellerId) {
      conditions.push(eq(returns.sellerId, params.sellerId));
    }
  }

  if (params.preset && params.preset !== 'all') {
    const bounds = getDateRangeBounds(params.preset, params.start, params.end);
    conditions.push(gte(returns.createdAt, bounds.start));
    conditions.push(lte(returns.createdAt, bounds.end));
  } else if (params.start && params.end) {
    const bounds = getDateRangeBounds('custom', params.start, params.end);
    conditions.push(gte(returns.createdAt, bounds.start));
    conditions.push(lte(returns.createdAt, bounds.end));
  }

  if (params.reason && params.reason !== 'all') {
    conditions.push(eq(returns.reason, params.reason));
  }

  if (params.refundStatus !== 'all') {
    conditions.push(eq(returns.refundStatus, params.refundStatus));
  }

  if (params.flagged) {
    conditions.push(eq(returns.flaggedForReview, true));
  }

  const q = (params.q || '').trim();
  if (q) {
    const pattern = `%${q}%`;
    const normalizedPhone = normalizeCustomerPhone(q);
    const searchConds: SQL[] = [
      ciLike(returns.returnNumber, pattern),
      ciLike(returns.invoiceNumber, pattern),
      ciLike(orders.orderNumber, pattern),
      ciLike(orders.customerNameSnapshot, pattern),
      ciLike(orders.customerPhoneSnapshot, pattern),
      ciLike(customers.name, pattern),
      ciLike(customers.phone, pattern),
    ];
    if (normalizedPhone) {
      searchConds.push(ciLike(customers.normalizedPhone, `%${normalizedPhone}%`));
    }
    conditions.push(or(...searchConds)!);
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
  const offset = (params.page - 1) * params.pageSize;

  const [countRes, rows, summaryRows] = await Promise.all([
    db
      .select({ total: sqlCountAllInt() })
      .from(returns)
      .innerJoin(orders, eq(returns.orderId, orders.id))
      .innerJoin(customers, eq(returns.customerId, customers.id))
      .where(whereClause),
    db
      .select({
        id: returns.id,
        shopId: returns.shopId,
        shopCode: shops.code,
        shopName: shops.name,
        returnNumber: returns.returnNumber,
        orderId: returns.orderId,
        orderNumber: orders.orderNumber,
        invoiceNumber: returns.invoiceNumber,
        sellerId: returns.sellerId,
        sellerName: users.fullName,
        customerId: returns.customerId,
        customerName: sql<string>`coalesce(${orders.customerNameSnapshot}, ${customers.name})`,
        customerPhone: sql<string | null>`coalesce(${orders.customerPhoneSnapshot}, ${customers.phone})`,
        reason: returns.reason,
        reasonNote: returns.reasonNote,
        refundMethod: returns.refundMethod,
        refundStatus: returns.refundStatus,
        totalRefundPaisa: returns.totalRefundPaisa,
        refundedAmountPaisa: returns.refundedAmountPaisa,
        flaggedForReview: returns.flaggedForReview,
        flagReason: returns.flagReason,
        notes: returns.notes,
        createdAt: returns.createdAt,
        updatedAt: returns.updatedAt,
      })
      .from(returns)
      .leftJoin(shops, eq(returns.shopId, shops.id))
      .innerJoin(orders, eq(returns.orderId, orders.id))
      .innerJoin(users, eq(returns.sellerId, users.id))
      .innerJoin(customers, eq(returns.customerId, customers.id))
      .where(whereClause)
      .orderBy(desc(returns.createdAt), desc(returns.id))
      .limit(params.pageSize)
      .offset(offset),
    db
      .select({
        totalRefundPaisa: returns.totalRefundPaisa,
        refundedAmountPaisa: returns.refundedAmountPaisa,
        refundStatus: returns.refundStatus,
        flaggedForReview: returns.flaggedForReview,
      })
      .from(returns)
      .innerJoin(orders, eq(returns.orderId, orders.id))
      .innerJoin(customers, eq(returns.customerId, customers.id))
      .where(whereClause),
  ]);

  const total = countRes[0]?.total ?? 0;

  let totalValuePaisa = 0;
  let totalRefundedPaisa = 0;
  let pendingCount = 0;
  let partialCount = 0;
  let refundedCount = 0;
  let flaggedCount = 0;

  for (const s of summaryRows) {
    totalValuePaisa += s.totalRefundPaisa;
    totalRefundedPaisa += s.refundedAmountPaisa;
    if (s.refundStatus === 'pending') pendingCount += 1;
    else if (s.refundStatus === 'partial') partialCount += 1;
    else if (s.refundStatus === 'refunded') refundedCount += 1;
    if (s.flaggedForReview) flaggedCount += 1;
  }

  return {
    returns: rows.map((r) => ({
      ...r,
      remainingRefundablePaisa: Math.max(0, r.totalRefundPaisa - r.refundedAmountPaisa),
    })),
    summary: {
      totalReturns: total,
      totalValuePaisa,
      totalRefundedPaisa,
      outstandingRefundPaisa: Math.max(0, totalValuePaisa - totalRefundedPaisa),
      pendingCount,
      partialCount,
      refundedCount,
      flaggedCount: actor.role === 'owner' ? flaggedCount : 0,
    },
    pagination: {
      total,
      page: params.page,
      pageSize: params.pageSize,
      totalPages: Math.max(1, Math.ceil(total / params.pageSize)),
    },
  };
}

export async function getReturnDetail(
  actor: ReturnActor,
  returnId: number,
  shopId?: number | null
) {
  const db = getRuntimeDb();
  const {
    customers,
    inventoryBatches,
    invoices,
    orderItems,
    orders,
    refunds,
    returnBatchAllocations,
    returnItems,
    returns,
    shops,
    users,
  } = getRuntimeTables();
  const rows = await db
    .select({
      id: returns.id,
      shopId: returns.shopId,
      shopCode: shops.code,
      shopName: shops.name,
      returnNumber: returns.returnNumber,
      orderId: returns.orderId,
      orderNumber: orders.orderNumber,
      invoiceNumber: returns.invoiceNumber,
      sellerId: returns.sellerId,
      sellerName: users.fullName,
      customerId: returns.customerId,
      customerName: sql<string>`coalesce(${orders.customerNameSnapshot}, ${customers.name})`,
      customerPhone: sql<string | null>`coalesce(${orders.customerPhoneSnapshot}, ${customers.phone})`,
      reason: returns.reason,
      reasonNote: returns.reasonNote,
      refundMethod: returns.refundMethod,
      refundStatus: returns.refundStatus,
      totalRefundPaisa: returns.totalRefundPaisa,
      refundedAmountPaisa: returns.refundedAmountPaisa,
      flaggedForReview: returns.flaggedForReview,
      flagReason: returns.flagReason,
      notes: returns.notes,
      createdAt: returns.createdAt,
      updatedAt: returns.updatedAt,
      orderGrandTotalPaisa: orders.grandTotalPaisa,
      orderPaidAmountPaisa: orders.paidAmountPaisa,
      orderReturnedAmountPaisa: orders.returnedAmountPaisa,
    })
    .from(returns)
    .leftJoin(shops, eq(returns.shopId, shops.id))
    .innerJoin(orders, eq(returns.orderId, orders.id))
    .innerJoin(users, eq(returns.sellerId, users.id))
    .innerJoin(customers, eq(returns.customerId, customers.id))
    .where(eq(returns.id, returnId))
    .limit(1);

  if (rows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Return record not found' };
  }

  const ret = rows[0];
  if (actor.role === 'seller') {
    const effShop = actor.shopId ?? shopId ?? null;
    if (effShop) {
      if (Number(ret.shopId) !== effShop) {
        await writeAuditLog({
          shopId: effShop,
          userId: actor.id,
          userRole: actor.role,
          action: 'CROSS_SHOP_ACCESS_DENIED',
          actionResult: 'denied',
          entityType: 'return',
          entityId: returnId,
          newValues: { recordShopId: ret.shopId, actorShopId: effShop },
        }).catch(() => {});
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Return record belongs to another shop.',
        };
      }
    } else if (ret.sellerId !== actor.id) {
      return {
        ok: false as const,
        status: 403,
        code: 'FORBIDDEN',
        error: 'Forbidden: You can only view your own return records',
      };
    }
  } else if (shopId && Number(ret.shopId) !== shopId) {
    return {
      ok: false as const,
      status: 403,
      code: 'CROSS_SHOP_ACCESS_DENIED',
      error: 'Access denied: Return record belongs to another shop.',
    };
  }

  const [items, itemBatchAllocs, linkedRefunds, invoiceRows] = await Promise.all([
    db
      .select({
        id: returnItems.id,
        orderItemId: returnItems.orderItemId,
        productId: returnItems.productId,
        productName: sql<string>`coalesce(nullif(${returnItems.productNameSnapshot}, ''), ${orderItems.productNameSnapshot})`,
        sku: sql<string>`coalesce(nullif(${returnItems.skuSnapshot}, ''), ${orderItems.skuSnapshot})`,
        unit: sql<string>`coalesce(nullif(${returnItems.unitSnapshot}, ''), ${orderItems.unitSnapshot})`,
        quantity: returnItems.quantity,
        originalOrderQty: orderItems.quantity,
        unitSellingPricePaisa: returnItems.unitSellingPricePaisa,
        unitPurchaseCostPaisa: returnItems.unitPurchaseCostPaisa,
        allocatedDiscountPaisa: returnItems.allocatedDiscountPaisa,
        netReturnUnitAmountPaisa: returnItems.netReturnUnitAmountPaisa,
        refundAmountPaisa: returnItems.refundAmountPaisa,
        disposition: returnItems.disposition,
        createdAt: returnItems.createdAt,
      })
      .from(returnItems)
      .innerJoin(orderItems, eq(returnItems.orderItemId, orderItems.id))
      .where(eq(returnItems.returnId, returnId))
      .orderBy(asc(returnItems.id)),
    db
      .select({
        id: returnBatchAllocations.id,
        returnItemId: returnBatchAllocations.returnItemId,
        batchId: returnBatchAllocations.batchId,
        batchNumberSnapshot: returnBatchAllocations.batchNumberSnapshot,
        expiryDateSnapshot: inventoryBatches.expiryDate,
        quantity: returnBatchAllocations.quantity,
        disposition: returnBatchAllocations.disposition,
        restockStatus: returnBatchAllocations.restockStatus,
        unitCostSnapshotPaisa: inventoryBatches.unitCostSnapshotPaisa,
      })
      .from(returnBatchAllocations)
      .leftJoin(inventoryBatches, eq(returnBatchAllocations.batchId, inventoryBatches.id))
      .where(eq(returnBatchAllocations.returnId, returnId))
      .orderBy(asc(returnBatchAllocations.id)),
    db
      .select({
        id: refunds.id,
        refundNumber: refunds.refundNumber,
        returnId: refunds.returnId,
        orderId: refunds.orderId,
        amountPaisa: refunds.amountPaisa,
        refundMethod: refunds.refundMethod,
        status: refunds.status,
        referenceNumber: refunds.referenceNumber,
        processedByUserId: refunds.processedByUserId,
        processedByName: users.fullName,
        notes: refunds.notes,
        refundedAt: refunds.refundedAt,
        createdAt: refunds.createdAt,
      })
      .from(refunds)
      .innerJoin(users, eq(refunds.processedByUserId, users.id))
      .where(eq(refunds.returnId, returnId))
      .orderBy(desc(refunds.refundedAt), desc(refunds.id)),
    db
      .select({
        id: invoices.id,
        invoiceNumber: invoices.invoiceNumber,
      })
      .from(invoices)
      .where(eq(invoices.orderId, ret.orderId))
      .limit(1),
  ]);

  const allocsByReturnItem = new Map<
    number,
    Array<{
      id: number;
      batchId: number | null;
      batchNumberSnapshot: string;
      expiryDateSnapshot: string | null;
      quantityReturned: number;
      disposition: string;
      restockStatus: string;
      unitCostSnapshotPaisa?: number;
    }>
  >();
  for (const a of itemBatchAllocs) {
    const list = allocsByReturnItem.get(a.returnItemId) || [];
    list.push({
      id: a.id,
      batchId: a.batchId,
      batchNumberSnapshot: a.batchNumberSnapshot,
      expiryDateSnapshot: a.expiryDateSnapshot ?? null,
      quantityReturned: a.quantity,
      disposition: a.disposition,
      restockStatus: a.restockStatus,
      ...(actor.role === 'owner' && a.unitCostSnapshotPaisa !== null
        ? { unitCostSnapshotPaisa: a.unitCostSnapshotPaisa }
        : {}),
    });
    allocsByReturnItem.set(a.returnItemId, list);
  }

  const remainingRefundablePaisa = Math.max(0, ret.totalRefundPaisa - ret.refundedAmountPaisa);
  const safeItems = sanitizeReturnItemsForRole(items, actor.role).map((item) => ({
    ...item,
    batchAllocations: allocsByReturnItem.get(item.id) || [],
  }));

  return {
    ok: true as const,
    returnRecord: {
      ...ret,
      invoiceId: invoiceRows[0]?.id ?? null,
      remainingRefundablePaisa,
    },
    items: safeItems,
    refunds: linkedRefunds,
  };
}

export async function listReturnRefunds(
  actor: ReturnActor,
  returnId: number,
  shopId?: number | null
) {
  const db = getRuntimeDb();
  const { refunds, returns, users } = getRuntimeTables();
  const retRows = await db
    .select({
      id: returns.id,
      shopId: returns.shopId,
      returnNumber: returns.returnNumber,
      sellerId: returns.sellerId,
      totalRefundPaisa: returns.totalRefundPaisa,
      refundedAmountPaisa: returns.refundedAmountPaisa,
      refundStatus: returns.refundStatus,
    })
    .from(returns)
    .where(eq(returns.id, returnId))
    .limit(1);

  if (retRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Return record not found' };
  }

  const ret = retRows[0];
  if (actor.role === 'seller') {
    const effShop = actor.shopId ?? shopId ?? null;
    if (effShop) {
      if (Number(ret.shopId) !== effShop) {
        await writeAuditLog({
          shopId: effShop,
          userId: actor.id,
          userRole: actor.role,
          action: 'CROSS_SHOP_ACCESS_DENIED',
          actionResult: 'denied',
          entityType: 'return',
          entityId: returnId,
          newValues: { recordShopId: ret.shopId, actorShopId: effShop },
        }).catch(() => {});
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Return record belongs to another shop.',
        };
      }
    } else if (ret.sellerId !== actor.id) {
      return {
        ok: false as const,
        status: 403,
        code: 'FORBIDDEN',
        error: 'Forbidden: You can only view refunds for your own returns',
      };
    }
  } else if (shopId && Number(ret.shopId) !== shopId) {
    return {
      ok: false as const,
      status: 403,
      code: 'CROSS_SHOP_ACCESS_DENIED',
      error: 'Access denied: Return record belongs to another shop.',
    };
  }

  const rows = await db
    .select({
      id: refunds.id,
      refundNumber: refunds.refundNumber,
      returnId: refunds.returnId,
      orderId: refunds.orderId,
      amountPaisa: refunds.amountPaisa,
      refundMethod: refunds.refundMethod,
      status: refunds.status,
      referenceNumber: refunds.referenceNumber,
      processedByUserId: refunds.processedByUserId,
      processedByName: users.fullName,
      notes: refunds.notes,
      refundedAt: refunds.refundedAt,
      createdAt: refunds.createdAt,
    })
    .from(refunds)
    .innerJoin(users, eq(refunds.processedByUserId, users.id))
    .where(eq(refunds.returnId, returnId))
    .orderBy(desc(refunds.refundedAt), desc(refunds.id));

  return {
    ok: true as const,
    returnSummary: {
      ...ret,
      remainingRefundablePaisa: Math.max(0, ret.totalRefundPaisa - ret.refundedAmountPaisa),
    },
    refunds: rows,
  };
}

export async function recordReturnRefund(
  actor: ReturnActor,
  returnId: number,
  input: {
    idempotencyKey?: string;
    amountPkr: number; // already paisa via Zod transform
    refundMethod: RefundMethod;
    referenceNumber?: string | null;
    notes?: string | null;
  },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { customers, orders, payments, refunds, returns, shopSettings } = getRuntimeTables();

  if (input.idempotencyKey) {
    const existing = await db
      .select()
      .from(refunds)
      .where(eq(refunds.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (existing.length > 0) {
      const [retRow] = await db
        .select()
        .from(returns)
        .where(eq(returns.id, existing[0].returnId))
        .limit(1);
      return {
        ok: true as const,
        status: 200 as const,
        refund: existing[0],
        returnRecord: retRow
          ? {
              ...retRow,
              remainingRefundablePaisa: Math.max(
                0,
                retRow.totalRefundPaisa - retRow.refundedAmountPaisa
              ),
            }
          : null,
        deduplicated: true,
      };
    }
  }

  const amountPaisa = input.amountPkr;

  try {
    return await runInRuntimeTransaction(async (tx) => {
    if (input.idempotencyKey) {
      const existingInTx = await tx
        .select()
        .from(refunds)
        .where(eq(refunds.idempotencyKey, input.idempotencyKey))
        .limit(1);
      if (existingInTx.length > 0) {
        const [retRow] = await tx
          .select()
          .from(returns)
          .where(eq(returns.id, existingInTx[0].returnId))
          .limit(1);
        return {
          ok: true as const,
          status: 200 as const,
          refund: existingInTx[0],
          returnRecord: retRow
            ? {
                ...retRow,
                remainingRefundablePaisa: Math.max(
                  0,
                  retRow.totalRefundPaisa - retRow.refundedAmountPaisa
                ),
              }
            : null,
          deduplicated: true,
        };
      }
    }

    // Lock return row to guarantee sequential consistency for concurrent refund attempts
    const lockedReturnRows = await tx
      .select({
        id: returns.id,
        shopId: returns.shopId,
        returnNumber: returns.returnNumber,
        orderId: returns.orderId,
        invoiceNumber: returns.invoiceNumber,
        sellerId: returns.sellerId,
        customerId: returns.customerId,
        totalRefundPaisa: returns.totalRefundPaisa,
        refundedAmountPaisa: returns.refundedAmountPaisa,
        refundStatus: returns.refundStatus,
      })
      .from(returns)
      .where(eq(returns.id, returnId))
      .limit(1);

    if (lockedReturnRows.length === 0) {
      return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Return record not found' };
    }

    const ret = lockedReturnRows[0];
    const returnShopId = Number(ret.shopId);

    if (actor.role === 'seller') {
      if (!actor.shopId || actor.shopId <= 0) {
        return {
          ok: false as const,
          status: 403,
          code: 'SHOP_NOT_ASSIGNED',
          error: 'No active shop is assigned to this shopkeeper account.',
        };
      }
      if (returnShopId !== actor.shopId) {
        await writeAuditLog(
          {
            shopId: actor.shopId,
            userId: actor.id,
            userRole: actor.role,
            action: 'CROSS_SHOP_ACCESS_DENIED',
            actionResult: 'denied',
            entityType: 'return',
            entityId: returnId,
            newValues: { recordShopId: returnShopId, actorShopId: actor.shopId },
            ipAddress: ipAddress || null,
          },
          tx
        ).catch(() => {});
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Return record belongs to another shop.',
        };
      }
    } else if (actor.shopId && returnShopId !== actor.shopId) {
      return {
        ok: false as const,
        status: 403,
        code: 'CROSS_SHOP_ACCESS_DENIED',
        error: 'Access denied: Return record belongs to another shop.',
      };
    }

    await assertShopActiveForWrite(tx, returnShopId, actor);

    const totalReturnValuePaisa = Number(ret.totalRefundPaisa);
    const alreadyRefundedPaisa = Number(ret.refundedAmountPaisa);
    const remainingRefundablePaisa = Math.max(0, totalReturnValuePaisa - alreadyRefundedPaisa);

    if (remainingRefundablePaisa <= 0 || ret.refundStatus === 'refunded') {
      return {
        ok: false as const,
        status: 400,
        code: 'ALREADY_REFUNDED',
        error: 'This return has already been fully refunded',
      };
    }

    if (amountPaisa > remainingRefundablePaisa) {
      return {
        ok: false as const,
        status: 400,
        code: 'EXCEEDS_REFUNDABLE_AMOUNT',
        error: `Refund amount exceeds remaining refundable balance of Rs. ${(
          remainingRefundablePaisa / 100
        ).toFixed(2)}`,
      };
    }

    const [settingsRow] = await tx
      .select({ supportedRefundMethods: shopSettings.supportedRefundMethods })
      .from(shopSettings)
      .where(eq(shopSettings.shopId, returnShopId))
      .limit(1);
    if (
      settingsRow?.supportedRefundMethods?.length &&
      !settingsRow.supportedRefundMethods.includes(input.refundMethod)
    ) {
      return {
        ok: false as const,
        status: 400,
        code: 'REFUND_METHOD_DISABLED',
        error: `Refund method "${input.refundMethod}" is disabled in shop Returns & Refund Settings`,
      };
    }

    // Lock associated order row so paymentStatus remains consistent
    const lockedOrderRows = await tx
      .select({
        id: orders.id,
        grandTotalPaisa: orders.grandTotalPaisa,
        paidAmountPaisa: orders.paidAmountPaisa,
        returnedAmountPaisa: orders.returnedAmountPaisa,
      })
      .from(orders)
      .where(eq(orders.id, ret.orderId))
      .limit(1);
    const ord = lockedOrderRows[0];

    const now = new Date();
    const refundNumber = await nextSequenceCode(tx, 'RFD', 'refunds', 'refund_number', {
      shopId: returnShopId,
    });

    const [createdRefund] = await tx
      .insert(refunds)
      .values({
        shopId: returnShopId,
        refundNumber,
        returnId: ret.id,
        orderId: ret.orderId,
        customerId: ret.customerId,
        amountPaisa,
        refundMethod: input.refundMethod,
        status: 'completed',
        referenceNumber: input.referenceNumber?.trim() || null,
        idempotencyKey: input.idempotencyKey || null,
        processedByUserId: actor.id,
        notes: input.notes?.trim() || null,
        refundedAt: now,
        createdAt: now,
      })
      .returning();

    const priorRefundPaymentsBefore = await tx
      .select({ amountPaisa: payments.amountPaisa })
      .from(payments)
      .where(
        and(
          eq(payments.orderId, ret.orderId),
          inArray(payments.transactionType, ['refund', 'store_credit'])
        )
      );
    const priorActualRefundsOutBeforeThis = priorRefundPaymentsBefore.reduce(
      (s, p) => s + p.amountPaisa,
      0
    );
    const effectivePaidBeforeRefund = Math.max(
      0,
      Number(ord.paidAmountPaisa) - priorActualRefundsOutBeforeThis
    );
    const netOrderAfterReturnForJe = Math.max(
      0,
      Number(ord.grandTotalPaisa) - Number(ord.returnedAmountPaisa)
    );
    const overpaidOnOrderBeforeRefundPaisa = Math.max(
      0,
      effectivePaidBeforeRefund - netOrderAfterReturnForJe
    );

    const isStoreCredit = input.refundMethod === 'store_credit';
    const isAdjustment = input.refundMethod === 'balance_adjustment';
    const payNum = await nextSequenceCode(tx, 'PAY', 'payments', 'payment_number', {
      shopId: returnShopId,
    });

    await tx.insert(payments).values({
      shopId: returnShopId,
      paymentNumber: payNum,
      referenceType: 'return',
      referenceId: ret.id,
      orderId: ret.orderId,
      returnId: ret.id,
      customerId: ret.customerId,
      paymentMethod: input.refundMethod,
      transactionType: isStoreCredit ? 'store_credit' : isAdjustment ? 'adjustment' : 'refund',
      entryType: isAdjustment ? 'adjustment' : 'reversal',
      amountPaisa,
      referenceNumber: input.referenceNumber?.trim() || refundNumber,
      idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}-pay` : null,
      sellerId: actor.id,
      userId: actor.id,
      notes: `Refund ${refundNumber} for ${ret.returnNumber} (${ret.invoiceNumber})`,
      receivedAt: now,
      createdAt: now,
    });

    if (isStoreCredit) {
      await tx
        .update(customers)
        .set({
          storeCreditPaisa: sql`${customers.storeCreditPaisa} + ${amountPaisa}`,
          updatedAt: now,
        })
        .where(eq(customers.id, ret.customerId));
    }

    const newRefundedTotal = alreadyRefundedPaisa + amountPaisa;
    const nextRefundStatus: RefundStatus =
      newRefundedTotal >= totalReturnValuePaisa ? 'refunded' : 'partial';

    const [updatedReturn] = await tx
      .update(returns)
      .set({
        refundedAmountPaisa: newRefundedTotal,
        refundStatus: nextRefundStatus,
        refundMethod: input.refundMethod,
        updatedAt: now,
      })
      .where(eq(returns.id, ret.id))
      .returning();

    const priorRefundPayments = await tx
      .select({ amountPaisa: payments.amountPaisa })
      .from(payments)
      .where(
        and(
          eq(payments.orderId, ret.orderId),
          inArray(payments.transactionType, ['refund', 'store_credit'])
        )
      );
    const totalRefundsOutForOrder = priorRefundPayments.reduce((s, p) => s + p.amountPaisa, 0);
    const nextOrderPaymentStatus = computeOrderPaymentStatusAfterReturn({
      paidAmountPaisa: Number(ord.paidAmountPaisa),
      priorActualRefundsOutPaisa: totalRefundsOutForOrder,
      netOrderAfterReturnPaisa: Math.max(
        0,
        Number(ord.grandTotalPaisa) - Number(ord.returnedAmountPaisa)
      ),
    });

    await postRefundJournalInTx(tx, {
      shopId: returnShopId,
      refundId: createdRefund.id,
      refundNumber,
      returnNumber: ret.returnNumber,
      invoiceNumber: ret.invoiceNumber,
      refundMethod: input.refundMethod,
      amountPaisa,
      overpaidOnOrderBeforeRefundPaisa,
      refundedAt: now,
      createdBy: actor.id,
    });

    await tx
      .update(orders)
      .set({ paymentStatus: nextOrderPaymentStatus, updatedAt: now })
      .where(eq(orders.id, ret.orderId));

    await writeAuditLog(
      {
        shopId: returnShopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'REFUND_RECORDED',
        entityType: 'refund',
        entityId: createdRefund.id,
        newValues: {
          shopId: returnShopId,
          refundNumber,
          returnId: ret.id,
          returnNumber: ret.returnNumber,
          orderId: ret.orderId,
          amountPaisa,
          refundMethod: input.refundMethod,
          referenceNumber: input.referenceNumber || null,
          previousRefundedAmountPaisa: alreadyRefundedPaisa,
          newRefundedAmountPaisa: newRefundedTotal,
        },
        ipAddress: ipAddress || null,
      },
      tx
    );

    if (ret.refundStatus !== nextRefundStatus) {
      await writeAuditLog(
        {
          shopId: returnShopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'REFUND_STATUS_UPDATED',
          entityType: 'return',
          entityId: ret.id,
          previousValues: {
            refundStatus: ret.refundStatus,
            refundedAmountPaisa: alreadyRefundedPaisa,
          },
          newValues: {
            shopId: returnShopId,
            refundStatus: nextRefundStatus,
            refundedAmountPaisa: newRefundedTotal,
          },
          ipAddress: ipAddress || null,
        },
        tx
      );
    }

    return {
      ok: true as const,
      status: 201 as const,
      refund: createdRefund,
      returnRecord: {
        ...updatedReturn,
        remainingRefundablePaisa: Math.max(0, totalReturnValuePaisa - newRefundedTotal),
      },
      deduplicated: false,
    };
  });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    throw err;
  }
}
