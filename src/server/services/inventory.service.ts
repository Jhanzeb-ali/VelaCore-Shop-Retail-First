import { and, asc, desc, eq, gt, gte, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import {
  executeRawRows,
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
  type RuntimeDb,
} from '../../db/runtime.ts';
import {
  ciLike,
  sqlCountAllInt,
  sqlNullsLastAsc,
  toBool,
} from '../../db/dialect.ts';
import { writeAuditLog } from '../security.ts';
import { diffKarachiDays, getKarachiDayBounds, shiftKarachiDays, todayKarachiYmd } from '../format.ts';
import {
  addQty,
  calcAmountPaisaForQty,
  calcWeightedAverageCostPaisaDecimal,
  compareQty,
  formatQty,
  normalizeQty,
  subQty,
  type InventoryAdjustmentType,
} from '../../shared/catalog.ts';
import {
  postInventoryAdjustmentJournalInTx,
  postOpeningStockJournalInTx,
} from './accounting.service.ts';
import {
  ensureLegacyStockBatches,
  getEffectiveBatchStatus,
  getProductStockBreakdownMap,
} from './batch.service.ts';
import {
  triggerInventoryAdjustmentNotificationSafe,
  triggerProductStockEvaluationsSafe,
  triggerShopkeeperProductChangeNotificationSafe,
} from './notification-triggers.service.ts';
import { assertShopActiveForWrite, ShopAccessError } from './shop-scope.service.ts';

type TxExecutor = RuntimeDb;

/**
 * Decimal-safe Weighted Average Cost (WAC) calculation using milli-unit BigInt math.
 * Formula: ((existingQty * existingWacPaisa) + receivedTotalCostPaisa) / (existingQty + receivedQty)
 */
export function calculateWeightedAverageCostPaisa(
  existingQty: number,
  existingWacPaisa: number,
  receivedQty: number,
  receivedTotalCostPaisa: number
): number {
  return calcWeightedAverageCostPaisaDecimal(
    existingQty,
    existingWacPaisa,
    receivedQty,
    receivedTotalCostPaisa
  );
}

/**
 * Locks the product row and guarantees an inventory_balances row exists and is locked inside the transaction.
 */
export async function lockProductAndBalance(tx: TxExecutor, productId: number) {
  const { inventoryBalances, inventoryMovements, products } = getRuntimeTables();

  const lockedProd = await tx
    .select({
      id: products.id,
      shopId: products.shopId,
      name: products.name,
      sku: products.sku,
      unit: products.unit,
      categoryId: products.categoryId,
      status: products.status,
      currentQty: products.currentQty,
      minStockLevel: products.minStockLevel,
      purchasePricePaisa: products.purchasePricePaisa,
      sellingPricePaisa: products.sellingPricePaisa,
    })
    .from(products)
    .where(eq(products.id, productId))
    .limit(1);

  if (lockedProd.length === 0) {
    return null;
  }

  const pRow = lockedProd[0];

  let lockedBal = await tx
    .select({
      id: inventoryBalances.id,
      shopId: inventoryBalances.shopId,
      productId: inventoryBalances.productId,
      quantityOnHand: inventoryBalances.quantityOnHand,
      weightedAverageCostPaisa: inventoryBalances.weightedAverageCostPaisa,
      openingStockInitialized: inventoryBalances.openingStockInitialized,
    })
    .from(inventoryBalances)
    .where(eq(inventoryBalances.productId, productId))
    .limit(1);

  if (lockedBal.length === 0) {
    const hasOpening = await tx
      .select({ id: inventoryMovements.id })
      .from(inventoryMovements)
      .where(
        and(
          eq(inventoryMovements.productId, productId),
          eq(inventoryMovements.movementType, 'opening_stock')
        )
      )
      .limit(1);

    await tx
      .insert(inventoryBalances)
      .values({
        shopId: Number(pRow.shopId),
        productId,
        quantityOnHand: Math.max(0, Number(pRow.currentQty)),
        weightedAverageCostPaisa: Math.max(0, Number(pRow.purchasePricePaisa)),
        openingStockInitialized: hasOpening.length > 0,
        updatedAt: new Date(),
      })
      .onConflictDoNothing();

    lockedBal = await tx
      .select({
        id: inventoryBalances.id,
        shopId: inventoryBalances.shopId,
        productId: inventoryBalances.productId,
        quantityOnHand: inventoryBalances.quantityOnHand,
        weightedAverageCostPaisa: inventoryBalances.weightedAverageCostPaisa,
        openingStockInitialized: inventoryBalances.openingStockInitialized,
      })
      .from(inventoryBalances)
      .where(eq(inventoryBalances.productId, productId))
      .limit(1);
  }

  const bRow = lockedBal[0];

  return {
    product: {
      id: Number(pRow.id),
      shopId: Number(pRow.shopId),
      name: pRow.name,
      sku: pRow.sku,
      unit: pRow.unit,
      categoryId: pRow.categoryId !== null && pRow.categoryId !== undefined ? Number(pRow.categoryId) : null,
      status: pRow.status,
      currentQty: Number(pRow.currentQty),
      minStockLevel: Number(pRow.minStockLevel),
      purchasePricePaisa: Number(pRow.purchasePricePaisa),
      sellingPricePaisa: Number(pRow.sellingPricePaisa),
    },
    balance: {
      id: Number(bRow.id),
      shopId: Number(bRow.shopId ?? pRow.shopId),
      quantityOnHand: Number(bRow.quantityOnHand),
      weightedAverageCostPaisa: Number(bRow.weightedAverageCostPaisa),
      openingStockInitialized: toBool(bRow.openingStockInitialized),
    },
  };
}

function getStockState(qty: number, minStockLevel: number): 'out' | 'low' | 'in' {
  if (qty <= 0) return 'out';
  if (qty <= minStockLevel) return 'low';
  return 'in';
}

export async function listInventory(params: {
  q?: string;
  categoryId?: number;
  stock: 'all' | 'in' | 'low' | 'out';
  openingStatus: 'all' | 'initialized' | 'pending';
  page: number;
  pageSize: number;
  role: 'owner' | 'seller';
  shopId?: number | null;
  shopIds?: number[] | null;
  posOnly?: boolean;
}) {
  const db = getRuntimeDb();
  const { categories, inventoryBalances, products, shops } = getRuntimeTables();

  const conditions: SQL[] = [eq(products.status, 'active')];

  if (params.shopId && params.shopId > 0) {
    conditions.push(eq(products.shopId, params.shopId));
  } else if (params.shopIds && params.shopIds.length > 0) {
    conditions.push(inArray(products.shopId, params.shopIds));
  }

  if (params.categoryId) {
    conditions.push(eq(products.categoryId, params.categoryId));
  }

  const effectiveQtySql = sql`coalesce(${inventoryBalances.quantityOnHand}, ${products.currentQty})`;

  if (params.stock === 'out') {
    conditions.push(sql`${effectiveQtySql} <= 0`);
  } else if (params.stock === 'low') {
    conditions.push(
      sql`${effectiveQtySql} > 0 AND ${effectiveQtySql} <= ${products.minStockLevel}`
    );
  } else if (params.stock === 'in') {
    conditions.push(sql`${effectiveQtySql} > 0`);
  }

  if (!params.posOnly) {
    if (params.openingStatus === 'initialized') {
      conditions.push(eq(inventoryBalances.openingStockInitialized, true));
    } else if (params.openingStatus === 'pending') {
      conditions.push(
        or(
          sql`${inventoryBalances.openingStockInitialized} IS NULL`,
          eq(inventoryBalances.openingStockInitialized, false)
        )!
      );
    }
  }

  if (params.q && params.q.trim()) {
    const pattern = `%${params.q.trim()}%`;
    conditions.push(
      or(
        ciLike(products.name, pattern),
        ciLike(products.sku, pattern),
        ciLike(products.barcode, pattern),
        ciLike(products.brand, pattern)
      )!
    );
  }

  const whereClause = and(...conditions);
  const offset = (params.page - 1) * params.pageSize;

  const [countRes, rows] = await Promise.all([
    db
      .select({ total: sqlCountAllInt() })
      .from(products)
      .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
      .where(whereClause),
    db
      .select({
        id: products.id,
        shopId: products.shopId,
        shopCode: shops.code,
        shopName: shops.name,
        sku: products.sku,
        barcode: products.barcode,
        name: products.name,
        brand: products.brand,
        categoryId: products.categoryId,
        categoryName: categories.name,
        unit: products.unit,
        sellingPricePaisa: products.sellingPricePaisa,
        purchasePricePaisa: products.purchasePricePaisa,
        currentQty: products.currentQty,
        balanceQty: inventoryBalances.quantityOnHand,
        weightedAverageCostPaisa: inventoryBalances.weightedAverageCostPaisa,
        openingStockInitialized: inventoryBalances.openingStockInitialized,
        minStockLevel: products.minStockLevel,
        status: products.status,
        imageUrl: products.imageUrl,
        updatedAt: inventoryBalances.updatedAt,
      })
      .from(products)
      .leftJoin(shops, eq(products.shopId, shops.id))
      .leftJoin(categories, eq(products.categoryId, categories.id))
      .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
      .where(whereClause)
      .orderBy(asc(products.name), asc(products.id))
      .limit(params.pageSize)
      .offset(offset),
  ]);

  await ensureLegacyStockBatches();

  const total = countRes[0]?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / params.pageSize));
  const breakdownMap = await getProductStockBreakdownMap(
    db,
    rows.map((r) => r.id)
  );

  const items = rows.map((r) => {
    const bd = breakdownMap.get(r.id);
    const quantityOnHand = r.balanceQty ?? r.currentQty;
    const saleableQty = bd ? bd.saleableQty : Math.max(0, quantityOnHand);
    const stockStatus = getStockState(saleableQty, r.minStockLevel);
    const isSoldOut = saleableQty <= 0;

    if (params.posOnly) {
      return {
        id: r.id,
        shopId: r.shopId,
        shopCode: r.shopCode,
        shopName: r.shopName,
        sku: r.sku,
        barcode: r.barcode,
        name: r.name,
        brand: r.brand,
        categoryId: r.categoryId,
        categoryName: r.categoryName,
        unit: r.unit,
        sellingPricePaisa: r.sellingPricePaisa,
        quantityOnHand: saleableQty,
        saleableQty,
        currentQty: saleableQty,
        minStockLevel: r.minStockLevel,
        stockStatus,
        isSoldOut,
        imageUrl: r.imageUrl,
      };
    }

    const isOwner = params.role === 'owner';
    const wacPaisa = Number(r.weightedAverageCostPaisa ?? r.purchasePricePaisa ?? 0);
    const inventoryValuePaisa = calcAmountPaisaForQty(Math.max(0, wacPaisa), Math.max(0, quantityOnHand));

    return {
      id: r.id,
      shopId: r.shopId,
      shopCode: r.shopCode,
      shopName: r.shopName,
      sku: r.sku,
      barcode: r.barcode,
      name: r.name,
      brand: r.brand,
      categoryId: r.categoryId,
      categoryName: r.categoryName,
      unit: r.unit,
      sellingPricePaisa: r.sellingPricePaisa,
      ...(isOwner ? { purchasePricePaisa: r.purchasePricePaisa } : {}),
      quantityOnHand,
      saleableQty,
      expiredOnHandQty: bd?.expiredOnHandQty || 0,
      quarantinedQty: bd?.quarantinedQty || 0,
      activeBatchCount: bd?.activeBatchCount || 0,
      nearestExpiryDate: bd?.nearestExpiryDate || null,
      currentQty: quantityOnHand,
      ...(isOwner
        ? {
            weightedAverageCostPaisa: wacPaisa,
            inventoryValuePaisa,
          }
        : {}),
      openingStockInitialized: Boolean(r.openingStockInitialized),
      minStockLevel: r.minStockLevel,
      stockStatus,
      isSoldOut,
      imageUrl: r.imageUrl,
      updatedAt: r.updatedAt,
    };
  });

  return {
    items,
    pagination: {
      total,
      page: params.page,
      pageSize: params.pageSize,
      totalPages,
    },
  };
}

export async function getInventorySummary(params?: {
  shopId?: number | null;
  shopIds?: number[] | null;
}) {
  const db = getRuntimeDb();
  const {
    categories,
    inventoryBalances,
    inventoryMovements,
    products,
    shops,
    stockPurchases,
    users,
  } = getRuntimeTables();

  await ensureLegacyStockBatches();
  const todayYmd = todayKarachiYmd();
  const plus30 = shiftKarachiDays(todayYmd, 30);

  const shopId = params?.shopId && params.shopId > 0 ? params.shopId : null;
  const shopIds = params?.shopIds && params.shopIds.length > 0 ? params.shopIds : null;

  const prodConds: SQL[] = [eq(products.status, 'active')];
  if (shopId) prodConds.push(eq(products.shopId, shopId));
  else if (shopIds) prodConds.push(inArray(products.shopId, shopIds));

  const movCond: SQL | undefined = shopId
    ? eq(inventoryMovements.shopId, shopId)
    : shopIds
    ? inArray(inventoryMovements.shopId, shopIds)
    : undefined;

  const purCond: SQL | undefined = shopId
    ? eq(stockPurchases.shopId, shopId)
    : shopIds
    ? inArray(stockPurchases.shopId, shopIds)
    : undefined;

  const batchShopWhereSql = shopId
    ? sql`WHERE shop_id = ${shopId}`
    : shopIds
    ? sql`WHERE shop_id IN (${sql.join(shopIds.map((id) => sql`${id}`), sql`, `)})`
    : sql``;

  const [prodRows, breakdownMap, batchExpiryRows, recentMovements, recentPurchases] =
    await Promise.all([
      db
        .select({
          id: products.id,
          shopId: products.shopId,
          shopCode: shops.code,
          shopName: shops.name,
          name: products.name,
          sku: products.sku,
          unit: products.unit,
          categoryName: categories.name,
          currentQty: products.currentQty,
          balanceQty: inventoryBalances.quantityOnHand,
          weightedAverageCostPaisa: inventoryBalances.weightedAverageCostPaisa,
          purchasePricePaisa: products.purchasePricePaisa,
          openingStockInitialized: inventoryBalances.openingStockInitialized,
          minStockLevel: products.minStockLevel,
          status: products.status,
        })
        .from(products)
        .leftJoin(shops, eq(products.shopId, shops.id))
        .leftJoin(categories, eq(products.categoryId, categories.id))
        .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
        .where(and(...prodConds))
        .orderBy(asc(products.name)),
      getProductStockBreakdownMap(db, undefined, { shopId, shopIds }),
      executeRawRows<{ expired_batches: number; expiring_30d_batches: number }>(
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
          ${batchShopWhereSql}
        `
      ),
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
        .leftJoin(users, eq(inventoryMovements.userId, users.id))
        .where(movCond)
        .orderBy(desc(inventoryMovements.createdAt), desc(inventoryMovements.id))
        .limit(12),
      db
        .select({
          id: stockPurchases.id,
          shopId: stockPurchases.shopId,
          shopCode: shops.code,
          shopName: shops.name,
          purchaseNumber: stockPurchases.purchaseNumber,
          supplierName: stockPurchases.supplierName,
          purchaseDate: stockPurchases.purchaseDate,
          totalAmountPaisa: stockPurchases.totalAmountPaisa,
          purchaseStatus: stockPurchases.purchaseStatus,
          paymentStatus: stockPurchases.paymentStatus,
        })
        .from(stockPurchases)
        .leftJoin(shops, eq(stockPurchases.shopId, shops.id))
        .where(purCond)
        .orderBy(desc(stockPurchases.createdAt), desc(stockPurchases.id))
        .limit(8),
    ]);

  let totalUnits = 0;
  let saleableUnits = 0;
  let expiredOnHandUnits = 0;
  let quarantinedUnits = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;
  let pendingOpeningStockCount = 0;
  let totalInventoryCostValueBigInt = 0n;
  const attentionProducts: Array<{
    id: number;
    shopId: number;
    shopCode: string | null;
    shopName: string | null;
    name: string;
    sku: string;
    unit: string;
    categoryName: string | null;
    quantityOnHand: number;
    saleableQty: number;
    minStockLevel: number;
    stockStatus: 'out' | 'low';
    isSoldOut: boolean;
  }> = [];

  for (const p of prodRows) {
    const qty = normalizeQty(p.balanceQty ?? p.currentQty);
    const bd = breakdownMap.get(p.id);
    const saleableQty = normalizeQty(bd ? bd.saleableQty : Math.max(0, qty));
    const wac = Number(p.weightedAverageCostPaisa ?? p.purchasePricePaisa ?? 0);
    totalUnits = addQty(totalUnits, qty);
    saleableUnits = addQty(saleableUnits, saleableQty);
    expiredOnHandUnits = addQty(expiredOnHandUnits, bd?.expiredOnHandQty || 0);
    quarantinedUnits = addQty(quarantinedUnits, bd?.quarantinedQty || 0);
    totalInventoryCostValueBigInt += BigInt(
      calcAmountPaisaForQty(Math.max(0, wac), Math.max(0, qty))
    );

    if (!p.openingStockInitialized) {
      pendingOpeningStockCount += 1;
    }

    if (saleableQty <= 0) {
      outOfStockCount += 1;
      attentionProducts.push({
        id: p.id,
        shopId: p.shopId,
        shopCode: p.shopCode,
        shopName: p.shopName,
        name: p.name,
        sku: p.sku,
        unit: p.unit,
        categoryName: p.categoryName,
        quantityOnHand: qty,
        saleableQty,
        minStockLevel: p.minStockLevel,
        stockStatus: 'out',
        isSoldOut: true,
      });
    } else if (saleableQty <= p.minStockLevel) {
      lowStockCount += 1;
      attentionProducts.push({
        id: p.id,
        shopId: p.shopId,
        shopCode: p.shopCode,
        shopName: p.shopName,
        name: p.name,
        sku: p.sku,
        unit: p.unit,
        categoryName: p.categoryName,
        quantityOnHand: qty,
        saleableQty,
        minStockLevel: p.minStockLevel,
        stockStatus: 'low',
        isSoldOut: false,
      });
    }
  }

  const batchExpStats = batchExpiryRows[0];

  return {
    summary: {
      activeProducts: prodRows.length,
      totalUnits,
      saleableUnits,
      expiredOnHandUnits,
      quarantinedUnits,
      expiredBatchesCount: Number(batchExpStats?.expired_batches || 0),
      expiringWithin30DaysBatches: Number(batchExpStats?.expiring_30d_batches || 0),
      lowStockCount,
      outOfStockCount,
      pendingOpeningStockCount,
      totalInventoryCostValuePaisa: Number(totalInventoryCostValueBigInt),
    },
    attentionProducts: attentionProducts.slice(0, 20),
    recentMovements,
    recentPurchases,
  };
}

export async function getProductInventoryDetail(
  productId: number,
  role: 'owner' | 'seller',
  shopId?: number | null,
  actor?: { id: number; role: string; ipAddress?: string | null }
) {
  const db = getRuntimeDb();
  const {
    categories,
    inventoryBalances,
    inventoryBatches,
    inventoryMovements,
    products,
    shops,
    suppliers,
    users,
  } = getRuntimeTables();

  await ensureLegacyStockBatches();
  const rows = await db
    .select({
      id: products.id,
      shopId: products.shopId,
      shopCode: shops.code,
      shopName: shops.name,
      sku: products.sku,
      barcode: products.barcode,
      name: products.name,
      categoryName: categories.name,
      unit: products.unit,
      sellingPricePaisa: products.sellingPricePaisa,
      purchasePricePaisa: products.purchasePricePaisa,
      currentQty: products.currentQty,
      balanceQty: inventoryBalances.quantityOnHand,
      weightedAverageCostPaisa: inventoryBalances.weightedAverageCostPaisa,
      openingStockInitialized: inventoryBalances.openingStockInitialized,
      minStockLevel: products.minStockLevel,
      targetStockLevel: products.targetStockLevel,
      batchTrackingEnabled: products.batchTrackingEnabled,
      expiryTrackingEnabled: products.expiryTrackingEnabled,
      defaultExpiryAlertDays: products.defaultExpiryAlertDays,
      status: products.status,
      updatedAt: inventoryBalances.updatedAt,
    })
    .from(products)
    .leftJoin(shops, eq(products.shopId, shops.id))
    .leftJoin(categories, eq(products.categoryId, categories.id))
    .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
    .where(eq(products.id, productId))
    .limit(1);

  if (rows.length === 0) return null;
  const r = rows[0];

  if (shopId && r.shopId !== shopId) {
    if (actor?.role === 'seller') {
      await writeAuditLog({
        shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'product',
        entityId: productId,
        newValues: { requestedId: productId, recordShopId: r.shopId, actorShopId: shopId },
        ipAddress: actor.ipAddress ?? null,
      }).catch(() => {});
    }
    throw new ShopAccessError(
      403,
      'CROSS_SHOP_ACCESS_DENIED',
      'Access denied: Product belongs to another shop.'
    );
  }

  if (role !== 'owner' && r.status !== 'active' && !shopId) return null;

  const breakdownMap = await getProductStockBreakdownMap(db, [productId]);
  const bd = breakdownMap.get(productId);
  const quantityOnHand = r.balanceQty ?? r.currentQty;
  const saleableQty = bd ? bd.saleableQty : Math.max(0, quantityOnHand);
  const stockStatus = getStockState(saleableQty, r.minStockLevel);

  const wacPaisa = Number(r.weightedAverageCostPaisa ?? r.purchasePricePaisa ?? 0);
  const inventoryValuePaisa = calcAmountPaisaForQty(
    Math.max(0, wacPaisa),
    Math.max(0, quantityOnHand)
  );
  const todayYmd = todayKarachiYmd();

  const [movements, batchRows] = await Promise.all([
    db
      .select({
        id: inventoryMovements.id,
        productId: inventoryMovements.productId,
        batchId: inventoryMovements.batchId,
        batchNumberSnapshot: inventoryMovements.batchNumberSnapshot,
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
        userId: inventoryMovements.userId,
        userName: users.fullName,
        createdAt: inventoryMovements.createdAt,
      })
      .from(inventoryMovements)
      .leftJoin(users, eq(inventoryMovements.userId, users.id))
      .where(eq(inventoryMovements.productId, productId))
      .orderBy(desc(inventoryMovements.createdAt), desc(inventoryMovements.id))
      .limit(100),
    db
      .select({
        id: inventoryBatches.id,
        batchNumber: inventoryBatches.batchNumber,
        purchaseId: inventoryBatches.purchaseId,
        supplierId: inventoryBatches.supplierId,
        supplierName: suppliers.name,
        manufacturingDate: inventoryBatches.manufacturingDate,
        expiryDate: inventoryBatches.expiryDate,
        receivedDate: inventoryBatches.receivedDate,
        initialQuantity: inventoryBatches.initialQuantity,
        remainingQuantity: inventoryBatches.remainingQuantity,
        unitCostSnapshotPaisa: inventoryBatches.unitCostSnapshotPaisa,
        status: inventoryBatches.status,
        isLegacy: inventoryBatches.isLegacy,
        quarantineReason: inventoryBatches.quarantineReason,
        writtenOffQty: inventoryBatches.writtenOffQty,
        writtenOffReason: inventoryBatches.writtenOffReason,
        notes: inventoryBatches.notes,
      })
      .from(inventoryBatches)
      .leftJoin(suppliers, eq(inventoryBatches.supplierId, suppliers.id))
      .where(eq(inventoryBatches.productId, productId))
      .orderBy(
        sqlNullsLastAsc(inventoryBatches.expiryDate),
        asc(inventoryBatches.receivedDate),
        asc(inventoryBatches.id)
      ),
  ]);

  const batches = batchRows.map((b) => ({
    ...b,
    effectiveStatus: getEffectiveBatchStatus(b.status, b.remainingQuantity, b.expiryDate, todayYmd),
    daysUntilExpiry: b.expiryDate ? diffKarachiDays(todayYmd, b.expiryDate) : null,
    remainingCostValuePaisa: calcAmountPaisaForQty(
      Math.max(0, b.unitCostSnapshotPaisa),
      Math.max(0, b.remainingQuantity)
    ),
  }));

  return {
    inventory: {
      productId: r.id,
      shopId: r.shopId,
      shopCode: r.shopCode,
      shopName: r.shopName,
      sku: r.sku,
      barcode: r.barcode,
      name: r.name,
      categoryName: r.categoryName,
      unit: r.unit,
      sellingPricePaisa: r.sellingPricePaisa,
      purchasePricePaisa: r.purchasePricePaisa,
      quantityOnHand,
      saleableQty,
      expiredOnHandQty: bd?.expiredOnHandQty || 0,
      quarantinedQty: bd?.quarantinedQty || 0,
      activeBatchCount: bd?.activeBatchCount || 0,
      nearestExpiryDate: bd?.nearestExpiryDate || null,
      weightedAverageCostPaisa: wacPaisa,
      inventoryValuePaisa,
      openingStockInitialized: Boolean(r.openingStockInitialized),
      minStockLevel: r.minStockLevel,
      targetStockLevel: r.targetStockLevel,
      batchTrackingEnabled: r.batchTrackingEnabled,
      expiryTrackingEnabled: r.expiryTrackingEnabled,
      defaultExpiryAlertDays: r.defaultExpiryAlertDays,
      stockStatus,
      isSoldOut: saleableQty <= 0,
      status: r.status,
      updatedAt: r.updatedAt,
    },
    movements,
    batches,
  };
}

export async function listInventoryMovements(params: {
  productId?: number;
  movementType: string;
  q?: string;
  start?: string;
  end?: string;
  page: number;
  pageSize: number;
  shopId?: number | null;
  shopIds?: number[] | null;
}) {
  const db = getRuntimeDb();
  const { inventoryMovements, products, shops, users } = getRuntimeTables();

  const conditions: SQL[] = [];

  if (params.shopId && params.shopId > 0) {
    conditions.push(eq(inventoryMovements.shopId, params.shopId));
  } else if (params.shopIds && params.shopIds.length > 0) {
    conditions.push(inArray(inventoryMovements.shopId, params.shopIds));
  }

  if (params.productId) {
    conditions.push(eq(inventoryMovements.productId, params.productId));
  }
  if (params.movementType && params.movementType !== 'all') {
    conditions.push(eq(inventoryMovements.movementType, params.movementType));
  }
  if (params.start && /^\d{4}-\d{2}-\d{2}$/.test(params.start)) {
    conditions.push(gte(inventoryMovements.createdAt, getKarachiDayBounds(params.start).start));
  }
  if (params.end && /^\d{4}-\d{2}-\d{2}$/.test(params.end)) {
    conditions.push(lte(inventoryMovements.createdAt, getKarachiDayBounds(params.end).end));
  }
  if (params.q && params.q.trim()) {
    const pattern = `%${params.q.trim()}%`;
    conditions.push(
      or(
        ciLike(products.name, pattern),
        ciLike(products.sku, pattern),
        ciLike(inventoryMovements.reason, pattern),
        ciLike(inventoryMovements.notes, pattern)
      )!
    );
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
  const offset = (params.page - 1) * params.pageSize;

  const [countRes, rows] = await Promise.all([
    db
      .select({ total: sqlCountAllInt() })
      .from(inventoryMovements)
      .innerJoin(products, eq(inventoryMovements.productId, products.id))
      .where(whereClause),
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
        unit: products.unit,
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
        userId: inventoryMovements.userId,
        userName: users.fullName,
        createdAt: inventoryMovements.createdAt,
      })
      .from(inventoryMovements)
      .leftJoin(shops, eq(inventoryMovements.shopId, shops.id))
      .innerJoin(products, eq(inventoryMovements.productId, products.id))
      .leftJoin(users, eq(inventoryMovements.userId, users.id))
      .where(whereClause)
      .orderBy(desc(inventoryMovements.createdAt), desc(inventoryMovements.id))
      .limit(params.pageSize)
      .offset(offset),
  ]);

  const total = countRes[0]?.total ?? 0;
  return {
    movements: rows,
    pagination: {
      total,
      page: params.page,
      pageSize: params.pageSize,
      totalPages: Math.max(1, Math.ceil(total / params.pageSize)),
    },
  };
}

export async function recordOpeningStock(
  actor: { id: number; role: string; shopId?: number | null },
  input: {
    productId: number;
    quantity: number;
    unitCostPkr: number; // already paisa via Zod transform
    openingDate?: string | null;
    batchNumber?: string | null;
    manufacturingDate?: string | null;
    expiryDate?: string | null;
    notes?: string | null;
    idempotencyKey?: string;
  },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const {
    inventoryBalances,
    inventoryBatches,
    inventoryMovements,
    products,
  } = getRuntimeTables();

  if (input.idempotencyKey) {
    const existing = await db
      .select()
      .from(inventoryMovements)
      .where(eq(inventoryMovements.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (existing.length > 0) {
      return {
        ok: true as const,
        status: 200 as const,
        movement: existing[0],
        deduplicated: true,
      };
    }
  }

  if (actor.role === 'seller' && (!actor.shopId || actor.shopId <= 0)) {
    return {
      ok: false as const,
      status: 403,
      code: 'SHOP_NOT_ASSIGNED',
      error: 'No active shop is assigned to this shopkeeper account. Contact the owner.',
    };
  }

  let parsedDate = new Date();
  if (input.openingDate) {
    const d = new Date(input.openingDate);
    if (Number.isNaN(d.getTime())) {
      return {
        ok: false as const,
        status: 400,
        code: 'INVALID_DATE',
        error: 'Invalid opening stock date',
      };
    }
    parsedDate = d;
  }

  const unitCostPaisa = input.unitCostPkr;
  const totalCostPaisa = calcAmountPaisaForQty(unitCostPaisa, input.quantity);

  let txRes;
  try {
    txRes = await runInRuntimeTransaction(async (tx) => {
    if (input.idempotencyKey) {
      const existingTx = await tx
        .select()
        .from(inventoryMovements)
        .where(eq(inventoryMovements.idempotencyKey, input.idempotencyKey))
        .limit(1);
      if (existingTx.length > 0) {
        return {
          ok: true as const,
          status: 200 as const,
          movement: existingTx[0],
          deduplicated: true,
        };
      }
    }

    const locked = await lockProductAndBalance(tx, input.productId);
    if (!locked) {
      return {
        ok: false as const,
        status: 404,
        code: 'PRODUCT_NOT_FOUND',
        error: 'Product not found',
      };
    }

    if (actor.shopId && locked.product.shopId !== actor.shopId) {
      if (actor.role === 'seller') {
        await writeAuditLog({
          shopId: actor.shopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'CROSS_SHOP_ACCESS_DENIED',
          actionResult: 'denied',
          entityType: 'product',
          entityId: input.productId,
          newValues: { recordShopId: locked.product.shopId, actorShopId: actor.shopId },
          ipAddress,
        }).catch(() => {});
      }
      return {
        ok: false as const,
        status: 403,
        code: 'CROSS_SHOP_ACCESS_DENIED',
        error: 'Access denied: Product belongs to another shop.',
      };
    }

    await assertShopActiveForWrite(tx, locked.product.shopId, actor);

    if (locked.product.status !== 'active') {
      return {
        ok: false as const,
        status: 400,
        code: 'ARCHIVED_PRODUCT',
        error: 'Cannot initialize opening stock for an archived product',
      };
    }

    const priorOpening = await tx
      .select({ id: inventoryMovements.id })
      .from(inventoryMovements)
      .where(
        and(
          eq(inventoryMovements.productId, input.productId),
          eq(inventoryMovements.movementType, 'opening_stock')
        )
      )
      .limit(1);

    if (locked.balance.openingStockInitialized || priorOpening.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'OPENING_STOCK_EXISTS',
        error:
          'Opening stock has already been recorded for this product. Use Stock Adjustment / Correction for subsequent changes.',
      };
    }

    if (locked.balance.quantityOnHand > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'STOCK_ALREADY_PRESENT',
        error:
          'This product already has stock movements on hand. Use Stock Adjustment / Correction instead of Opening Stock.',
      };
    }

    const prodMeta = await tx
      .select({ expiryTrackingEnabled: products.expiryTrackingEnabled })
      .from(products)
      .where(eq(products.id, input.productId))
      .limit(1);
    if (prodMeta[0]?.expiryTrackingEnabled && !input.expiryDate) {
      return {
        ok: false as const,
        status: 400,
        code: 'EXPIRY_DATE_REQUIRED',
        error: 'This product has expiry tracking enabled; please provide an expiry date for opening stock',
      };
    }

    const now = new Date();
    const batchNumber = input.batchNumber?.trim() || `OPEN-${locked.product.sku}`;

    const [createdBatch] = await tx
      .insert(inventoryBatches)
      .values({
        shopId: locked.product.shopId,
        batchNumber,
        productId: input.productId,
        manufacturingDate: input.manufacturingDate || null,
        expiryDate: input.expiryDate || null,
        receivedDate: parsedDate,
        initialQuantity: input.quantity,
        remainingQuantity: input.quantity,
        unitCostSnapshotPaisa: unitCostPaisa,
        status: 'active',
        isLegacy: false,
        notes: input.notes?.trim() || 'Opening stock batch',
        createdBy: actor.id,
      })
      .returning();

    await tx
      .update(inventoryBalances)
      .set({
        quantityOnHand: input.quantity,
        weightedAverageCostPaisa: unitCostPaisa,
        openingStockInitialized: true,
        updatedAt: now,
      })
      .where(eq(inventoryBalances.productId, input.productId));

    await tx
      .update(products)
      .set({
        currentQty: input.quantity,
        purchasePricePaisa: unitCostPaisa,
        updatedAt: now,
      })
      .where(eq(products.id, input.productId));

    const [movement] = await tx
      .insert(inventoryMovements)
      .values({
        shopId: locked.product.shopId,
        productId: input.productId,
        batchId: createdBatch.id,
        batchNumberSnapshot: createdBatch.batchNumber,
        movementType: 'opening_stock',
        quantityChange: input.quantity,
        previousQty: 0,
        newQty: input.quantity,
        unitCostSnapshotPaisa: unitCostPaisa,
        totalCostPaisa,
        referenceType: 'opening_stock',
        referenceId: input.productId,
        reason: 'Opening stock initialization',
        notes: input.notes?.trim() || null,
        idempotencyKey: input.idempotencyKey || null,
        userId: actor.id,
        createdAt: parsedDate,
      })
      .returning();

    await postOpeningStockJournalInTx(tx, {
      shopId: locked.product.shopId,
      movementId: movement.id,
      productId: input.productId,
      productName: locked.product.name,
      sku: locked.product.sku,
      totalCostPaisa,
      openingDate: parsedDate,
      createdBy: actor.id,
    });

    await writeAuditLog(
      {
        shopId: locked.product.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'OPENING_STOCK_CREATED',
        entityType: 'inventory_balance',
        entityId: input.productId,
        previousValues: {
          quantityOnHand: 0,
          weightedAverageCostPaisa: locked.balance.weightedAverageCostPaisa,
        },
        newValues: {
          shopId: locked.product.shopId,
          quantityOnHand: input.quantity,
          weightedAverageCostPaisa: unitCostPaisa,
          totalCostPaisa,
          batchId: createdBatch.id,
          batchNumber: createdBatch.batchNumber,
          expiryDate: createdBatch.expiryDate,
          openingDate: parsedDate.toISOString(),
          notes: input.notes?.trim() || null,
        },
        ipAddress,
      },
      tx
    );

    return {
      ok: true as const,
      status: 201 as const,
      movement,
      batch: createdBatch,
      balance: {
        productId: input.productId,
        quantityOnHand: input.quantity,
        weightedAverageCostPaisa: unitCostPaisa,
        openingStockInitialized: true,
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

  if (txRes.ok && !txRes.deduplicated) {
    await triggerProductStockEvaluationsSafe([input.productId]);
  }
  return txRes;
}

export async function recordInventoryAdjustment(
  actor: { id: number; role: string; shopId?: number | null },
  input: {
    productId: number;
    batchId?: number | null;
    adjustmentType: InventoryAdjustmentType;
    quantity?: number;
    countedQuantity?: number;
    unitCostPkr?: number; // already paisa via Zod
    batchNumber?: string | null;
    manufacturingDate?: string | null;
    expiryDate?: string | null;
    reason: string;
    notes?: string | null;
    idempotencyKey?: string;
  },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const {
    inventoryBalances,
    inventoryBatches,
    inventoryMovements,
    products,
  } = getRuntimeTables();

  if (input.idempotencyKey) {
    const existing = await db
      .select()
      .from(inventoryMovements)
      .where(eq(inventoryMovements.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (existing.length > 0) {
      return {
        ok: true as const,
        status: 200 as const,
        movement: existing[0],
        newQty: existing[0].newQty,
        deduplicated: true,
      };
    }
  }

  if (actor.role === 'seller' && (!actor.shopId || actor.shopId <= 0)) {
    return {
      ok: false as const,
      status: 403,
      code: 'SHOP_NOT_ASSIGNED',
      error: 'No active shop is assigned to this shopkeeper account. Contact the owner.',
    };
  }

  await ensureLegacyStockBatches();

  let txRes;
  try {
    txRes = await runInRuntimeTransaction(async (tx) => {
    if (input.idempotencyKey) {
      const existingTx = await tx
        .select()
        .from(inventoryMovements)
        .where(eq(inventoryMovements.idempotencyKey, input.idempotencyKey))
        .limit(1);
      if (existingTx.length > 0) {
        return {
          ok: true as const,
          status: 200 as const,
          movement: existingTx[0],
          newQty: existingTx[0].newQty,
          deduplicated: true,
        };
      }
    }

    const locked = await lockProductAndBalance(tx, input.productId);
    if (!locked) {
      return {
        ok: false as const,
        status: 404,
        code: 'PRODUCT_NOT_FOUND',
        error: 'Product not found',
      };
    }

    if (actor.shopId && locked.product.shopId !== actor.shopId) {
      if (actor.role === 'seller') {
        await writeAuditLog({
          shopId: actor.shopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'CROSS_SHOP_ACCESS_DENIED',
          actionResult: 'denied',
          entityType: 'product',
          entityId: input.productId,
          newValues: { recordShopId: locked.product.shopId, actorShopId: actor.shopId },
          ipAddress,
        }).catch(() => {});
      }
      return {
        ok: false as const,
        status: 403,
        code: 'CROSS_SHOP_ACCESS_DENIED',
        error: 'Access denied: Product belongs to another shop.',
      };
    }

    await assertShopActiveForWrite(tx, locked.product.shopId, actor);

    // Anti-fraud: Shopkeepers cannot perform unexplained manual stock reductions or mark stock as lost.
    if (
      actor.role === 'seller' &&
      (input.adjustmentType === 'manual_decrease' || input.adjustmentType === 'lost')
    ) {
      await writeAuditLog({
        shopId: locked.product.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'SHOPKEEPER_FORBIDDEN_STOCK_REDUCTION',
        actionResult: 'denied',
        entityType: 'product',
        entityId: input.productId,
        newValues: {
          adjustmentType: input.adjustmentType,
          quantity: input.quantity ?? null,
          reason: input.reason.trim(),
        },
        ipAddress,
      }).catch(() => {});
      return {
        ok: false as const,
        status: 403,
        code: 'OWNER_ONLY_STOCK_REDUCTION',
        error:
          'Shopkeepers cannot manually reduce or mark stock as lost. Please contact the Owner for approval.',
        _blockedReduction: {
          shopId: locked.product.shopId,
          productId: input.productId,
          productName: locked.product.name,
          sku: locked.product.sku,
          adjustmentType: input.adjustmentType,
          quantity: input.quantity ?? null,
        },
      };
    }

    const previousQty = normalizeQty(locked.balance.quantityOnHand);
    let delta = 0;

    if (input.adjustmentType === 'stock_correction') {
      if (input.countedQuantity === undefined) {
        return {
          ok: false as const,
          status: 400,
          code: 'COUNTED_QTY_REQUIRED',
          error: 'Physical counted quantity is required for a stock count correction',
        };
      }
      delta = subQty(input.countedQuantity, previousQty);
      if (compareQty(delta, 0) === 0) {
        return {
          ok: false as const,
          status: 400,
          code: 'NO_VARIANCE',
          error: `Physical count (${formatQty(input.countedQuantity)}) matches current system stock (${formatQty(previousQty)})`,
        };
      }
    } else {
      if (!input.quantity || input.quantity <= 0) {
        return {
          ok: false as const,
          status: 400,
          code: 'QUANTITY_REQUIRED',
          error: 'Quantity must be greater than zero',
        };
      }
      delta =
        input.adjustmentType === 'manual_increase'
          ? normalizeQty(input.quantity)
          : normalizeQty(-input.quantity);
    }

    const newQty = addQty(previousQty, delta);
    if (compareQty(newQty, 0) < 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'NEGATIVE_STOCK_NOT_ALLOWED',
        error: `Adjustment rejected: negative stock is not allowed (current: ${formatQty(previousQty)}, requested change: ${formatQty(delta)})`,
      };
    }

    const currentWac =
      locked.balance.weightedAverageCostPaisa > 0
        ? locked.balance.weightedAverageCostPaisa
        : locked.product.purchasePricePaisa;

    let unitCostSnapshotPaisa = currentWac;
    let nextWacPaisa = locked.balance.weightedAverageCostPaisa;

    // Anti-fraud: Shopkeepers can never override unitCostPkr or distort Weighted Average Cost.
    if (actor.role === 'owner' && delta > 0 && input.unitCostPkr !== undefined) {
      unitCostSnapshotPaisa = input.unitCostPkr;
      const addedTotal = calcAmountPaisaForQty(unitCostSnapshotPaisa, delta);
      nextWacPaisa = calculateWeightedAverageCostPaisa(
        previousQty,
        locked.balance.weightedAverageCostPaisa,
        delta,
        addedTotal
      );
    }

    const totalCostPaisa = calcAmountPaisaForQty(unitCostSnapshotPaisa, Math.abs(delta));
    const now = new Date();
    let affectedBatchId: number | null = null;
    let affectedBatchNumber: string | null = null;

    if (delta > 0) {
      if (input.batchId) {
        const bRows = await tx
          .select({
            id: inventoryBatches.id,
            productId: inventoryBatches.productId,
            batchNumber: inventoryBatches.batchNumber,
            remainingQuantity: inventoryBatches.remainingQuantity,
            status: inventoryBatches.status,
          })
          .from(inventoryBatches)
          .where(eq(inventoryBatches.id, input.batchId))
          .limit(1);
        if (bRows.length === 0) {
          return { ok: false as const, status: 404, code: 'BATCH_NOT_FOUND', error: 'Target batch not found' };
        }
        const br = bRows[0];
        if (Number(br.productId) !== input.productId) {
          return { ok: false as const, status: 400, code: 'BATCH_MISMATCH', error: 'Batch does not belong to selected product' };
        }
        if (br.status === 'written_off') {
          return { ok: false as const, status: 409, code: 'BATCH_WRITTEN_OFF', error: 'Cannot add stock to a written-off batch' };
        }
        await tx
          .update(inventoryBatches)
          .set({
            remainingQuantity: addQty(Number(br.remainingQuantity), delta),
            status: br.status === 'depleted' ? 'active' : br.status,
            updatedAt: now,
          })
          .where(eq(inventoryBatches.id, Number(br.id)));
        affectedBatchId = Number(br.id);
        affectedBatchNumber = br.batchNumber;
      } else {
        const batchNum =
          input.batchNumber?.trim() ||
          `ADJ-${locked.product.sku}-${String(Date.now()).slice(-6)}`;
        const [newBatch] = await tx
          .insert(inventoryBatches)
          .values({
            shopId: locked.product.shopId,
            batchNumber: batchNum,
            productId: input.productId,
            manufacturingDate: input.manufacturingDate || null,
            expiryDate: input.expiryDate || null,
            receivedDate: now,
            initialQuantity: delta,
            remainingQuantity: delta,
            unitCostSnapshotPaisa,
            status: 'active',
            isLegacy: false,
            notes: `Stock adjustment (${input.adjustmentType}): ${input.reason.trim()}`,
            createdBy: actor.id,
          })
          .returning();
        affectedBatchId = newBatch.id;
        affectedBatchNumber = newBatch.batchNumber;
      }
    } else {
      let toDeduct = normalizeQty(Math.abs(delta));
      const isLossType = ['damaged', 'expired', 'lost'].includes(input.adjustmentType);
      if (input.batchId) {
        const bRows = await tx
          .select({
            id: inventoryBatches.id,
            productId: inventoryBatches.productId,
            batchNumber: inventoryBatches.batchNumber,
            remainingQuantity: inventoryBatches.remainingQuantity,
            writtenOffQty: inventoryBatches.writtenOffQty,
            status: inventoryBatches.status,
          })
          .from(inventoryBatches)
          .where(eq(inventoryBatches.id, input.batchId))
          .limit(1);
        if (bRows.length === 0) {
          return { ok: false as const, status: 404, code: 'BATCH_NOT_FOUND', error: 'Target batch not found' };
        }
        const br = bRows[0];
        if (Number(br.productId) !== input.productId) {
          return { ok: false as const, status: 400, code: 'BATCH_MISMATCH', error: 'Batch does not belong to selected product' };
        }
        const rem = normalizeQty(Number(br.remainingQuantity));
        if (compareQty(rem, toDeduct) < 0) {
          return {
            ok: false as const,
            status: 400,
            code: 'NEGATIVE_BATCH_STOCK_NOT_ALLOWED',
            error: `Batch ${br.batchNumber} only has ${formatQty(rem)} units remaining; cannot deduct ${formatQty(toDeduct)}`,
          };
        }
        const nextRem = subQty(rem, toDeduct);
        await tx
          .update(inventoryBatches)
          .set({
            remainingQuantity: nextRem,
            ...(isLossType
              ? {
                  writtenOffQty: addQty(Number(br.writtenOffQty || 0), toDeduct),
                  writtenOffType: input.adjustmentType,
                  writtenOffReason: input.reason.trim(),
                  writtenOffAt: now,
                  writtenOffBy: actor.id,
                }
              : {}),
            status: compareQty(nextRem, 0) === 0 ? (isLossType ? 'written_off' : 'depleted') : br.status,
            updatedAt: now,
          })
          .where(eq(inventoryBatches.id, Number(br.id)));
        affectedBatchId = Number(br.id);
        affectedBatchNumber = br.batchNumber;
      } else {
        const batchesRows = await tx
          .select({
            id: inventoryBatches.id,
            batchNumber: inventoryBatches.batchNumber,
            remainingQuantity: inventoryBatches.remainingQuantity,
            writtenOffQty: inventoryBatches.writtenOffQty,
            status: inventoryBatches.status,
          })
          .from(inventoryBatches)
          .where(
            and(
              eq(inventoryBatches.productId, input.productId),
              gt(inventoryBatches.remainingQuantity, 0)
            )
          )
          .orderBy(
            sqlNullsLastAsc(inventoryBatches.expiryDate),
            asc(inventoryBatches.receivedDate),
            asc(inventoryBatches.id)
          );
        const touchedNames: string[] = [];
        for (const r of batchesRows) {
          if (compareQty(toDeduct, 0) <= 0) break;
          const rem = normalizeQty(Number(r.remainingQuantity));
          const take = compareQty(toDeduct, rem) <= 0 ? toDeduct : rem;
          const nextRem = subQty(rem, take);
          await tx
            .update(inventoryBatches)
            .set({
              remainingQuantity: nextRem,
              ...(isLossType
                ? {
                    writtenOffQty: addQty(Number(r.writtenOffQty || 0), take),
                    writtenOffType: input.adjustmentType,
                    writtenOffReason: input.reason.trim(),
                    writtenOffAt: now,
                    writtenOffBy: actor.id,
                  }
                : {}),
              status: compareQty(nextRem, 0) === 0 ? (isLossType ? 'written_off' : 'depleted') : r.status,
              updatedAt: now,
            })
            .where(eq(inventoryBatches.id, Number(r.id)));
          if (affectedBatchId === null) affectedBatchId = Number(r.id);
          touchedNames.push(r.batchNumber);
          toDeduct = subQty(toDeduct, take);
        }
        if (touchedNames.length > 0) {
          affectedBatchNumber = touchedNames.join(', ');
        }
      }
    }

    await tx
      .update(inventoryBalances)
      .set({
        quantityOnHand: newQty,
        weightedAverageCostPaisa: nextWacPaisa,
        updatedAt: now,
      })
      .where(eq(inventoryBalances.productId, input.productId));

    await tx
      .update(products)
      .set({
        currentQty: newQty,
        updatedAt: now,
      })
      .where(eq(products.id, input.productId));

    const [movement] = await tx
      .insert(inventoryMovements)
      .values({
        shopId: locked.product.shopId,
        productId: input.productId,
        batchId: affectedBatchId,
        batchNumberSnapshot: affectedBatchNumber,
        movementType: input.adjustmentType,
        quantityChange: delta,
        previousQty,
        newQty,
        unitCostSnapshotPaisa,
        totalCostPaisa,
        referenceType: 'inventory_adjustment',
        referenceId: input.productId,
        reason: input.reason.trim(),
        notes: input.notes?.trim() || null,
        idempotencyKey: input.idempotencyKey || null,
        userId: actor.id,
      })
      .returning();

    await postInventoryAdjustmentJournalInTx(tx, {
      shopId: locked.product.shopId,
      movementId: movement.id,
      productName: locked.product.name,
      sku: locked.product.sku,
      movementType: input.adjustmentType,
      quantityChange: delta,
      totalCostPaisa,
      reason: input.reason.trim(),
      createdAt: now,
      createdBy: actor.id,
    });

    const auditAction =
      input.adjustmentType === 'damaged'
        ? 'DAMAGED_STOCK_RECORDED'
        : input.adjustmentType === 'expired'
        ? 'EXPIRED_STOCK_RECORDED'
        : 'STOCK_ADJUSTED';

    await writeAuditLog(
      {
        shopId: locked.product.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: auditAction,
        entityType: 'inventory_movement',
        entityId: movement.id,
        previousValues: {
          productId: input.productId,
          quantityOnHand: previousQty,
          weightedAverageCostPaisa: locked.balance.weightedAverageCostPaisa,
        },
        newValues: {
          shopId: locked.product.shopId,
          productId: input.productId,
          batchId: affectedBatchId,
          batchNumber: affectedBatchNumber,
          adjustmentType: input.adjustmentType,
          quantityChange: delta,
          quantityOnHand: newQty,
          unitCostSnapshotPaisa,
          totalCostPaisa,
          reason: input.reason.trim(),
          notes: input.notes?.trim() || null,
        },
        ipAddress,
      },
      tx
    );

    return {
      ok: true as const,
      status: 201 as const,
      movement,
      newQty,
      weightedAverageCostPaisa: nextWacPaisa,
      deduplicated: false,
      _shopId: locked.product.shopId,
      _productName: locked.product.name,
      _sku: locked.product.sku,
    };
  });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    throw err;
  }

  if (!txRes.ok && '_blockedReduction' in txRes && txRes._blockedReduction) {
    const br = txRes._blockedReduction;
    await triggerShopkeeperProductChangeNotificationSafe({
      shopId: br.shopId,
      productId: br.productId,
      productName: br.productName,
      sku: br.sku,
      actorUserId: actor.id,
      eventKind: 'BLOCKED_STOCK_REDUCTION',
      summary: `Attempted ${br.adjustmentType.replace(/_/g, ' ')} of ${br.quantity ?? '?'} unit(s). Reason: ${input.reason.trim()}`,
    });
    return {
      ok: false as const,
      status: txRes.status,
      code: txRes.code,
      error: txRes.error,
    };
  }

  if (txRes.ok && !txRes.deduplicated && txRes._productName !== undefined && txRes._sku !== undefined) {
    await triggerInventoryAdjustmentNotificationSafe({
      shopId: txRes._shopId,
      productId: input.productId,
      productName: txRes._productName,
      sku: txRes._sku,
      movementId: txRes.movement.id,
      movementType: input.adjustmentType,
      quantityChange: txRes.movement.quantityChange,
      totalCostPaisa: txRes.movement.totalCostPaisa,
      reason: input.reason.trim(),
      batchNumber: txRes.movement.batchNumberSnapshot,
      actorRole: actor.role,
      actorUserId: actor.id,
    });
    return {
      ok: true as const,
      status: txRes.status,
      movement: txRes.movement,
      newQty: txRes.newQty,
      weightedAverageCostPaisa: txRes.weightedAverageCostPaisa,
      deduplicated: false,
    };
  }
  return txRes;
}
