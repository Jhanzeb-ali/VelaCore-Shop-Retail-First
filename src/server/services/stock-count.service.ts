import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
} from '../../db/runtime.ts';
import {
  sqlCountAllInt,
  sqlNullsLastAsc,
} from '../../db/dialect.ts';
import { nextSequenceCode } from '../format.ts';
import { writeAuditLog } from '../security.ts';
import { ensureLegacyStockBatches } from './batch.service.ts';
import { lockProductAndBalance } from './inventory.service.ts';
import { postInventoryAdjustmentJournalInTx } from './accounting.service.ts';
import { triggerStockCountCompletedNotificationSafe } from './notification-triggers.service.ts';
import { assertShopActiveForWrite, ShopAccessError } from './shop-scope.service.ts';
import {
  addQty,
  calcAmountPaisaForQty,
  compareQty,
  normalizeQty,
  subQty,
} from '../../shared/catalog.ts';

class StockCountAbortError extends Error {
  readonly payload: {
    ok: false;
    status: number;
    code: string;
    error: string;
    staleItems?: unknown[];
  };

  constructor(payload: {
    ok: false;
    status: number;
    code: string;
    error: string;
    staleItems?: unknown[];
  }) {
    super(payload.error);
    this.payload = payload;
  }
}

export async function listStockCounts(params: {
  status?: string;
  page?: number;
  pageSize?: number;
  shopId?: number | null;
  shopIds?: number[] | null;
}) {
  const db = getRuntimeDb();
  const { categories, shops, stockCounts, users } = getRuntimeTables();

  const page = params.page ?? 1;
  const pageSize = params.pageSize ?? 30;
  const offset = (page - 1) * pageSize;

  const conditions = [];
  if (params.shopId && params.shopId > 0) {
    conditions.push(eq(stockCounts.shopId, params.shopId));
  } else if (params.shopIds && params.shopIds.length > 0) {
    conditions.push(inArray(stockCounts.shopId, params.shopIds));
  }
  if (params.status && params.status !== 'all') {
    conditions.push(eq(stockCounts.status, params.status));
  }
  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [countRes, rows] = await Promise.all([
    db
      .select({ total: sqlCountAllInt() })
      .from(stockCounts)
      .where(whereClause),
    db
      .select({
        id: stockCounts.id,
        shopId: stockCounts.shopId,
        shopCode: shops.code,
        shopName: shops.name,
        countNumber: stockCounts.countNumber,
        status: stockCounts.status,
        scopeType: stockCounts.scopeType,
        categoryId: stockCounts.categoryId,
        categoryName: categories.name,
        notes: stockCounts.notes,
        startedBy: stockCounts.startedBy,
        startedByName: users.fullName,
        startedAt: stockCounts.startedAt,
        completedAt: stockCounts.completedAt,
        cancelledAt: stockCounts.cancelledAt,
        cancelReason: stockCounts.cancelReason,
        totalLines: sql<number>`(SELECT CAST(COUNT(*) AS INTEGER) FROM stock_count_items sci WHERE sci.stock_count_id = ${stockCounts.id})`,
        countedLines: sql<number>`(SELECT CAST(COUNT(*) AS INTEGER) FROM stock_count_items sci WHERE sci.stock_count_id = ${stockCounts.id} AND sci.counted_quantity IS NOT NULL)`,
        varianceLines: sql<number>`(SELECT CAST(COUNT(*) AS INTEGER) FROM stock_count_items sci WHERE sci.stock_count_id = ${stockCounts.id} AND sci.counted_quantity IS NOT NULL AND sci.difference_quantity != 0)`,
        netVarianceQty: sql<number>`COALESCE((SELECT ROUND(SUM(sci.difference_quantity), 3) FROM stock_count_items sci WHERE sci.stock_count_id = ${stockCounts.id}), 0)`,
      })
      .from(stockCounts)
      .leftJoin(shops, eq(stockCounts.shopId, shops.id))
      .leftJoin(categories, eq(stockCounts.categoryId, categories.id))
      .leftJoin(users, eq(stockCounts.startedBy, users.id))
      .where(whereClause)
      .orderBy(desc(stockCounts.createdAt), desc(stockCounts.id))
      .limit(pageSize)
      .offset(offset),
  ]);

  const total = countRes[0]?.total ?? 0;
  return {
    stockCounts: rows,
    pagination: {
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    },
  };
}

export async function createStockCountSession(
  actor: { id: number; role: string; shopId?: number | null },
  input: {
    shopId?: number | null;
    scopeType: 'full' | 'category' | 'custom';
    categoryId?: number | null;
    productIds?: number[];
    notes?: string | null;
    idempotencyKey?: string;
  },
  ipAddress?: string | null
) {
  const targetShopId = actor.role === 'seller' ? (actor.shopId ?? null) : (input.shopId ?? actor.shopId ?? null);
  if (!targetShopId || !Number.isInteger(targetShopId) || targetShopId <= 0) {
    return {
      ok: false as const,
      status: 400,
      code: 'SHOP_REQUIRED_FOR_WRITE',
      error: 'A specific active shop must be selected to start a stock count',
    };
  }

  const db = getRuntimeDb();
  const {
    categories,
    inventoryBalances,
    inventoryBatches,
    products,
    stockCountItems,
    stockCounts,
  } = getRuntimeTables();

  if (input.idempotencyKey) {
    const existing = await db
      .select()
      .from(stockCounts)
      .where(eq(stockCounts.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (existing.length > 0) {
      return {
        ok: true as const,
        status: 200 as const,
        stockCount: existing[0],
        deduplicated: true,
      };
    }
  }

  if (input.scopeType === 'category' && !input.categoryId) {
    return {
      ok: false as const,
      status: 400,
      code: 'CATEGORY_REQUIRED',
      error: 'Select a category for a category-scoped stock count',
    };
  }
  if (input.scopeType === 'custom' && (!input.productIds || input.productIds.length === 0)) {
    return {
      ok: false as const,
      status: 400,
      code: 'PRODUCTS_REQUIRED',
      error: 'Select at least one product for a custom stock count',
    };
  }

  await ensureLegacyStockBatches();

  try {
    return await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, targetShopId, actor);
      if (input.scopeType === 'category' && input.categoryId) {
      const [catRow] = await tx
        .select({ id: categories.id, shopId: categories.shopId })
        .from(categories)
        .where(eq(categories.id, input.categoryId))
        .limit(1);
      if (!catRow) {
        return {
          ok: false as const,
          status: 404,
          code: 'CATEGORY_NOT_FOUND',
          error: 'Selected category was not found',
        };
      }
      if (Number(catRow.shopId) !== targetShopId) {
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_CATEGORY_DENIED',
          error: 'Selected category belongs to another shop.',
        };
      }
    }

    if (input.scopeType === 'custom' && input.productIds && input.productIds.length > 0) {
      const requestedRows = await tx
        .select({ id: products.id, shopId: products.shopId })
        .from(products)
        .where(inArray(products.id, input.productIds));
      const foreign = requestedRows.find((r) => Number(r.shopId) !== targetShopId);
      if (foreign) {
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_PRODUCT_DENIED',
          error: `Product #${foreign.id} belongs to another shop.`,
        };
      }
    }

    const prodConditions = [eq(products.shopId, targetShopId), eq(products.status, 'active')];
    if (input.scopeType === 'category' && input.categoryId) {
      prodConditions.push(eq(products.categoryId, input.categoryId));
    } else if (input.scopeType === 'custom' && input.productIds) {
      prodConditions.push(inArray(products.id, input.productIds));
    }

    const matchingProducts = await tx
      .select({
        id: products.id,
        name: products.name,
        sku: products.sku,
        currentQty: products.currentQty,
        balanceQty: inventoryBalances.quantityOnHand,
      })
      .from(products)
      .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
      .where(and(...prodConditions))
      .orderBy(asc(products.name), asc(products.id));

    if (matchingProducts.length === 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'NO_PRODUCTS_IN_SCOPE',
        error: 'No active products matched the selected stock count scope in this shop',
      };
    }

    const countNumber = await nextSequenceCode(tx, 'CNT', 'stock_counts', 'count_number', {
      shopId: targetShopId,
    });
    const [session] = await tx
      .insert(stockCounts)
      .values({
        shopId: targetShopId,
        countNumber,
        status: 'in_progress',
        scopeType: input.scopeType,
        categoryId: input.scopeType === 'category' ? input.categoryId ?? null : null,
        notes: input.notes?.trim() || null,
        idempotencyKey: input.idempotencyKey || null,
        startedBy: actor.id,
      })
      .returning();

    const pIds = matchingProducts.map((p) => p.id);
    const batches = await tx
      .select()
      .from(inventoryBatches)
      .where(
        and(
          inArray(inventoryBatches.productId, pIds),
          sql`${inventoryBatches.remainingQuantity} > 0`,
          sql`${inventoryBatches.status} IN ('active', 'quarantined', 'expired')`
        )
      )
      .orderBy(
        asc(inventoryBatches.productId),
        sqlNullsLastAsc(inventoryBatches.expiryDate),
        asc(inventoryBatches.id)
      );

    const batchesByProduct = new Map<number, typeof batches>();
    for (const b of batches) {
      const list = batchesByProduct.get(b.productId) || [];
      list.push(b);
      batchesByProduct.set(b.productId, list);
    }

    const itemValues: Array<{
      stockCountId: number;
      productId: number;
      batchId: number | null;
      batchNumberSnapshot: string | null;
      expiryDateSnapshot: string | null;
      expectedQuantity: number;
      countedQuantity: number | null;
      differenceQuantity: number;
    }> = [];
    for (const p of matchingProducts) {
      const pBatches = batchesByProduct.get(p.id) || [];
      if (pBatches.length > 0) {
        for (const b of pBatches) {
          itemValues.push({
            stockCountId: session.id,
            productId: p.id,
            batchId: b.id,
            batchNumberSnapshot: b.batchNumber,
            expiryDateSnapshot: b.expiryDate,
            expectedQuantity: b.remainingQuantity,
            countedQuantity: null,
            differenceQuantity: 0,
          });
        }
      } else {
        const expected = Math.max(0, p.balanceQty ?? p.currentQty);
        itemValues.push({
          stockCountId: session.id,
          productId: p.id,
          batchId: null,
          batchNumberSnapshot: null,
          expiryDateSnapshot: null,
          expectedQuantity: expected,
          countedQuantity: null,
          differenceQuantity: 0,
        });
      }
    }

    if (itemValues.length > 0) {
      await tx.insert(stockCountItems).values(itemValues);
    }

    await writeAuditLog(
      {
        shopId: targetShopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'STOCK_COUNT_STARTED',
        entityType: 'stock_count',
        entityId: session.id,
        newValues: {
          shopId: targetShopId,
          countNumber,
          scopeType: input.scopeType,
          categoryId: input.categoryId ?? null,
          lineCount: itemValues.length,
        },
        ipAddress,
      },
      tx
    );

    return {
      ok: true as const,
      status: 201 as const,
      stockCount: session,
      lineCount: itemValues.length,
      deduplicated: false,
    };
    });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.status, code: err.code, error: err.message };
    }
    throw err;
  }
}

export async function getStockCountDetail(
  countId: number,
  shopId?: number | null,
  actor?: { id: number; role: string; ipAddress?: string | null }
) {
  const db = getRuntimeDb();
  const {
    categories,
    inventoryBalances,
    inventoryBatches,
    products,
    shops,
    stockCountItems,
    stockCounts,
    users,
  } = getRuntimeTables();

  const sessions = await db
    .select({
      id: stockCounts.id,
      shopId: stockCounts.shopId,
      shopCode: shops.code,
      shopName: shops.name,
      countNumber: stockCounts.countNumber,
      status: stockCounts.status,
      scopeType: stockCounts.scopeType,
      categoryId: stockCounts.categoryId,
      categoryName: categories.name,
      notes: stockCounts.notes,
      startedBy: stockCounts.startedBy,
      startedByName: users.fullName,
      startedAt: stockCounts.startedAt,
      completedBy: stockCounts.completedBy,
      completedAt: stockCounts.completedAt,
      cancelledBy: stockCounts.cancelledBy,
      cancelledAt: stockCounts.cancelledAt,
      cancelReason: stockCounts.cancelReason,
    })
    .from(stockCounts)
    .leftJoin(shops, eq(stockCounts.shopId, shops.id))
    .leftJoin(categories, eq(stockCounts.categoryId, categories.id))
    .leftJoin(users, eq(stockCounts.startedBy, users.id))
    .where(eq(stockCounts.id, countId))
    .limit(1);

  if (sessions.length === 0) return null;
  const session = sessions[0];

  if (shopId && Number(session.shopId) !== shopId) {
    if (actor?.role === 'seller') {
      await writeAuditLog({
        shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'stock_count',
        entityId: countId,
        newValues: { requestedId: countId, recordShopId: session.shopId, actorShopId: shopId },
        ipAddress: actor.ipAddress ?? null,
      }).catch(() => {});
    }
    throw new ShopAccessError(
      403,
      'CROSS_SHOP_ACCESS_DENIED',
      'Access denied: Stock count belongs to another shop.'
    );
  }

  const items = await db
    .select({
      id: stockCountItems.id,
      stockCountId: stockCountItems.stockCountId,
      productId: stockCountItems.productId,
      productName: products.name,
      sku: products.sku,
      unit: products.unit,
      categoryName: categories.name,
      batchId: stockCountItems.batchId,
      batchNumberSnapshot: stockCountItems.batchNumberSnapshot,
      expiryDateSnapshot: stockCountItems.expiryDateSnapshot,
      batchStatus: inventoryBatches.status,
      liveBatchRemainingQty: inventoryBatches.remainingQuantity,
      liveProductOnHandQty: sql<number>`COALESCE(${inventoryBalances.quantityOnHand}, ${products.currentQty})`,
      wacPaisa: sql<number>`COALESCE(${inventoryBalances.weightedAverageCostPaisa}, ${products.purchasePricePaisa})`,
      expectedQuantity: stockCountItems.expectedQuantity,
      countedQuantity: stockCountItems.countedQuantity,
      differenceQuantity: stockCountItems.differenceQuantity,
      concurrentMovementDetected: stockCountItems.concurrentMovementDetected,
      currentSystemQtyAtConfirm: stockCountItems.currentSystemQtyAtConfirm,
      adjustmentReason: stockCountItems.adjustmentReason,
      notes: stockCountItems.notes,
      appliedMovementId: stockCountItems.appliedMovementId,
    })
    .from(stockCountItems)
    .innerJoin(products, eq(stockCountItems.productId, products.id))
    .leftJoin(categories, eq(products.categoryId, categories.id))
    .leftJoin(inventoryBatches, eq(stockCountItems.batchId, inventoryBatches.id))
    .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
    .where(eq(stockCountItems.stockCountId, countId))
    .orderBy(asc(products.name), asc(stockCountItems.id));

  const isOwner = actor?.role === 'owner';

  const enrichedItems = items.map((it) => {
    const liveSystemQty = normalizeQty(
      it.batchId !== null ? Number(it.liveBatchRemainingQty ?? 0) : Number(it.liveProductOnHandQty ?? 0)
    );
    const hasLiveDrift =
      session.status === 'in_progress' && compareQty(liveSystemQty, it.expectedQuantity) !== 0;
    const rawDiffPaisa =
      it.countedQuantity !== null
        ? calcAmountPaisaForQty(Math.max(0, Number(it.wacPaisa || 0)), Math.abs(it.differenceQuantity))
        : 0;
    const variancePaisa =
      it.differenceQuantity < 0 ? -rawDiffPaisa : rawDiffPaisa;
    if (!isOwner) {
      const { wacPaisa: _hiddenWac, ...safeItem } = it;
      void _hiddenWac;
      return {
        ...safeItem,
        liveSystemQty,
        hasLiveDrift,
      };
    }
    return {
      ...it,
      liveSystemQty,
      hasLiveDrift,
      varianceCostImpactPaisa: variancePaisa,
    };
  });

  return {
    stockCount: session,
    items: enrichedItems,
  };
}

export async function updateStockCountItems(
  actor: { id: number; role: string; shopId?: number | null },
  countId: number,
  input: {
    notes?: string | null;
    items: Array<{
      itemId: number;
      countedQuantity: number | null;
      adjustmentReason?: string | null;
      notes?: string | null;
    }>;
  },
  ipAddress?: string | null
) {
  const { stockCountItems, stockCounts } = getRuntimeTables();

  let txRes;
  try {
    txRes = await runInRuntimeTransaction(async (tx) => {
      const locked = await tx
        .select({ id: stockCounts.id, shopId: stockCounts.shopId, status: stockCounts.status })
        .from(stockCounts)
        .where(eq(stockCounts.id, countId))
        .limit(1);
      if (locked.length === 0) {
        return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Stock count session not found' };
      }
      const sc = locked[0];
      if (actor.shopId && Number(sc.shopId) !== actor.shopId) {
        if (actor.role === 'seller') {
          await writeAuditLog({
            shopId: actor.shopId,
            userId: actor.id,
            userRole: actor.role,
            action: 'CROSS_SHOP_ACCESS_DENIED',
            actionResult: 'denied',
            entityType: 'stock_count',
            entityId: countId,
            newValues: { recordShopId: sc.shopId, actorShopId: actor.shopId },
            ipAddress,
          }).catch(() => {});
        }
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Stock count belongs to another shop.',
        };
      }
      await assertShopActiveForWrite(tx, Number(sc.shopId), actor);
    if (sc.status !== 'draft' && sc.status !== 'in_progress') {
      return {
        ok: false as const,
        status: 409,
        code: 'STOCK_COUNT_LOCKED',
        error: `Cannot edit a stock count with status "${sc.status}"`,
      };
    }

    const existingItems = await tx
      .select()
      .from(stockCountItems)
      .where(eq(stockCountItems.stockCountId, countId));
    const itemMap = new Map(existingItems.map((i) => [i.id, i]));

    const now = new Date();
    for (const upd of input.items) {
      const target = itemMap.get(upd.itemId);
      if (!target) {
        return {
          ok: false as const,
          status: 400,
          code: 'INVALID_ITEM',
          error: `Stock count item #${upd.itemId} does not belong to this session`,
        };
      }
      const countedNormalized =
        upd.countedQuantity !== null && upd.countedQuantity !== undefined
          ? normalizeQty(upd.countedQuantity)
          : null;
      const diff =
        countedNormalized !== null
          ? subQty(countedNormalized, target.expectedQuantity)
          : 0;

      await tx
        .update(stockCountItems)
        .set({
          countedQuantity: countedNormalized,
          differenceQuantity: diff,
          adjustmentReason:
            upd.adjustmentReason !== undefined ? upd.adjustmentReason?.trim() || null : target.adjustmentReason,
          notes: upd.notes !== undefined ? upd.notes?.trim() || null : target.notes,
          updatedAt: now,
        })
        .where(eq(stockCountItems.id, target.id));
    }

    if (input.notes !== undefined) {
      await tx
        .update(stockCounts)
        .set({ notes: input.notes?.trim() || null, updatedAt: now })
        .where(eq(stockCounts.id, countId));
    }

    await writeAuditLog(
      {
        shopId: Number(sc.shopId),
        userId: actor.id,
        userRole: actor.role,
        action: 'STOCK_COUNT_UPDATED',
        entityType: 'stock_count',
        entityId: countId,
        newValues: { shopId: Number(sc.shopId), updatedItems: input.items.length },
        ipAddress,
      },
      tx
    );

    return { ok: true as const, shopId: Number(sc.shopId) };
    });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.status, code: err.code, error: err.message };
    }
    throw err;
  }

  if (!txRes.ok) {
    return txRes;
  }

  const detail = await getStockCountDetail(countId, txRes.shopId, {
    id: actor.id,
    role: actor.role,
    ipAddress: ipAddress ?? null,
  });
  return { ok: true as const, status: 200 as const, detail };
}

export async function cancelStockCount(
  actor: { id: number; role: string; shopId?: number | null },
  countId: number,
  reason: string,
  ipAddress?: string | null
) {
  const { stockCounts } = getRuntimeTables();

  try {
    return await runInRuntimeTransaction(async (tx) => {
      const locked = await tx
        .select({
          id: stockCounts.id,
          shopId: stockCounts.shopId,
          status: stockCounts.status,
          countNumber: stockCounts.countNumber,
        })
        .from(stockCounts)
        .where(eq(stockCounts.id, countId))
        .limit(1);
      if (locked.length === 0) {
        return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Stock count session not found' };
      }
      const sc = locked[0];
      if (actor.shopId && Number(sc.shopId) !== actor.shopId) {
        if (actor.role === 'seller') {
          await writeAuditLog({
            shopId: actor.shopId,
            userId: actor.id,
            userRole: actor.role,
            action: 'CROSS_SHOP_ACCESS_DENIED',
            actionResult: 'denied',
            entityType: 'stock_count',
            entityId: countId,
            newValues: { recordShopId: sc.shopId, actorShopId: actor.shopId },
            ipAddress,
          }).catch(() => {});
        }
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Stock count belongs to another shop.',
        };
      }
      await assertShopActiveForWrite(tx, Number(sc.shopId), actor);
    if (sc.status === 'completed') {
      return {
        ok: false as const,
        status: 409,
        code: 'ALREADY_COMPLETED',
        error: 'Completed stock count sessions cannot be cancelled',
      };
    }
    if (sc.status === 'cancelled') {
      return {
        ok: false as const,
        status: 409,
        code: 'ALREADY_CANCELLED',
        error: 'Stock count session is already cancelled',
      };
    }

    const now = new Date();
    const [updated] = await tx
      .update(stockCounts)
      .set({
        status: 'cancelled',
        cancelledBy: actor.id,
        cancelledAt: now,
        cancelReason: reason.trim(),
        updatedAt: now,
      })
      .where(eq(stockCounts.id, countId))
      .returning();

    await writeAuditLog(
      {
        shopId: Number(sc.shopId),
        userId: actor.id,
        userRole: actor.role,
        action: 'STOCK_COUNT_CANCELLED',
        entityType: 'stock_count',
        entityId: countId,
        previousValues: { status: sc.status },
        newValues: { status: 'cancelled', reason: reason.trim() },
        ipAddress,
      },
      tx
    );

    return { ok: true as const, status: 200 as const, stockCount: updated };
    });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.status, code: err.code, error: err.message };
    }
    throw err;
  }
}

export async function completeStockCount(
  actor: { id: number; role: string; shopId?: number | null },
  countId: number,
  input: {
    acknowledgeConcurrentChanges: boolean;
    notes?: string | null;
    idempotencyKey?: string;
  },
  ipAddress?: string | null
) {
  const {
    inventoryBalances,
    inventoryBatches,
    inventoryMovements,
    products,
    shopSettings,
    stockCountItems,
    stockCounts,
  } = getRuntimeTables();

  try {
    const txRes = await runInRuntimeTransaction(async (tx) => {
    const locked = await tx
      .select({
        id: stockCounts.id,
        shopId: stockCounts.shopId,
        countNumber: stockCounts.countNumber,
        status: stockCounts.status,
        notes: stockCounts.notes,
        idempotencyKey: stockCounts.idempotencyKey,
      })
      .from(stockCounts)
      .where(eq(stockCounts.id, countId))
      .limit(1);
    if (locked.length === 0) {
      return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Stock count session not found' };
    }
    const sc = locked[0];

    if (actor.shopId && Number(sc.shopId) !== actor.shopId) {
      if (actor.role === 'seller') {
        await writeAuditLog({
          shopId: actor.shopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'CROSS_SHOP_ACCESS_DENIED',
          actionResult: 'denied',
          entityType: 'stock_count',
          entityId: countId,
          newValues: { recordShopId: sc.shopId, actorShopId: actor.shopId },
          ipAddress,
        }).catch(() => {});
      }
      return {
        ok: false as const,
        status: 403,
        code: 'CROSS_SHOP_ACCESS_DENIED',
        error: 'Access denied: Stock count belongs to another shop.',
      };
    }

    await assertShopActiveForWrite(tx, Number(sc.shopId), actor);

    if (sc.status === 'completed') {
      if (input.idempotencyKey && sc.idempotencyKey === input.idempotencyKey) {
        return {
          ok: true as const,
          status: 200 as const,
          deduplicated: true,
          stockCountId: sc.id,
          countNumber: sc.countNumber,
        };
      }
      return {
        ok: false as const,
        status: 409,
        code: 'STOCK_COUNT_ALREADY_COMPLETED',
        error: `Stock count ${sc.countNumber} has already been completed and cannot be applied twice`,
      };
    }

    if (sc.status === 'cancelled') {
      return {
        ok: false as const,
        status: 409,
        code: 'STOCK_COUNT_CANCELLED',
        error: `Stock count ${sc.countNumber} was cancelled and cannot be completed`,
      };
    }

    const items = await tx
      .select()
      .from(stockCountItems)
      .where(eq(stockCountItems.stockCountId, countId))
      .orderBy(asc(stockCountItems.productId), asc(stockCountItems.id));

    if (items.length === 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'EMPTY_STOCK_COUNT',
        error: 'Stock count session contains no items',
      };
    }

    const uncounted = items.filter((i) => i.countedQuantity === null || i.countedQuantity === undefined);
    if (uncounted.length > 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'UNCOUNTED_ITEMS_REMAIN',
        error: `${uncounted.length} item(s) still need a physical counted quantity before completing`,
      };
    }

    // Lock products and balances in ascending productId order to prevent deadlocks
    const distinctProductIds = Array.from(new Set(items.map((i) => i.productId))).sort((a, b) => a - b);
    const lockedByProduct = new Map<number, NonNullable<Awaited<ReturnType<typeof lockProductAndBalance>>>>();
    for (const pid of distinctProductIds) {
      const lockedProd = await lockProductAndBalance(tx, pid);
      if (!lockedProd) {
        return {
          ok: false as const,
          status: 404,
          code: 'PRODUCT_NOT_FOUND',
          error: `Product #${pid} no longer exists`,
        };
      }
      lockedByProduct.set(pid, lockedProd);
    }

    // Load referenced batches in deterministic order
    const batchIds = Array.from(
      new Set(items.map((i) => i.batchId).filter((id): id is number => id !== null))
    ).sort((a, b) => a - b);
    const lockedBatches = new Map<
      number,
      { id: number; batchNumber: string; remainingQuantity: number; status: string }
    >();
    if (batchIds.length > 0) {
      const bRows = await tx
        .select({
          id: inventoryBatches.id,
          batchNumber: inventoryBatches.batchNumber,
          remainingQuantity: inventoryBatches.remainingQuantity,
          status: inventoryBatches.status,
        })
        .from(inventoryBatches)
        .where(inArray(inventoryBatches.id, batchIds))
        .orderBy(asc(inventoryBatches.id));
      for (const br of bRows) {
        lockedBatches.set(Number(br.id), {
          id: Number(br.id),
          batchNumber: br.batchNumber,
          remainingQuantity: Number(br.remainingQuantity),
          status: br.status,
        });
      }
    }

    // Detect concurrent stock movements since count started
    const staleItems: Array<{
      itemId: number;
      productId: number;
      batchNumber: string | null;
      expectedQuantity: number;
      currentSystemQty: number;
      countedQuantity: number;
    }> = [];

    const [settingsRow] = await tx
      .select({
        stockCountDiscrepancyNoteRequired: shopSettings.stockCountDiscrepancyNoteRequired,
      })
      .from(shopSettings)
      .where(eq(shopSettings.shopId, Number(sc.shopId)))
      .limit(1);
    const discrepancyNoteRequired = settingsRow?.stockCountDiscrepancyNoteRequired ?? true;

    for (const it of items) {
      const liveQty = normalizeQty(
        it.batchId !== null
          ? lockedBatches.get(it.batchId)?.remainingQuantity ?? 0
          : lockedByProduct.get(it.productId)!.balance.quantityOnHand
      );

      if (compareQty(liveQty, it.expectedQuantity) !== 0) {
        staleItems.push({
          itemId: it.id,
          productId: it.productId,
          batchNumber: it.batchNumberSnapshot,
          expectedQuantity: it.expectedQuantity,
          currentSystemQty: liveQty,
          countedQuantity: it.countedQuantity!,
        });
      }

      const effectiveDelta = subQty(it.countedQuantity!, liveQty);
      if (compareQty(effectiveDelta, 0) !== 0 && discrepancyNoteRequired) {
        const hasReason = Boolean(
          it.adjustmentReason?.trim() || it.notes?.trim() || input.notes?.trim() || sc.notes?.trim()
        );
        if (!hasReason) {
          return {
            ok: false as const,
            status: 400,
            code: 'DISCREPANCY_REASON_REQUIRED',
            error: `Please provide a discrepancy reason for item #${it.id} (${it.batchNumberSnapshot || `Product #${it.productId}`}) before applying variance`,
          };
        }
      }
    }

    if (staleItems.length > 0 && !input.acknowledgeConcurrentChanges) {
      for (const s of staleItems) {
        await tx
          .update(stockCountItems)
          .set({
            concurrentMovementDetected: true,
            currentSystemQtyAtConfirm: s.currentSystemQty,
            updatedAt: new Date(),
          })
          .where(eq(stockCountItems.id, s.itemId));
      }
      return {
        ok: false as const,
        status: 409,
        code: 'CONCURRENT_STOCK_MOVEMENT',
        error: `${staleItems.length} item(s) had stock movements after this count started. Review the live quantities and confirm explicitly to adjust relative to current stock.`,
        staleItems,
      };
    }

    const now = new Date();
    let adjustmentsApplied = 0;
    let totalAbsVarianceUnits = 0;
    let totalLossCostPaisa = 0;
    const adjustedProductIds: number[] = [];

    // Track running product balance per product across multi-batch count lines
    const runningOnHandByProduct = new Map<number, number>();
    for (const pid of distinctProductIds) {
      runningOnHandByProduct.set(pid, normalizeQty(lockedByProduct.get(pid)!.balance.quantityOnHand));
    }

    for (const it of items) {
      const counted = normalizeQty(it.countedQuantity!);
      const liveLineQty = normalizeQty(
        it.batchId !== null
          ? lockedBatches.get(it.batchId)?.remainingQuantity ?? 0
          : runningOnHandByProduct.get(it.productId)!
      );

      const delta = subQty(counted, liveLineQty);
      const hadConcurrentDrift = compareQty(liveLineQty, it.expectedQuantity) !== 0;

      if (compareQty(delta, 0) === 0) {
        await tx
          .update(stockCountItems)
          .set({
            differenceQuantity: subQty(counted, it.expectedQuantity),
            concurrentMovementDetected: hadConcurrentDrift,
            currentSystemQtyAtConfirm: liveLineQty,
            updatedAt: now,
          })
          .where(eq(stockCountItems.id, it.id));
        continue;
      }

      const lockedProd = lockedByProduct.get(it.productId)!;
      const prevOnHand = runningOnHandByProduct.get(it.productId)!;
      const newOnHand = addQty(prevOnHand, delta);
      if (compareQty(newOnHand, 0) < 0) {
        throw new StockCountAbortError({
          ok: false,
          status: 400,
          code: 'NEGATIVE_STOCK_NOT_ALLOWED',
          error: `Stock count adjustment rejected: balance for ${lockedProd.product.name} cannot become negative (${newOnHand})`,
        });
      }

      const currentWac =
        lockedProd.balance.weightedAverageCostPaisa > 0
          ? lockedProd.balance.weightedAverageCostPaisa
          : lockedProd.product.purchasePricePaisa;
      const totalCostPaisa = calcAmountPaisaForQty(Math.max(0, currentWac), Math.abs(delta));

      let targetBatchId = it.batchId;
      let targetBatchNumber = it.batchNumberSnapshot;

      if (it.batchId !== null) {
        const b = lockedBatches.get(it.batchId)!;
        const nextBatchQty = addQty(b.remainingQuantity, delta);
        if (compareQty(nextBatchQty, 0) < 0) {
          throw new StockCountAbortError({
            ok: false,
            status: 400,
            code: 'NEGATIVE_BATCH_STOCK_NOT_ALLOWED',
            error: `Batch ${b.batchNumber} cannot drop below zero`,
          });
        }
        const nextStatus =
          compareQty(nextBatchQty, 0) === 0 ? 'depleted' : b.status === 'depleted' ? 'active' : b.status;
        await tx
          .update(inventoryBatches)
          .set({
            remainingQuantity: nextBatchQty,
            status: nextStatus,
            updatedAt: now,
          })
          .where(eq(inventoryBatches.id, b.id));
        b.remainingQuantity = nextBatchQty;
        b.status = nextStatus;
      } else if (delta > 0) {
        targetBatchNumber = `CNT-${sc.countNumber}-${it.productId}`;
        const [createdBatch] = await tx
          .insert(inventoryBatches)
          .values({
            shopId: Number(sc.shopId),
            batchNumber: targetBatchNumber,
            productId: it.productId,
            receivedDate: now,
            initialQuantity: delta,
            remainingQuantity: delta,
            unitCostSnapshotPaisa: currentWac,
            status: 'active',
            isLegacy: false,
            notes: `Created from physical stock count ${sc.countNumber}`,
            createdBy: actor.id,
          })
          .returning();
        targetBatchId = createdBatch.id;
      }

      runningOnHandByProduct.set(it.productId, newOnHand);
      await tx
        .update(inventoryBalances)
        .set({ quantityOnHand: newOnHand, updatedAt: now })
        .where(eq(inventoryBalances.productId, it.productId));
      await tx
        .update(products)
        .set({ currentQty: newOnHand, updatedAt: now })
        .where(eq(products.id, it.productId));

      const lineReason =
        it.adjustmentReason?.trim() ||
        it.notes?.trim() ||
        input.notes?.trim() ||
        sc.notes?.trim() ||
        `Stock count ${sc.countNumber} correction`;

      const [movement] = await tx
        .insert(inventoryMovements)
        .values({
          shopId: Number(sc.shopId),
          productId: it.productId,
          batchId: targetBatchId,
          batchNumberSnapshot: targetBatchNumber,
          movementType: 'stock_correction',
          quantityChange: delta,
          previousQty: prevOnHand,
          newQty: newOnHand,
          unitCostSnapshotPaisa: currentWac,
          totalCostPaisa,
          referenceType: 'stock_count',
          referenceId: sc.id,
          reason: `${sc.countNumber}: ${lineReason}`,
          notes: it.notes?.trim() || input.notes?.trim() || null,
          userId: actor.id,
        })
        .returning();

      await postInventoryAdjustmentJournalInTx(tx, {
        shopId: Number(sc.shopId),
        movementId: movement.id,
        productName: lockedProd.product.name,
        sku: lockedProd.product.sku,
        movementType: 'stock_correction',
        quantityChange: delta,
        totalCostPaisa,
        reason: `${sc.countNumber}: ${lineReason}`,
        createdAt: now,
        createdBy: actor.id,
      });

      await tx
        .update(stockCountItems)
        .set({
          differenceQuantity: delta,
          concurrentMovementDetected: hadConcurrentDrift,
          currentSystemQtyAtConfirm: liveLineQty,
          appliedMovementId: movement.id,
          updatedAt: now,
        })
        .where(eq(stockCountItems.id, it.id));

      adjustmentsApplied += 1;
      totalAbsVarianceUnits = addQty(totalAbsVarianceUnits, Math.abs(delta));
      if (delta < 0) {
        totalLossCostPaisa += totalCostPaisa;
      }
      adjustedProductIds.push(it.productId);
    }

    await tx
      .update(stockCounts)
      .set({
        status: 'completed',
        completedBy: actor.id,
        completedAt: now,
        notes: input.notes !== undefined ? input.notes?.trim() || sc.notes : sc.notes,
        idempotencyKey: input.idempotencyKey || sc.idempotencyKey,
        updatedAt: now,
      })
      .where(eq(stockCounts.id, countId));

    await writeAuditLog(
      {
        shopId: Number(sc.shopId),
        userId: actor.id,
        userRole: actor.role,
        action: 'STOCK_COUNT_COMPLETED',
        entityType: 'stock_count',
        entityId: countId,
        newValues: {
          shopId: Number(sc.shopId),
          countNumber: sc.countNumber,
          adjustmentsApplied,
          acknowledgedConcurrentChanges: input.acknowledgeConcurrentChanges,
        },
        ipAddress,
      },
      tx
    );

      return {
        ok: true as const,
        status: 200 as const,
        deduplicated: false,
        stockCountId: countId,
        countNumber: sc.countNumber,
        adjustmentsApplied,
        _productIds: adjustedProductIds,
        _totalAbsVarianceUnits: totalAbsVarianceUnits,
        _totalLossCostPaisa: totalLossCostPaisa,
      };
    });

    if (
      txRes.ok &&
      !txRes.deduplicated &&
      '_productIds' in txRes &&
      Array.isArray(txRes._productIds) &&
      txRes.adjustmentsApplied !== undefined &&
      txRes._totalAbsVarianceUnits !== undefined &&
      txRes._totalLossCostPaisa !== undefined
    ) {
      await triggerStockCountCompletedNotificationSafe({
        stockCountId: txRes.stockCountId,
        countNumber: txRes.countNumber,
        adjustmentsApplied: txRes.adjustmentsApplied,
        productIds: txRes._productIds,
        totalAbsVarianceUnits: txRes._totalAbsVarianceUnits,
        totalLossCostPaisa: txRes._totalLossCostPaisa,
      });
      return {
        ok: true as const,
        status: txRes.status,
        deduplicated: false,
        stockCountId: txRes.stockCountId,
        countNumber: txRes.countNumber,
        adjustmentsApplied: txRes.adjustmentsApplied,
      };
    }
    return txRes;
  } catch (err) {
    if (err instanceof StockCountAbortError) {
      return err.payload;
    }
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.status, code: err.code, error: err.message };
    }
    throw err;
  }
}
