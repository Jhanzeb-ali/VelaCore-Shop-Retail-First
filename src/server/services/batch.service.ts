import { and, asc, desc, eq, gt, inArray, or, sql, type SQL } from 'drizzle-orm';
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
  sqlInIntList,
  sqlNullsLastAsc,
  toBool,
  toDateValue,
  toNullableDateValue,
} from '../../db/dialect.ts';
import { writeAuditLog } from '../security.ts';
import {
  diffKarachiDays,
  isBatchExpiredYmd,
  shiftKarachiDays,
  todayKarachiYmd,
} from '../format.ts';
import { lockProductAndBalance } from './inventory.service.ts';
import { postInventoryAdjustmentJournalInTx } from './accounting.service.ts';
import {
  triggerInventoryAdjustmentNotificationSafe,
  triggerProductStockEvaluationsSafe,
} from './notification-triggers.service.ts';
import { assertShopActiveForWrite, ShopAccessError } from './shop-scope.service.ts';
import {
  addQty,
  calcAmountPaisaForQty,
  compareQty,
  formatQty,
  normalizeQty,
  subQty,
} from '../../shared/catalog.ts';

type TxExecutor = RuntimeDb;

let legacyEnsuredAtMs = 0;
let legacyEnsuredDbRef: object | null = null;
let inFlightLegacyBatchCheck: Promise<number> | null = null;
const LEGACY_BATCH_CHECK_TTL_MS = 60_000;

export function resetLegacyStockBatchThrottle() {
  legacyEnsuredAtMs = 0;
  legacyEnsuredDbRef = null;
  inFlightLegacyBatchCheck = null;
}

export async function ensureLegacyStockBatches(force = false): Promise<number> {
  const db = getRuntimeDb();
  const nowMs = Date.now();
  if (
    !force &&
    legacyEnsuredDbRef === db &&
    nowMs - legacyEnsuredAtMs < LEGACY_BATCH_CHECK_TTL_MS
  ) {
    return 0;
  }
  if (!force && inFlightLegacyBatchCheck && legacyEnsuredDbRef === db) {
    return inFlightLegacyBatchCheck;
  }

  legacyEnsuredDbRef = db;

  const run = async (): Promise<number> => {
    const { inventoryBatches } = getRuntimeTables();

    const missingRows = await executeRawRows<{
      product_id: number;
      shop_id: number;
      sku: string;
      qty: number;
      wac_paisa: number | string;
    }>(
      db,
      sql`
      SELECT p.id AS product_id,
             p.shop_id AS shop_id,
             p.sku,
             ROUND(COALESCE(ib.quantity_on_hand, p.current_qty), 3) AS qty,
             CAST(COALESCE(ib.weighted_average_cost_paisa, p.purchase_price_paisa) AS INTEGER) AS wac_paisa
      FROM products p
      LEFT JOIN inventory_balances ib ON ib.product_id = p.id
      WHERE COALESCE(ib.quantity_on_hand, p.current_qty) > 0
        AND NOT EXISTS (
          SELECT 1 FROM inventory_batches b WHERE b.product_id = p.id
        )
    `
    );

    if (missingRows.length === 0) {
      legacyEnsuredAtMs = Date.now();
      return 0;
    }

    let created = 0;
    await runInRuntimeTransaction(async (tx) => {
      for (const row of missingRows) {
        const pid = Number(row.product_id);
        const qty = Number(row.qty);
        const shopId = Number(row.shop_id);
        if (qty <= 0 || !Number.isInteger(shopId) || shopId <= 0) continue;

        const existing = await tx
          .select({ id: inventoryBatches.id })
          .from(inventoryBatches)
          .where(eq(inventoryBatches.productId, pid))
          .limit(1);
        if (existing.length > 0) continue;

        await tx.insert(inventoryBatches).values({
          shopId,
          batchNumber: `LEGACY-${row.sku}`,
          productId: pid,
          manufacturingDate: null,
          expiryDate: null,
          receivedDate: new Date(),
          initialQuantity: qty,
          remainingQuantity: qty,
          unitCostSnapshotPaisa: Number(row.wac_paisa || 0),
          status: 'active',
          isLegacy: true,
          notes: 'Migrated existing pre-batch inventory balance without invented batch or expiry dates',
        });
        created += 1;
      }
    });

    legacyEnsuredAtMs = Date.now();
    return created;
  };

  if (force) {
    return run();
  }

  const promise = run().finally(() => {
    if (inFlightLegacyBatchCheck === promise) {
      inFlightLegacyBatchCheck = null;
    }
  });
  inFlightLegacyBatchCheck = promise;
  return promise;
}

export interface ProductStockBreakdown {
  productId: number;
  saleableQty: number;
  expiredOnHandQty: number;
  quarantinedQty: number;
  totalOnHandQty: number;
  activeBatchCount: number;
  nearestExpiryDate: string | null;
}

export async function getProductStockBreakdownMap(
  executor: RuntimeDb = getRuntimeDb(),
  productIds?: number[],
  options?: {
    skipEnsureLegacy?: boolean;
    shopId?: number | null;
    shopIds?: number[] | null;
  }
): Promise<Map<number, ProductStockBreakdown>> {
  if (!options?.skipEnsureLegacy) {
    await ensureLegacyStockBatches();
  }
  const todayYmd = todayKarachiYmd();

  if (productIds && productIds.length === 0) {
    return new Map();
  }

  const filterClauses: SQL[] = [];
  if (productIds && productIds.length > 0) {
    filterClauses.push(sql`${sqlInIntList(sql`b.product_id`, productIds)}`);
  }
  if (options?.shopId && options.shopId > 0) {
    filterClauses.push(sql`b.shop_id = ${options.shopId}`);
  } else if (options?.shopIds && options.shopIds.length > 0) {
    filterClauses.push(sql`${sqlInIntList(sql`b.shop_id`, options.shopIds)}`);
  }

  const filterSql =
    filterClauses.length > 0 ? sql`WHERE ${sql.join(filterClauses, sql` AND `)}` : sql``;

  const rows = await executeRawRows<{
    product_id: number;
    saleable_qty: number;
    expired_on_hand_qty: number;
    quarantined_qty: number;
    total_on_hand_qty: number;
    active_batch_count: number;
    nearest_expiry_date: string | null;
  }>(
    executor,
    sql`
      SELECT
        b.product_id,
        ROUND(COALESCE(SUM(CASE
          WHEN b.status = 'active' AND b.remaining_quantity > 0 AND (b.expiry_date IS NULL OR b.expiry_date >= ${todayYmd})
          THEN b.remaining_quantity ELSE 0 END), 0), 3) AS saleable_qty,
        ROUND(COALESCE(SUM(CASE
          WHEN b.remaining_quantity > 0 AND ((b.status = 'expired') OR (b.status = 'active' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd}))
          THEN b.remaining_quantity ELSE 0 END), 0), 3) AS expired_on_hand_qty,
        ROUND(COALESCE(SUM(CASE
          WHEN b.status = 'quarantined' AND b.remaining_quantity > 0
          THEN b.remaining_quantity ELSE 0 END), 0), 3) AS quarantined_qty,
        ROUND(COALESCE(SUM(CASE
          WHEN b.status IN ('active', 'quarantined', 'expired') AND b.remaining_quantity > 0
          THEN b.remaining_quantity ELSE 0 END), 0), 3) AS total_on_hand_qty,
        CAST(COUNT(*) FILTER (
          WHERE b.status = 'active' AND b.remaining_quantity > 0 AND (b.expiry_date IS NULL OR b.expiry_date >= ${todayYmd})
        ) AS INTEGER) AS active_batch_count,
        MIN(CASE
          WHEN b.status = 'active' AND b.remaining_quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd}
          THEN b.expiry_date ELSE NULL END) AS nearest_expiry_date
      FROM inventory_batches b
      ${filterSql}
      GROUP BY b.product_id
    `
  );

  const map = new Map<number, ProductStockBreakdown>();
  for (const r of rows) {
    const productId = Number(r.product_id);
    map.set(productId, {
      productId,
      saleableQty: Number(r.saleable_qty || 0),
      expiredOnHandQty: Number(r.expired_on_hand_qty || 0),
      quarantinedQty: Number(r.quarantined_qty || 0),
      totalOnHandQty: Number(r.total_on_hand_qty || 0),
      activeBatchCount: Number(r.active_batch_count || 0),
      nearestExpiryDate: r.nearest_expiry_date || null,
    });
  }
  return map;
}

export function getEffectiveBatchStatus(
  status: string,
  remainingQuantity: number,
  expiryDate: string | null,
  todayYmd: string = todayKarachiYmd()
): string {
  if (status === 'written_off') return 'written_off';
  if (remainingQuantity <= 0 || status === 'depleted') return 'depleted';
  if (status === 'quarantined') return 'quarantined';
  if (status === 'expired' || isBatchExpiredYmd(expiryDate, todayYmd)) return 'expired';
  return 'active';
}

export function sanitizeBatchForRole<
  T extends {
    unitCostSnapshotPaisa?: number | null;
    remainingCostValuePaisa?: number | null;
    supplierId?: number | null;
    supplierName?: string | null;
    purchaseId?: number | null;
    purchaseNumber?: string | null;
  },
>(row: T, role: 'owner' | 'seller') {
  if (role === 'owner') return row;
  const {
    unitCostSnapshotPaisa: _cost,
    remainingCostValuePaisa: _val,
    supplierId: _supId,
    supplierName: _supName,
    purchaseId: _purId,
    purchaseNumber: _purNum,
    ...safe
  } = row;
  return safe;
}

export function sanitizeMovementForRole<
  T extends {
    unitCostSnapshotPaisa?: number | null;
    totalCostPaisa?: number | null;
  },
>(movement: T, role: string) {
  if (role === 'owner') return movement;
  const {
    unitCostSnapshotPaisa: _unitCost,
    totalCostPaisa: _totalCost,
    ...safe
  } = movement;
  return safe;
}

export async function listBatches(params: {
  q?: string;
  productId?: number;
  categoryId?: number;
  supplierId?: number;
  status: string;
  expiryWindow: string;
  page: number;
  pageSize: number;
  role: 'owner' | 'seller';
  shopId?: number | null;
  shopIds?: number[] | null;
  posOnly?: boolean;
}) {
  const db = getRuntimeDb();
  const { categories, inventoryBatches, products, shops, stockPurchases, suppliers } = getRuntimeTables();

  await ensureLegacyStockBatches();
  const todayYmd = todayKarachiYmd();
  const plus7 = shiftKarachiDays(todayYmd, 7);
  const plus30 = shiftKarachiDays(todayYmd, 30);
  const plus60 = shiftKarachiDays(todayYmd, 60);
  const plus90 = shiftKarachiDays(todayYmd, 90);

  const conditions: SQL[] = [];
  if (params.shopId && params.shopId > 0) {
    conditions.push(eq(inventoryBatches.shopId, params.shopId));
  } else if (params.shopIds && params.shopIds.length > 0) {
    conditions.push(inArray(inventoryBatches.shopId, params.shopIds));
  }
  if (params.productId) conditions.push(eq(inventoryBatches.productId, params.productId));
  if (params.categoryId) conditions.push(eq(products.categoryId, params.categoryId));
  if (params.supplierId) conditions.push(eq(inventoryBatches.supplierId, params.supplierId));

  if (params.posOnly) {
    conditions.push(eq(inventoryBatches.status, 'active'));
    conditions.push(sql`${inventoryBatches.remainingQuantity} > 0`);
    conditions.push(
      sql`(${inventoryBatches.expiryDate} IS NULL OR ${inventoryBatches.expiryDate} >= ${todayYmd})`
    );
  } else if (params.status === 'non_depleted') {
    conditions.push(
      sql`(${inventoryBatches.remainingQuantity} > 0 OR ${inventoryBatches.status} = 'written_off')`
    );
  } else if (params.status === 'expired') {
    conditions.push(
      sql`${inventoryBatches.remainingQuantity} > 0 AND (${inventoryBatches.status} = 'expired' OR (${inventoryBatches.status} = 'active' AND ${inventoryBatches.expiryDate} IS NOT NULL AND ${inventoryBatches.expiryDate} < ${todayYmd}))`
    );
  } else if (params.status === 'active') {
    conditions.push(
      sql`${inventoryBatches.status} = 'active' AND ${inventoryBatches.remainingQuantity} > 0 AND (${inventoryBatches.expiryDate} IS NULL OR ${inventoryBatches.expiryDate} >= ${todayYmd})`
    );
  } else if (params.status === 'depleted') {
    conditions.push(
      sql`(${inventoryBatches.status} = 'depleted' OR (${inventoryBatches.remainingQuantity} <= 0 AND ${inventoryBatches.status} != 'written_off'))`
    );
  } else if (params.status !== 'all') {
    conditions.push(eq(inventoryBatches.status, params.status));
  }

  if (params.expiryWindow === 'expired') {
    conditions.push(
      sql`${inventoryBatches.expiryDate} IS NOT NULL AND ${inventoryBatches.expiryDate} < ${todayYmd}`
    );
  } else if (params.expiryWindow === '7') {
    conditions.push(
      sql`${inventoryBatches.expiryDate} IS NOT NULL AND ${inventoryBatches.expiryDate} >= ${todayYmd} AND ${inventoryBatches.expiryDate} <= ${plus7}`
    );
  } else if (params.expiryWindow === '30') {
    conditions.push(
      sql`${inventoryBatches.expiryDate} IS NOT NULL AND ${inventoryBatches.expiryDate} >= ${todayYmd} AND ${inventoryBatches.expiryDate} <= ${plus30}`
    );
  } else if (params.expiryWindow === '60') {
    conditions.push(
      sql`${inventoryBatches.expiryDate} IS NOT NULL AND ${inventoryBatches.expiryDate} >= ${todayYmd} AND ${inventoryBatches.expiryDate} <= ${plus60}`
    );
  } else if (params.expiryWindow === '90') {
    conditions.push(
      sql`${inventoryBatches.expiryDate} IS NOT NULL AND ${inventoryBatches.expiryDate} >= ${todayYmd} AND ${inventoryBatches.expiryDate} <= ${plus90}`
    );
  } else if (params.expiryWindow === 'missing') {
    conditions.push(
      sql`${inventoryBatches.expiryDate} IS NULL AND ${products.expiryTrackingEnabled} = TRUE`
    );
  }

  if (params.q && params.q.trim()) {
    const pattern = `%${params.q.trim()}%`;
    conditions.push(
      or(
        ciLike(inventoryBatches.batchNumber, pattern),
        ciLike(products.name, pattern),
        ciLike(products.sku, pattern),
        ciLike(products.brand, pattern)
      )!
    );
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
  const offset = (params.page - 1) * params.pageSize;

  const [countRes, rows] = await Promise.all([
    db
      .select({ total: sqlCountAllInt() })
      .from(inventoryBatches)
      .innerJoin(products, eq(inventoryBatches.productId, products.id))
      .where(whereClause),
    db
      .select({
        id: inventoryBatches.id,
        shopId: inventoryBatches.shopId,
        shopCode: shops.code,
        shopName: shops.name,
        batchNumber: inventoryBatches.batchNumber,
        productId: inventoryBatches.productId,
        productName: products.name,
        sku: products.sku,
        unit: products.unit,
        categoryId: products.categoryId,
        categoryName: categories.name,
        expiryTrackingEnabled: products.expiryTrackingEnabled,
        batchTrackingEnabled: products.batchTrackingEnabled,
        defaultExpiryAlertDays: products.defaultExpiryAlertDays,
        sellingPricePaisa: products.sellingPricePaisa,
        purchaseId: inventoryBatches.purchaseId,
        purchaseNumber: stockPurchases.purchaseNumber,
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
        quarantinedAt: inventoryBatches.quarantinedAt,
        writtenOffQty: inventoryBatches.writtenOffQty,
        writtenOffReason: inventoryBatches.writtenOffReason,
        writtenOffType: inventoryBatches.writtenOffType,
        writtenOffAt: inventoryBatches.writtenOffAt,
        notes: inventoryBatches.notes,
        createdAt: inventoryBatches.createdAt,
      })
      .from(inventoryBatches)
      .leftJoin(shops, eq(inventoryBatches.shopId, shops.id))
      .innerJoin(products, eq(inventoryBatches.productId, products.id))
      .leftJoin(categories, eq(products.categoryId, categories.id))
      .leftJoin(stockPurchases, eq(inventoryBatches.purchaseId, stockPurchases.id))
      .leftJoin(suppliers, eq(inventoryBatches.supplierId, suppliers.id))
      .where(whereClause)
      .orderBy(
        sqlNullsLastAsc(inventoryBatches.expiryDate),
        asc(inventoryBatches.receivedDate),
        asc(inventoryBatches.id)
      )
      .limit(params.pageSize)
      .offset(offset),
  ]);

  const total = countRes[0]?.total ?? 0;

  return {
    batches: rows.map((r) => {
      const effectiveStatus = getEffectiveBatchStatus(
        r.status,
        r.remainingQuantity,
        r.expiryDate,
        todayYmd
      );
      const daysUntilExpiry = r.expiryDate ? diffKarachiDays(todayYmd, r.expiryDate) : null;
      const remainingCostValuePaisa = calcAmountPaisaForQty(
        Math.max(0, r.unitCostSnapshotPaisa),
        Math.max(0, r.remainingQuantity)
      );
      const fullRow = {
        ...r,
        effectiveStatus,
        daysUntilExpiry,
        remainingCostValuePaisa,
      };
      return params.posOnly || params.role !== 'owner'
        ? sanitizeBatchForRole(fullRow, 'seller')
        : fullRow;
    }),
    pagination: {
      total,
      page: params.page,
      pageSize: params.pageSize,
      totalPages: Math.max(1, Math.ceil(total / params.pageSize)),
    },
  };
}

export async function getBatchDetail(
  batchId: number,
  role: 'owner' | 'seller',
  shopId?: number | null,
  actor?: { id: number; role: string; ipAddress?: string | null }
) {
  const db = getRuntimeDb();
  const {
    categories,
    inventoryBatches,
    inventoryMovements,
    products,
    shops,
    stockPurchases,
    suppliers,
    users,
  } = getRuntimeTables();

  await ensureLegacyStockBatches();
  const todayYmd = todayKarachiYmd();

  const rows = await db
    .select({
      id: inventoryBatches.id,
      shopId: inventoryBatches.shopId,
      shopCode: shops.code,
      shopName: shops.name,
      batchNumber: inventoryBatches.batchNumber,
      productId: inventoryBatches.productId,
      productName: products.name,
      sku: products.sku,
      unit: products.unit,
      categoryName: categories.name,
      sellingPricePaisa: products.sellingPricePaisa,
      purchaseId: inventoryBatches.purchaseId,
      purchaseNumber: stockPurchases.purchaseNumber,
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
      parentBatchId: inventoryBatches.parentBatchId,
      quarantineReason: inventoryBatches.quarantineReason,
      quarantinedAt: inventoryBatches.quarantinedAt,
      writtenOffQty: inventoryBatches.writtenOffQty,
      writtenOffReason: inventoryBatches.writtenOffReason,
      writtenOffType: inventoryBatches.writtenOffType,
      writtenOffAt: inventoryBatches.writtenOffAt,
      notes: inventoryBatches.notes,
      createdAt: inventoryBatches.createdAt,
    })
    .from(inventoryBatches)
    .leftJoin(shops, eq(inventoryBatches.shopId, shops.id))
    .innerJoin(products, eq(inventoryBatches.productId, products.id))
    .leftJoin(categories, eq(products.categoryId, categories.id))
    .leftJoin(stockPurchases, eq(inventoryBatches.purchaseId, stockPurchases.id))
    .leftJoin(suppliers, eq(inventoryBatches.supplierId, suppliers.id))
    .where(eq(inventoryBatches.id, batchId))
    .limit(1);

  if (rows.length === 0) return null;
  const r = rows[0];

  if (shopId && Number(r.shopId) !== shopId) {
    if (actor?.role === 'seller') {
      await writeAuditLog({
        shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'inventory_batch',
        entityId: batchId,
        newValues: { requestedId: batchId, recordShopId: r.shopId, actorShopId: shopId },
        ipAddress: actor.ipAddress ?? null,
      }).catch(() => {});
    }
    throw new ShopAccessError(
      403,
      'CROSS_SHOP_ACCESS_DENIED',
      'Access denied: Batch belongs to another shop.'
    );
  }

  const effectiveStatus = getEffectiveBatchStatus(r.status, r.remainingQuantity, r.expiryDate, todayYmd);
  if (role !== 'owner' && !shopId && effectiveStatus !== 'active') {
    return null;
  }

  const daysUntilExpiry = r.expiryDate ? diffKarachiDays(todayYmd, r.expiryDate) : null;
  const remainingCostValuePaisa = calcAmountPaisaForQty(
    Math.max(0, r.unitCostSnapshotPaisa),
    Math.max(0, r.remainingQuantity)
  );

  const movements = await db
    .select({
      id: inventoryMovements.id,
      movementType: inventoryMovements.movementType,
      quantityChange: inventoryMovements.quantityChange,
      previousQty: inventoryMovements.previousQty,
      newQty: inventoryMovements.newQty,
      reason: inventoryMovements.reason,
      notes: inventoryMovements.notes,
      userName: users.fullName,
      createdAt: inventoryMovements.createdAt,
    })
    .from(inventoryMovements)
    .leftJoin(users, eq(inventoryMovements.userId, users.id))
    .where(eq(inventoryMovements.batchId, batchId))
    .orderBy(desc(inventoryMovements.createdAt), desc(inventoryMovements.id))
    .limit(100);

  const fullBatch = {
    ...r,
    effectiveStatus,
    daysUntilExpiry,
    remainingCostValuePaisa,
  };

  return {
    batch: role === 'owner' ? fullBatch : sanitizeBatchForRole(fullBatch, 'seller'),
    movements,
  };
}

export async function getActiveSaleableBatchesForProduct(
  productId: number,
  role: 'owner' | 'seller',
  shopId?: number | null,
  actor?: { id: number; role: string; ipAddress?: string | null }
) {
  const db = getRuntimeDb();
  const { inventoryBatches, products } = getRuntimeTables();

  if (shopId) {
    const [prod] = await db
      .select({ id: products.id, shopId: products.shopId })
      .from(products)
      .where(eq(products.id, productId))
      .limit(1);
    if (prod && Number(prod.shopId) !== shopId) {
      if (actor?.role === 'seller') {
        await writeAuditLog({
          shopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'CROSS_SHOP_ACCESS_DENIED',
          actionResult: 'denied',
          entityType: 'product',
          entityId: productId,
          newValues: { requestedId: productId, recordShopId: prod.shopId, actorShopId: shopId },
          ipAddress: actor.ipAddress ?? null,
        }).catch(() => {});
      }
      throw new ShopAccessError(
        403,
        'CROSS_SHOP_ACCESS_DENIED',
        'Access denied: Product belongs to another shop.'
      );
    }
  }

  await ensureLegacyStockBatches();
  const todayYmd = todayKarachiYmd();
  const rows = await db
    .select({
      id: inventoryBatches.id,
      shopId: inventoryBatches.shopId,
      batchNumber: inventoryBatches.batchNumber,
      manufacturingDate: inventoryBatches.manufacturingDate,
      expiryDate: inventoryBatches.expiryDate,
      receivedDate: inventoryBatches.receivedDate,
      remainingQuantity: inventoryBatches.remainingQuantity,
      isLegacy: inventoryBatches.isLegacy,
      unitCostSnapshotPaisa: inventoryBatches.unitCostSnapshotPaisa,
    })
    .from(inventoryBatches)
    .where(
      and(
        eq(inventoryBatches.productId, productId),
        eq(inventoryBatches.status, 'active'),
        sql`${inventoryBatches.remainingQuantity} > 0`,
        sql`(${inventoryBatches.expiryDate} IS NULL OR ${inventoryBatches.expiryDate} >= ${todayYmd})`
      )
    )
    .orderBy(
      sqlNullsLastAsc(inventoryBatches.expiryDate),
      asc(inventoryBatches.receivedDate),
      asc(inventoryBatches.id)
    );

  return rows.map((b, idx) => {
    const daysUntilExpiry = b.expiryDate ? diffKarachiDays(todayYmd, b.expiryDate) : null;
    const base = {
      id: b.id,
      shopId: b.shopId,
      batchNumber: b.batchNumber,
      manufacturingDate: b.manufacturingDate,
      expiryDate: b.expiryDate,
      receivedDate: b.receivedDate,
      remainingQuantity: b.remainingQuantity,
      isLegacy: b.isLegacy,
      daysUntilExpiry,
      fefoRank: idx + 1,
    };
    return role === 'owner'
      ? { ...base, unitCostSnapshotPaisa: b.unitCostSnapshotPaisa }
      : base;
  });
}

export interface BatchSaleAllocationResult {
  batchId: number;
  batchNumber: string;
  expiryDate: string | null;
  quantityAllocated: number;
  unitCostSnapshotPaisa: number;
}

/**
 * Allocates sale quantity across valid active, non-quarantined, non-expired batches in FEFO order
 * inside an active transaction, locking all candidate batches FOR UPDATE.
 */
export async function allocateSaleBatchesFefoInTx(
  tx: TxExecutor,
  params: {
    productId: number;
    productName: string;
    quantity: number;
    preferredBatchId?: number | null;
    allowManualOverride: boolean;
    todayYmd?: string;
  }
): Promise<
  | { ok: true; allocations: BatchSaleAllocationResult[] }
  | { ok: false; status: number; code: string; error: string }
> {
  const { inventoryBatches } = getRuntimeTables();
  const todayYmd = params.todayYmd || todayKarachiYmd();

  if (params.preferredBatchId && !params.allowManualOverride) {
    return {
      ok: false,
      status: 403,
      code: 'BATCH_OVERRIDE_FORBIDDEN',
      error: 'Only the shop owner can override automatic FEFO batch selection',
    };
  }

  const lockedRows = await tx
    .select({
      id: inventoryBatches.id,
      batchNumber: inventoryBatches.batchNumber,
      expiryDate: inventoryBatches.expiryDate,
      remainingQuantity: inventoryBatches.remainingQuantity,
      status: inventoryBatches.status,
      unitCostSnapshotPaisa: inventoryBatches.unitCostSnapshotPaisa,
      receivedDate: inventoryBatches.receivedDate,
    })
    .from(inventoryBatches)
    .where(
      and(
        eq(inventoryBatches.productId, params.productId),
        gt(inventoryBatches.remainingQuantity, 0)
      )
    )
    .orderBy(
      sqlNullsLastAsc(inventoryBatches.expiryDate),
      asc(inventoryBatches.receivedDate),
      asc(inventoryBatches.id)
    );

  const lockedBatches = lockedRows.map((r) => ({
    id: Number(r.id),
    batchNumber: r.batchNumber,
    expiryDate: r.expiryDate || null,
    remainingQuantity: Number(r.remainingQuantity),
    status: r.status,
    unitCostSnapshotPaisa: Number(r.unitCostSnapshotPaisa || 0),
  }));

  let expiredQty = 0;
  let quarantinedQty = 0;
  const saleableBatches: typeof lockedBatches = [];

  for (const b of lockedBatches) {
    const rem = normalizeQty(b.remainingQuantity);
    if (b.status === 'quarantined') {
      quarantinedQty = addQty(quarantinedQty, rem);
    } else if (b.status === 'expired' || (b.status === 'active' && isBatchExpiredYmd(b.expiryDate, todayYmd))) {
      expiredQty = addQty(expiredQty, rem);
    } else if (b.status === 'active') {
      saleableBatches.push({ ...b, remainingQuantity: rem });
    }
  }

  const totalSaleable = saleableBatches.reduce((sum, b) => addQty(sum, b.remainingQuantity), 0);
  const requestedQty = normalizeQty(params.quantity);

  if (params.preferredBatchId) {
    const target = lockedBatches.find((b) => b.id === params.preferredBatchId);
    if (!target) {
      return {
        ok: false,
        status: 400,
        code: 'BATCH_NOT_FOUND',
        error: `Selected batch #${params.preferredBatchId} for ${params.productName} has no remaining stock`,
      };
    }
    if (target.status === 'quarantined') {
      return {
        ok: false,
        status: 400,
        code: 'BATCH_QUARANTINED',
        error: `Batch ${target.batchNumber} for ${params.productName} is quarantined and cannot be sold`,
      };
    }
    if (target.status === 'expired' || isBatchExpiredYmd(target.expiryDate, todayYmd)) {
      return {
        ok: false,
        status: 400,
        code: 'BATCH_EXPIRED',
        error: `Batch ${target.batchNumber} for ${params.productName} expired on ${target.expiryDate} and cannot be sold`,
      };
    }
    if (target.status !== 'active') {
      return {
        ok: false,
        status: 400,
        code: 'BATCH_NOT_SALEABLE',
        error: `Batch ${target.batchNumber} is not active for sale`,
      };
    }
    const targetRemaining = normalizeQty(target.remainingQuantity);
    if (compareQty(targetRemaining, requestedQty) < 0) {
      return {
        ok: false,
        status: 400,
        code: 'INSUFFICIENT_BATCH_STOCK',
        error: `Selected batch ${target.batchNumber} only has ${formatQty(targetRemaining)} units remaining for ${params.productName}`,
      };
    }

    const nextRem = subQty(targetRemaining, requestedQty);
    await tx
      .update(inventoryBatches)
      .set({
        remainingQuantity: nextRem,
        status: compareQty(nextRem, 0) === 0 ? 'depleted' : 'active',
        updatedAt: new Date(),
      })
      .where(eq(inventoryBatches.id, target.id));

    return {
      ok: true,
      allocations: [
        {
          batchId: target.id,
          batchNumber: target.batchNumber,
          expiryDate: target.expiryDate,
          quantityAllocated: requestedQty,
          unitCostSnapshotPaisa: target.unitCostSnapshotPaisa,
        },
      ],
    };
  }

  if (compareQty(totalSaleable, requestedQty) < 0) {
    const blockedDetails: string[] = [];
    if (expiredQty > 0) blockedDetails.push(`${formatQty(expiredQty)} expired`);
    if (quarantinedQty > 0) blockedDetails.push(`${formatQty(quarantinedQty)} quarantined`);
    const extraMsg = blockedDetails.length > 0 ? ` (${blockedDetails.join(', ')} blocked)` : '';
    return {
      ok: false,
      status: 400,
      code: 'INSUFFICIENT_SALEABLE_STOCK',
      error: `Insufficient saleable stock for ${params.productName}. Saleable: ${formatQty(totalSaleable)}${extraMsg}, Requested: ${formatQty(requestedQty)}`,
    };
  }

  let needed = requestedQty;
  const allocations: BatchSaleAllocationResult[] = [];
  const now = new Date();

  for (const b of saleableBatches) {
    if (compareQty(needed, 0) <= 0) break;
    const take = compareQty(needed, b.remainingQuantity) <= 0 ? needed : b.remainingQuantity;
    const nextRem = subQty(b.remainingQuantity, take);
    await tx
      .update(inventoryBatches)
      .set({
        remainingQuantity: nextRem,
        status: compareQty(nextRem, 0) === 0 ? 'depleted' : 'active',
        updatedAt: now,
      })
      .where(eq(inventoryBatches.id, b.id));

    allocations.push({
      batchId: b.id,
      batchNumber: b.batchNumber,
      expiryDate: b.expiryDate,
      quantityAllocated: take,
      unitCostSnapshotPaisa: b.unitCostSnapshotPaisa,
    });
    needed = subQty(needed, take);
  }

  return { ok: true, allocations };
}

export async function quarantineBatch(
  actor: { id: number; role: string; shopId?: number | null },
  batchId: number,
  input: {
    quantity?: number;
    reason: string;
    notes?: string | null;
    idempotencyKey?: string;
  },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { inventoryBatches, inventoryMovements } = getRuntimeTables();

  if (input.idempotencyKey) {
    const dup = await db
      .select()
      .from(inventoryMovements)
      .where(eq(inventoryMovements.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (dup.length > 0) {
      if (actor.shopId && Number(dup[0].shopId) !== actor.shopId) {
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Batch belongs to another shop.',
        };
      }
      return {
        ok: true as const,
        status: 200 as const,
        deduplicated: true,
        movement: sanitizeMovementForRole(dup[0], actor.role),
      };
    }
  }

  try {
    const txRes = await runInRuntimeTransaction(async (tx) => {
      const batchRows = await tx
        .select()
        .from(inventoryBatches)
        .where(eq(inventoryBatches.id, batchId))
        .limit(1);
      if (batchRows.length === 0) {
        return { ok: false as const, status: 404, code: 'BATCH_NOT_FOUND', error: 'Batch not found' };
      }
      const raw = batchRows[0];
      const recordShopId = Number(raw.shopId);

      if (actor.shopId && recordShopId !== actor.shopId) {
        if (actor.role === 'seller') {
          await writeAuditLog({
            shopId: actor.shopId,
            userId: actor.id,
            userRole: actor.role,
            action: 'CROSS_SHOP_ACCESS_DENIED',
            actionResult: 'denied',
            entityType: 'inventory_batch',
            entityId: batchId,
            newValues: { recordShopId, actorShopId: actor.shopId },
            ipAddress,
          }).catch(() => {});
        }
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Batch belongs to another shop.',
        };
      }

      await assertShopActiveForWrite(tx, recordShopId, actor);

    const remainingQty = normalizeQty(Number(raw.remainingQuantity));
    if (remainingQty <= 0 || raw.status === 'depleted' || raw.status === 'written_off') {
      return {
        ok: false as const,
        status: 409,
        code: 'BATCH_NOT_QUARANTINABLE',
        error: `Batch ${raw.batchNumber} cannot be quarantined in status "${raw.status}"`,
      };
    }
    if (raw.status === 'quarantined') {
      return {
        ok: false as const,
        status: 409,
        code: 'BATCH_ALREADY_QUARANTINED',
        error: `Batch ${raw.batchNumber} is already quarantined`,
      };
    }

    const qty = input.quantity !== undefined ? normalizeQty(input.quantity) : remainingQty;
    if (compareQty(qty, remainingQty) > 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'EXCEEDS_REMAINING_QTY',
        error: `Cannot quarantine ${formatQty(qty)} units; only ${formatQty(remainingQty)} units remain in batch ${raw.batchNumber}`,
      };
    }

    const locked = await lockProductAndBalance(tx, Number(raw.productId));
    if (!locked) {
      return { ok: false as const, status: 404, code: 'PRODUCT_NOT_FOUND', error: 'Product not found' };
    }

    const now = new Date();
    let quarantinedBatchId = Number(raw.id);
    let quarantinedBatchNumber = raw.batchNumber;

    if (compareQty(qty, remainingQty) === 0) {
      await tx
        .update(inventoryBatches)
        .set({
          status: 'quarantined',
          quarantineReason: input.reason.trim(),
          quarantinedAt: now,
          quarantinedBy: actor.id,
          notes: input.notes?.trim() || null,
          updatedAt: now,
        })
        .where(eq(inventoryBatches.id, Number(raw.id)));
    } else {
      const splitCountRows = await tx
        .select({ cnt: sqlCountAllInt() })
        .from(inventoryBatches)
        .where(eq(inventoryBatches.parentBatchId, Number(raw.id)));
      const splitIdx = Number(splitCountRows[0]?.cnt || 0) + 1;
      quarantinedBatchNumber = `${raw.batchNumber}-Q${splitIdx}`;

      await tx
        .update(inventoryBatches)
        .set({
          remainingQuantity: subQty(remainingQty, qty),
          updatedAt: now,
        })
        .where(eq(inventoryBatches.id, Number(raw.id)));

      const [child] = await tx
        .insert(inventoryBatches)
        .values({
          shopId: recordShopId,
          batchNumber: quarantinedBatchNumber,
          productId: Number(raw.productId),
          purchaseId: raw.purchaseId ? Number(raw.purchaseId) : null,
          purchaseItemId: raw.purchaseItemId ? Number(raw.purchaseItemId) : null,
          supplierId: raw.supplierId ? Number(raw.supplierId) : null,
          manufacturingDate: raw.manufacturingDate,
          expiryDate: raw.expiryDate,
          receivedDate: toDateValue(raw.receivedDate),
          initialQuantity: qty,
          remainingQuantity: qty,
          unitCostSnapshotPaisa: Number(raw.unitCostSnapshotPaisa || 0),
          status: 'quarantined',
          isLegacy: toBool(raw.isLegacy),
          parentBatchId: Number(raw.id),
          quarantineReason: input.reason.trim(),
          quarantinedAt: now,
          quarantinedBy: actor.id,
          notes: input.notes?.trim() || `Split quarantined from batch ${raw.batchNumber}`,
          createdBy: actor.id,
        })
        .returning();
      quarantinedBatchId = child.id;
    }

    const onHand = locked.balance.quantityOnHand;
    const [movement] = await tx
      .insert(inventoryMovements)
      .values({
        shopId: recordShopId,
        productId: Number(raw.productId),
        batchId: quarantinedBatchId,
        batchNumberSnapshot: quarantinedBatchNumber,
        movementType: 'quarantine',
        quantityChange: 0,
        previousQty: onHand,
        newQty: onHand,
        unitCostSnapshotPaisa: Number(raw.unitCostSnapshotPaisa || 0),
        totalCostPaisa: 0,
        referenceType: 'batch_quarantine',
        referenceId: quarantinedBatchId,
        reason: `${formatQty(qty)} unit(s) quarantined: ${input.reason.trim()}`,
        notes: input.notes?.trim() || null,
        idempotencyKey: input.idempotencyKey || null,
        userId: actor.id,
      })
      .returning();

    await writeAuditLog(
      {
        shopId: recordShopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'BATCH_QUARANTINED',
        entityType: 'inventory_batch',
        entityId: quarantinedBatchId,
        previousValues: { batchId: Number(raw.id), status: raw.status, remainingQuantity: remainingQty },
        newValues: {
          shopId: recordShopId,
          quarantinedBatchId,
          batchNumber: quarantinedBatchNumber,
          quarantinedQuantity: qty,
          reason: input.reason.trim(),
        },
        ipAddress,
      },
      tx
    );

    return {
      ok: true as const,
      status: 200 as const,
      batchId: quarantinedBatchId,
      batchNumber: quarantinedBatchNumber,
      quarantinedQuantity: qty,
      movement: sanitizeMovementForRole(movement, actor.role),
      deduplicated: false,
      _productId: Number(raw.productId),
    };
  });

  if (txRes.ok && !txRes.deduplicated && '_productId' in txRes) {
    await triggerProductStockEvaluationsSafe([txRes._productId]);
    const { _productId: _omitted, ...clean } = txRes;
    void _omitted;
    return clean;
  }
  return txRes;
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.status, code: err.code, error: err.message };
    }
    throw err;
  }
}

export async function releaseBatchFromQuarantine(
  actor: { id: number; role: string; shopId?: number | null },
  batchId: number,
  input: {
    quantity?: number;
    reason: string;
    notes?: string | null;
    idempotencyKey?: string;
  },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { inventoryBatches, inventoryMovements } = getRuntimeTables();

  if (input.idempotencyKey) {
    const dup = await db
      .select()
      .from(inventoryMovements)
      .where(eq(inventoryMovements.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (dup.length > 0) {
      if (actor.shopId && Number(dup[0].shopId) !== actor.shopId) {
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Batch belongs to another shop.',
        };
      }
      return {
        ok: true as const,
        status: 200 as const,
        deduplicated: true,
        movement: sanitizeMovementForRole(dup[0], actor.role),
      };
    }
  }

  const todayYmd = todayKarachiYmd();

  try {
    const txRes = await runInRuntimeTransaction(async (tx) => {
      const batchRows = await tx
        .select()
        .from(inventoryBatches)
        .where(eq(inventoryBatches.id, batchId))
        .limit(1);
      if (batchRows.length === 0) {
        return { ok: false as const, status: 404, code: 'BATCH_NOT_FOUND', error: 'Batch not found' };
      }
      const raw = batchRows[0];
      const recordShopId = Number(raw.shopId);

      if (actor.shopId && recordShopId !== actor.shopId) {
        if (actor.role === 'seller') {
          await writeAuditLog({
            shopId: actor.shopId,
            userId: actor.id,
            userRole: actor.role,
            action: 'CROSS_SHOP_ACCESS_DENIED',
            actionResult: 'denied',
            entityType: 'inventory_batch',
            entityId: batchId,
            newValues: { recordShopId, actorShopId: actor.shopId },
            ipAddress,
          }).catch(() => {});
        }
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Batch belongs to another shop.',
        };
      }

      await assertShopActiveForWrite(tx, recordShopId, actor);

    if (raw.status !== 'quarantined') {
      return {
        ok: false as const,
        status: 409,
        code: 'BATCH_NOT_QUARANTINED',
        error: `Batch ${raw.batchNumber} is not currently quarantined`,
      };
    }
    if (isBatchExpiredYmd(raw.expiryDate, todayYmd)) {
      return {
        ok: false as const,
        status: 400,
        code: 'CANNOT_RELEASE_EXPIRED_BATCH',
        error: `Batch ${raw.batchNumber} expired on ${raw.expiryDate} and cannot be released to saleable stock. Use Write Off instead.`,
      };
    }

    const remainingQty = normalizeQty(Number(raw.remainingQuantity));
    const qty = input.quantity !== undefined ? normalizeQty(input.quantity) : remainingQty;
    if (compareQty(qty, remainingQty) > 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'EXCEEDS_REMAINING_QTY',
        error: `Cannot release ${formatQty(qty)} units; only ${formatQty(remainingQty)} units are in quarantine`,
      };
    }

    const locked = await lockProductAndBalance(tx, Number(raw.productId));
    if (!locked) {
      return { ok: false as const, status: 404, code: 'PRODUCT_NOT_FOUND', error: 'Product not found' };
    }

    const now = new Date();
    let releasedBatchId = Number(raw.id);
    let releasedBatchNumber = raw.batchNumber;

    if (compareQty(qty, remainingQty) === 0) {
      await tx
        .update(inventoryBatches)
        .set({
          status: 'active',
          notes: input.notes?.trim() || `Released: ${input.reason.trim()}`,
          updatedAt: now,
        })
        .where(eq(inventoryBatches.id, Number(raw.id)));
    } else {
      const splitRows = await tx
        .select({ cnt: sqlCountAllInt() })
        .from(inventoryBatches)
        .where(eq(inventoryBatches.parentBatchId, Number(raw.id)));
      const idx = Number(splitRows[0]?.cnt || 0) + 1;
      releasedBatchNumber = `${raw.batchNumber}-R${idx}`;

      await tx
        .update(inventoryBatches)
        .set({ remainingQuantity: subQty(remainingQty, qty), updatedAt: now })
        .where(eq(inventoryBatches.id, Number(raw.id)));

      const [released] = await tx
        .insert(inventoryBatches)
        .values({
          shopId: recordShopId,
          batchNumber: releasedBatchNumber,
          productId: Number(raw.productId),
          purchaseId: raw.purchaseId ? Number(raw.purchaseId) : null,
          purchaseItemId: raw.purchaseItemId ? Number(raw.purchaseItemId) : null,
          supplierId: raw.supplierId ? Number(raw.supplierId) : null,
          manufacturingDate: raw.manufacturingDate,
          expiryDate: raw.expiryDate,
          receivedDate: toDateValue(raw.receivedDate),
          initialQuantity: qty,
          remainingQuantity: qty,
          unitCostSnapshotPaisa: Number(raw.unitCostSnapshotPaisa || 0),
          status: 'active',
          isLegacy: toBool(raw.isLegacy),
          parentBatchId: Number(raw.id),
          notes: input.notes?.trim() || `Released from quarantine (${raw.batchNumber}): ${input.reason.trim()}`,
          createdBy: actor.id,
        })
        .returning();
      releasedBatchId = released.id;
    }

    const onHand = locked.balance.quantityOnHand;
    const [movement] = await tx
      .insert(inventoryMovements)
      .values({
        shopId: recordShopId,
        productId: Number(raw.productId),
        batchId: releasedBatchId,
        batchNumberSnapshot: releasedBatchNumber,
        movementType: 'quarantine_release',
        quantityChange: 0,
        previousQty: onHand,
        newQty: onHand,
        unitCostSnapshotPaisa: Number(raw.unitCostSnapshotPaisa || 0),
        totalCostPaisa: 0,
        referenceType: 'batch_release',
        referenceId: releasedBatchId,
        reason: `${formatQty(qty)} unit(s) released from quarantine: ${input.reason.trim()}`,
        notes: input.notes?.trim() || null,
        idempotencyKey: input.idempotencyKey || null,
        userId: actor.id,
      })
      .returning();

    await writeAuditLog(
      {
        shopId: recordShopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'BATCH_RELEASED_FROM_QUARANTINE',
        entityType: 'inventory_batch',
        entityId: releasedBatchId,
        previousValues: { batchId: Number(raw.id), status: 'quarantined', remainingQuantity: remainingQty },
        newValues: {
          shopId: recordShopId,
          releasedBatchId,
          batchNumber: releasedBatchNumber,
          releasedQuantity: qty,
          reason: input.reason.trim(),
        },
        ipAddress,
      },
      tx
    );

    return {
      ok: true as const,
      status: 200 as const,
      batchId: releasedBatchId,
      batchNumber: releasedBatchNumber,
      releasedQuantity: qty,
      movement: sanitizeMovementForRole(movement, actor.role),
      deduplicated: false,
      _productId: Number(raw.productId),
    };
  });

  if (txRes.ok && !txRes.deduplicated && '_productId' in txRes) {
    await triggerProductStockEvaluationsSafe([txRes._productId]);
    const { _productId: _omitted, ...clean } = txRes;
    void _omitted;
    return clean;
  }
  return txRes;
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.status, code: err.code, error: err.message };
    }
    throw err;
  }
}

export async function writeOffBatch(
  actor: { id: number; role: string; shopId?: number | null },
  batchId: number,
  input: {
    writeOffType: 'expired' | 'damaged' | 'lost';
    quantity?: number;
    reason: string;
    notes?: string | null;
    idempotencyKey?: string;
  },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { inventoryBalances, inventoryBatches, inventoryMovements, products } = getRuntimeTables();

  if (input.idempotencyKey) {
    const dup = await db
      .select()
      .from(inventoryMovements)
      .where(eq(inventoryMovements.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (dup.length > 0) {
      if (actor.shopId && Number(dup[0].shopId) !== actor.shopId) {
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Batch belongs to another shop.',
        };
      }
      return {
        ok: true as const,
        status: 200 as const,
        deduplicated: true,
        movement: sanitizeMovementForRole(dup[0], actor.role),
      };
    }
  }

  try {
    const txRes = await runInRuntimeTransaction(async (tx) => {
      if (input.idempotencyKey) {
        const dupTx = await tx
          .select()
          .from(inventoryMovements)
          .where(eq(inventoryMovements.idempotencyKey, input.idempotencyKey))
          .limit(1);
        if (dupTx.length > 0) {
          if (actor.shopId && Number(dupTx[0].shopId) !== actor.shopId) {
            return {
              ok: false as const,
              status: 403,
              code: 'CROSS_SHOP_ACCESS_DENIED',
              error: 'Access denied: Batch belongs to another shop.',
            };
          }
          return {
            ok: true as const,
            status: 200 as const,
            deduplicated: true,
            movement: sanitizeMovementForRole(dupTx[0], actor.role),
          };
        }
      }

      const batchRows = await tx
        .select({
          id: inventoryBatches.id,
          shopId: inventoryBatches.shopId,
          batchNumber: inventoryBatches.batchNumber,
          productId: inventoryBatches.productId,
          remainingQuantity: inventoryBatches.remainingQuantity,
          writtenOffQty: inventoryBatches.writtenOffQty,
          unitCostSnapshotPaisa: inventoryBatches.unitCostSnapshotPaisa,
          status: inventoryBatches.status,
        })
        .from(inventoryBatches)
        .where(eq(inventoryBatches.id, batchId))
        .limit(1);
      if (batchRows.length === 0) {
        return { ok: false as const, status: 404, code: 'BATCH_NOT_FOUND', error: 'Batch not found' };
      }
      const raw = batchRows[0];
      const recordShopId = Number(raw.shopId);

      if (actor.shopId && recordShopId !== actor.shopId) {
        if (actor.role === 'seller') {
          await writeAuditLog({
            shopId: actor.shopId,
            userId: actor.id,
            userRole: actor.role,
            action: 'CROSS_SHOP_ACCESS_DENIED',
            actionResult: 'denied',
            entityType: 'inventory_batch',
            entityId: batchId,
            newValues: { recordShopId, actorShopId: actor.shopId },
            ipAddress,
          }).catch(() => {});
        }
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Batch belongs to another shop.',
        };
      }

      await assertShopActiveForWrite(tx, recordShopId, actor);

    const remainingQty = normalizeQty(Number(raw.remainingQuantity));
    if (raw.status === 'written_off' || raw.status === 'depleted' || remainingQty <= 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'BATCH_ALREADY_WRITTEN_OFF',
        error: `Batch ${raw.batchNumber} has no remaining stock to write off (status: ${raw.status})`,
      };
    }

    const qty = input.quantity !== undefined ? normalizeQty(input.quantity) : remainingQty;
    if (compareQty(qty, remainingQty) > 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'NEGATIVE_STOCK_NOT_ALLOWED',
        error: `Cannot write off ${formatQty(qty)} units; batch ${raw.batchNumber} only has ${formatQty(remainingQty)} units remaining`,
      };
    }

    const locked = await lockProductAndBalance(tx, Number(raw.productId));
    if (!locked) {
      return { ok: false as const, status: 404, code: 'PRODUCT_NOT_FOUND', error: 'Product not found' };
    }

    const previousQty = normalizeQty(locked.balance.quantityOnHand);
    const newQty = subQty(previousQty, qty);
    if (compareQty(newQty, 0) < 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'NEGATIVE_STOCK_NOT_ALLOWED',
        error: `Write-off rejected: balance cannot drop below zero (current: ${formatQty(previousQty)}, requested write-off: ${formatQty(qty)})`,
      };
    }

    const nextBatchRemaining = subQty(remainingQty, qty);
    const currentWac =
      locked.balance.weightedAverageCostPaisa > 0
        ? locked.balance.weightedAverageCostPaisa
        : Number(raw.unitCostSnapshotPaisa || locked.product.purchasePricePaisa);
    const totalCostPaisa = calcAmountPaisaForQty(Math.max(0, currentWac), qty);
    const now = new Date();

    await tx
      .update(inventoryBatches)
      .set({
        remainingQuantity: nextBatchRemaining,
        writtenOffQty: addQty(Number(raw.writtenOffQty || 0), qty),
        writtenOffType: input.writeOffType,
        writtenOffReason: input.reason.trim(),
        writtenOffAt: now,
        writtenOffBy: actor.id,
        status: compareQty(nextBatchRemaining, 0) === 0 ? 'written_off' : raw.status,
        updatedAt: now,
      })
      .where(eq(inventoryBatches.id, Number(raw.id)));

    await tx
      .update(inventoryBalances)
      .set({ quantityOnHand: newQty, updatedAt: now })
      .where(eq(inventoryBalances.productId, Number(raw.productId)));

    await tx
      .update(products)
      .set({ currentQty: newQty, updatedAt: now })
      .where(eq(products.id, Number(raw.productId)));

    const [movement] = await tx
      .insert(inventoryMovements)
      .values({
        shopId: recordShopId,
        productId: Number(raw.productId),
        batchId: Number(raw.id),
        batchNumberSnapshot: raw.batchNumber,
        movementType: input.writeOffType,
        quantityChange: -qty,
        previousQty,
        newQty,
        unitCostSnapshotPaisa: currentWac,
        totalCostPaisa,
        referenceType: 'batch_write_off',
        referenceId: Number(raw.id),
        reason: input.reason.trim(),
        notes: input.notes?.trim() || `Write-off from batch ${raw.batchNumber}`,
        idempotencyKey: input.idempotencyKey || null,
        userId: actor.id,
      })
      .returning();

    await postInventoryAdjustmentJournalInTx(tx, {
      shopId: recordShopId,
      movementId: movement.id,
      productName: locked.product.name,
      sku: locked.product.sku,
      movementType: input.writeOffType,
      quantityChange: -qty,
      totalCostPaisa,
      reason: `${raw.batchNumber}: ${input.reason.trim()}`,
      createdAt: now,
      createdBy: actor.id,
    });

    await writeAuditLog(
      {
        shopId: recordShopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'BATCH_WRITTEN_OFF',
        entityType: 'inventory_batch',
        entityId: Number(raw.id),
        previousValues: {
          batchNumber: raw.batchNumber,
          batchRemainingQty: remainingQty,
          quantityOnHand: previousQty,
          status: raw.status,
        },
        newValues: {
          shopId: recordShopId,
          writeOffType: input.writeOffType,
          writtenOffQty: qty,
          batchRemainingQty: nextBatchRemaining,
          quantityOnHand: newQty,
          totalCostPaisa,
          reason: input.reason.trim(),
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
      batchRemainingQuantity: nextBatchRemaining,
      totalCostPaisa,
      deduplicated: false,
      _productId: Number(raw.productId),
      _productName: locked.product.name,
      _sku: locked.product.sku,
      _batchNumber: raw.batchNumber,
    };
  });

  if (
    txRes.ok &&
    !txRes.deduplicated &&
    '_productId' in txRes &&
    txRes._productId !== undefined &&
    txRes._productName !== undefined &&
    txRes._sku !== undefined &&
    txRes.totalCostPaisa !== undefined
  ) {
    await triggerInventoryAdjustmentNotificationSafe({
      productId: txRes._productId,
      productName: txRes._productName,
      sku: txRes._sku,
      movementId: txRes.movement.id,
      movementType: input.writeOffType,
      quantityChange: txRes.movement.quantityChange,
      totalCostPaisa: txRes.totalCostPaisa,
      reason: input.reason.trim(),
      batchNumber: txRes._batchNumber ?? null,
    });
    const {
      _productId: _p,
      _productName: _pn,
      _sku: _s,
      _batchNumber: _bn,
      totalCostPaisa: rawTotalCostPaisa,
      movement: rawMovement,
      ...rest
    } = txRes;
    void _p;
    void _pn;
    void _s;
    void _bn;
    const sanitizedMovement = sanitizeMovementForRole(rawMovement, actor.role);
    return actor.role === 'owner'
      ? { ...rest, movement: sanitizedMovement, totalCostPaisa: rawTotalCostPaisa }
      : { ...rest, movement: sanitizedMovement };
  }
  return txRes;
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.status, code: err.code, error: err.message };
    }
    throw err;
  }
}

export async function getExpirySummaryAndList(params: {
  window: 'all' | 'expired' | '7' | '30' | '60' | '90' | 'missing';
  q?: string;
  categoryId?: number;
  supplierId?: number;
  status: string;
  page: number;
  pageSize: number;
  role?: 'owner' | 'seller';
  shopId?: number | null;
  shopIds?: number[] | null;
}) {
  const isOwner = params.role === 'owner';
  const db = getRuntimeDb();
  await ensureLegacyStockBatches();
  const todayYmd = todayKarachiYmd();
  const plus7 = shiftKarachiDays(todayYmd, 7);
  const plus30 = shiftKarachiDays(todayYmd, 30);
  const plus60 = shiftKarachiDays(todayYmd, 60);
  const plus90 = shiftKarachiDays(todayYmd, 90);

  const shopId = params.shopId && params.shopId > 0 ? params.shopId : null;
  const shopIds = params.shopIds && params.shopIds.length > 0 ? params.shopIds : null;
  const shopFilterSql = shopId
    ? sql`AND b.shop_id = ${shopId}`
    : shopIds
    ? sql`AND ${sqlInIntList(sql`b.shop_id`, shopIds)}`
    : sql``;

  const summaryRows = await executeRawRows<Record<string, number | string>>(
    db,
    sql`
      SELECT
        CAST(COUNT(*) FILTER (WHERE b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd}) AS INTEGER) AS expired_batches,
        ROUND(COALESCE(SUM(CASE WHEN b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd} THEN b.remaining_quantity ELSE 0 END), 0), 3) AS expired_units,
        CAST(ROUND(COALESCE(SUM(CASE WHEN b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NOT NULL AND b.expiry_date < ${todayYmd} THEN COALESCE(b.remaining_quantity, 0) * COALESCE(b.unit_cost_snapshot_paisa, 0) ELSE 0 END), 0)) AS INTEGER) AS expired_cost_paisa,

        CAST(COUNT(*) FILTER (WHERE b.remaining_quantity > 0 AND b.status IN ('active', 'quarantined') AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus7}) AS INTEGER) AS exp7_batches,
        ROUND(COALESCE(SUM(CASE WHEN b.remaining_quantity > 0 AND b.status IN ('active', 'quarantined') AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus7} THEN b.remaining_quantity ELSE 0 END), 0), 3) AS exp7_units,
        CAST(ROUND(COALESCE(SUM(CASE WHEN b.remaining_quantity > 0 AND b.status IN ('active', 'quarantined') AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus7} THEN COALESCE(b.remaining_quantity, 0) * COALESCE(b.unit_cost_snapshot_paisa, 0) ELSE 0 END), 0)) AS INTEGER) AS exp7_cost_paisa,

        CAST(COUNT(*) FILTER (WHERE b.remaining_quantity > 0 AND b.status IN ('active', 'quarantined') AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30}) AS INTEGER) AS exp30_batches,
        ROUND(COALESCE(SUM(CASE WHEN b.remaining_quantity > 0 AND b.status IN ('active', 'quarantined') AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30} THEN b.remaining_quantity ELSE 0 END), 0), 3) AS exp30_units,
        CAST(ROUND(COALESCE(SUM(CASE WHEN b.remaining_quantity > 0 AND b.status IN ('active', 'quarantined') AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus30} THEN COALESCE(b.remaining_quantity, 0) * COALESCE(b.unit_cost_snapshot_paisa, 0) ELSE 0 END), 0)) AS INTEGER) AS exp30_cost_paisa,

        CAST(COUNT(*) FILTER (WHERE b.remaining_quantity > 0 AND b.status IN ('active', 'quarantined') AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus60}) AS INTEGER) AS exp60_batches,
        ROUND(COALESCE(SUM(CASE WHEN b.remaining_quantity > 0 AND b.status IN ('active', 'quarantined') AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus60} THEN b.remaining_quantity ELSE 0 END), 0), 3) AS exp60_units,

        CAST(COUNT(*) FILTER (WHERE b.remaining_quantity > 0 AND b.status IN ('active', 'quarantined') AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus90}) AS INTEGER) AS exp90_batches,
        ROUND(COALESCE(SUM(CASE WHEN b.remaining_quantity > 0 AND b.status IN ('active', 'quarantined') AND b.expiry_date IS NOT NULL AND b.expiry_date >= ${todayYmd} AND b.expiry_date <= ${plus90} THEN b.remaining_quantity ELSE 0 END), 0), 3) AS exp90_units,

        CAST(COUNT(*) FILTER (WHERE b.remaining_quantity > 0 AND b.status != 'written_off' AND b.expiry_date IS NULL AND p.expiry_tracking_enabled = TRUE) AS INTEGER) AS missing_expiry_batches
      FROM inventory_batches b
      INNER JOIN products p ON p.id = b.product_id
      WHERE p.status = 'active'
      ${shopFilterSql}
    `
  );

  const sr = summaryRows[0] || {};

  const batchList = await listBatches({
    q: params.q,
    categoryId: params.categoryId,
    supplierId: params.supplierId,
    status: params.status === 'all' ? 'non_depleted' : params.status,
    expiryWindow: params.window,
    page: params.page,
    pageSize: params.pageSize,
    role: isOwner ? 'owner' : 'seller',
    shopId,
    shopIds,
  });

  const baseSummary = {
    expiredBatches: Number(sr.expired_batches || 0),
    expiredUnits: Number(sr.expired_units || 0),
    within7DaysBatches: Number(sr.exp7_batches || 0),
    within7DaysUnits: Number(sr.exp7_units || 0),
    within30DaysBatches: Number(sr.exp30_batches || 0),
    within30DaysUnits: Number(sr.exp30_units || 0),
    within60DaysBatches: Number(sr.exp60_batches || 0),
    within60DaysUnits: Number(sr.exp60_units || 0),
    within90DaysBatches: Number(sr.exp90_batches || 0),
    within90DaysUnits: Number(sr.exp90_units || 0),
    missingExpiryBatches: Number(sr.missing_expiry_batches || 0),
  };

  return {
    todayYmd,
    summary: isOwner
      ? {
          ...baseSummary,
          expiredCostPaisa: Number(sr.expired_cost_paisa || 0),
          within7DaysCostPaisa: Number(sr.exp7_cost_paisa || 0),
          within30DaysCostPaisa: Number(sr.exp30_cost_paisa || 0),
        }
      : baseSummary,
    items: batchList.batches,
    pagination: batchList.pagination,
  };
}

export async function getReorderSuggestions(params: {
  q?: string;
  categoryId?: number;
  supplierId?: number;
  urgency: 'all' | 'out_of_stock' | 'low_stock' | 'below_target';
  shopId?: number | null;
  shopIds?: number[] | null;
  role?: 'owner' | 'seller';
}) {
  const db = getRuntimeDb();
  const { categories, inventoryBalances, products, shops, suppliers } = getRuntimeTables();
  const includeCostFields = params.role === 'owner';

  await ensureLegacyStockBatches();

  const shopId = params.shopId && params.shopId > 0 ? params.shopId : null;
  const shopIds = params.shopIds && params.shopIds.length > 0 ? params.shopIds : null;

  const conditions: SQL[] = [eq(products.status, 'active')];
  if (shopId) conditions.push(eq(products.shopId, shopId));
  else if (shopIds) conditions.push(inArray(products.shopId, shopIds));
  if (params.categoryId) conditions.push(eq(products.categoryId, params.categoryId));
  if (params.supplierId) conditions.push(eq(products.preferredSupplierId, params.supplierId));
  if (params.q && params.q.trim()) {
    const pattern = `%${params.q.trim()}%`;
    conditions.push(
      or(
        ciLike(products.name, pattern),
        ciLike(products.sku, pattern),
        ciLike(products.brand, pattern)
      )!
    );
  }

  const purchaseShopFilterSql = shopId
    ? sql`AND sp.shop_id = ${shopId}`
    : shopIds
    ? sql`AND ${sqlInIntList(sql`sp.shop_id`, shopIds)}`
    : sql``;

  const [prodRows, breakdownMap, lastPurchaseRows] = await Promise.all([
    db
      .select({
        id: products.id,
        shopId: products.shopId,
        shopCode: shops.code,
        shopName: shops.name,
        sku: products.sku,
        name: products.name,
        brand: products.brand,
        unit: products.unit,
        categoryId: products.categoryId,
        categoryName: categories.name,
        minStockLevel: products.minStockLevel,
        targetStockLevel: products.targetStockLevel,
        preferredSupplierId: products.preferredSupplierId,
        preferredSupplierName: suppliers.name,
        preferredSupplierPhone: suppliers.phone,
        purchasePricePaisa: products.purchasePricePaisa,
        sellingPricePaisa: products.sellingPricePaisa,
        balanceQty: inventoryBalances.quantityOnHand,
        currentQty: products.currentQty,
        wacPaisa: inventoryBalances.weightedAverageCostPaisa,
      })
      .from(products)
      .leftJoin(shops, eq(products.shopId, shops.id))
      .leftJoin(categories, eq(products.categoryId, categories.id))
      .leftJoin(suppliers, eq(products.preferredSupplierId, suppliers.id))
      .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
      .where(and(...conditions))
      .orderBy(asc(products.name)),
    getProductStockBreakdownMap(db, undefined, { shopId, shopIds }),
    executeRawRows<{
      product_id: number;
      last_purchase_price_paisa: number | string;
      last_purchase_number: string;
      last_supplier_id: number | null;
      last_supplier_name: string | null;
      last_received_at: unknown;
    }>(
      db,
      sql`
        SELECT
          product_id,
          last_purchase_price_paisa,
          last_purchase_id,
          last_purchase_number,
          last_supplier_id,
          last_supplier_name,
          last_received_at
        FROM (
          SELECT
            spi.product_id,
            spi.purchase_price_paisa AS last_purchase_price_paisa,
            sp.id AS last_purchase_id,
            sp.purchase_number AS last_purchase_number,
            sp.supplier_id AS last_supplier_id,
            sp.supplier_name AS last_supplier_name,
            sp.received_at AS last_received_at,
            ROW_NUMBER() OVER (
              PARTITION BY spi.product_id
              ORDER BY CASE WHEN sp.received_at IS NULL THEN 1 ELSE 0 END ASC, sp.received_at DESC, sp.id DESC
            ) AS rn
          FROM stock_purchase_items spi
          INNER JOIN stock_purchases sp ON sp.id = spi.purchase_id
          WHERE sp.purchase_status = 'received'
          ${purchaseShopFilterSql}
        ) ranked
        WHERE rn = 1
      `
    ),
  ]);

  const lastByProduct = new Map<
    number,
    {
      lastPurchasePricePaisa: number;
      lastPurchaseNumber: string;
      lastSupplierId: number | null;
      lastSupplierName: string | null;
      lastReceivedAt: Date | null;
    }
  >();
  for (const r of lastPurchaseRows) {
    lastByProduct.set(Number(r.product_id), {
      lastPurchasePricePaisa: Number(r.last_purchase_price_paisa || 0),
      lastPurchaseNumber: r.last_purchase_number,
      lastSupplierId: r.last_supplier_id ? Number(r.last_supplier_id) : null,
      lastSupplierName: r.last_supplier_name || null,
      lastReceivedAt: toNullableDateValue(r.last_received_at),
    });
  }

  const suggestions = [];
  let outOfStockCount = 0;
  let lowStockCount = 0;
  let belowTargetCount = 0;
  let totalSuggestedUnits = 0;
  let estimatedOrderCostBigInt = 0n;

  for (const p of prodRows) {
    const bd = breakdownMap.get(p.id);
    const onHandQty = normalizeQty(p.balanceQty ?? p.currentQty);
    const saleableQty = normalizeQty(bd ? bd.saleableQty : Math.max(0, onHandQty));
    const expiredOnHandQty = bd?.expiredOnHandQty || 0;
    const quarantinedQty = bd?.quarantinedQty || 0;

    const isOut = saleableQty <= 0;
    const isLow = saleableQty > 0 && saleableQty <= p.minStockLevel;
    const isBelowTarget =
      !isOut && !isLow && p.targetStockLevel > 0 && saleableQty < p.targetStockLevel;

    if (!isOut && !isLow && !isBelowTarget) continue;

    const urgency: 'out_of_stock' | 'low_stock' | 'below_target' = isOut
      ? 'out_of_stock'
      : isLow
      ? 'low_stock'
      : 'below_target';

    if (params.urgency !== 'all' && params.urgency !== urgency) continue;

    const effectiveTarget =
      p.targetStockLevel > 0 ? p.targetStockLevel : Math.max(p.minStockLevel * 2, 10);
    const gap = subQty(effectiveTarget, saleableQty);
    const suggestedOrderQty = compareQty(gap, 0) > 0 ? gap : 1;

    const lastPur = lastByProduct.get(p.id);
    const referenceUnitCostPaisa =
      lastPur?.lastPurchasePricePaisa || Number(p.wacPaisa || p.purchasePricePaisa || 0);
    const estimatedLineCostPaisa = calcAmountPaisaForQty(
      Math.max(0, referenceUnitCostPaisa),
      suggestedOrderQty
    );

    if (urgency === 'out_of_stock') outOfStockCount += 1;
    else if (urgency === 'low_stock') lowStockCount += 1;
    else belowTargetCount += 1;

    totalSuggestedUnits = addQty(totalSuggestedUnits, suggestedOrderQty);
    estimatedOrderCostBigInt += BigInt(estimatedLineCostPaisa);

    suggestions.push({
      productId: p.id,
      shopId: p.shopId,
      shopCode: p.shopCode,
      shopName: p.shopName,
      sku: p.sku,
      name: p.name,
      brand: p.brand,
      unit: p.unit,
      categoryId: p.categoryId,
      categoryName: p.categoryName,
      saleableQty,
      onHandQty,
      expiredOnHandQty,
      quarantinedQty,
      minStockLevel: p.minStockLevel,
      targetStockLevel: p.targetStockLevel,
      effectiveTarget,
      suggestedOrderQty,
      urgency,
      preferredSupplierId: p.preferredSupplierId ?? lastPur?.lastSupplierId ?? null,
      preferredSupplierName: p.preferredSupplierName ?? lastPur?.lastSupplierName ?? null,
      preferredSupplierPhone: p.preferredSupplierPhone ?? null,
      ...(includeCostFields
        ? {
            lastPurchasePricePaisa: lastPur?.lastPurchasePricePaisa ?? null,
            lastPurchaseNumber: lastPur?.lastPurchaseNumber ?? null,
            referenceUnitCostPaisa,
            estimatedLineCostPaisa,
          }
        : {}),
      sellingPricePaisa: p.sellingPricePaisa,
    });
  }

  return {
    summary: {
      totalItemsNeedingReorder: suggestions.length,
      outOfStockCount,
      lowStockCount,
      belowTargetCount,
      totalSuggestedUnits,
      ...(includeCostFields
        ? { estimatedOrderCostPaisa: Number(estimatedOrderCostBigInt) }
        : {}),
    },
    suggestions,
  };
}

export async function getBatchAndInventoryReports(params?: {
  shopId?: number | null;
  shopIds?: number[] | null;
}) {
  const db = getRuntimeDb();
  const {
    inventoryBatches,
    products,
    returnItems,
    returns,
    shops,
    stockCounts,
    stockPurchaseBatchAllocations,
    stockPurchaseItems,
    stockPurchases,
    suppliers,
    users,
  } = getRuntimeTables();

  await ensureLegacyStockBatches();
  const todayYmd = todayKarachiYmd();
  const shopId = params?.shopId && params.shopId > 0 ? params.shopId : null;
  const shopIds = params?.shopIds && params.shopIds.length > 0 ? params.shopIds : null;

  const batchShopCond: SQL | undefined = shopId
    ? eq(inventoryBatches.shopId, shopId)
    : shopIds
    ? inArray(inventoryBatches.shopId, shopIds)
    : undefined;
  const returnsShopCond: SQL | undefined = shopId
    ? eq(returns.shopId, shopId)
    : shopIds
    ? inArray(returns.shopId, shopIds)
    : undefined;
  const countsShopCond: SQL | undefined = shopId
    ? eq(stockCounts.shopId, shopId)
    : shopIds
    ? inArray(stockCounts.shopId, shopIds)
    : undefined;
  const purchasesShopCond: SQL | undefined = shopId
    ? eq(stockPurchases.shopId, shopId)
    : shopIds
    ? inArray(stockPurchases.shopId, shopIds)
    : undefined;

  const nonSaleableBaseCond = or(
    inArray(inventoryBatches.status, ['quarantined', 'expired', 'written_off']),
    sql`(${inventoryBatches.status} = 'active' AND ${inventoryBatches.remainingQuantity} > 0 AND ${inventoryBatches.expiryDate} IS NOT NULL AND ${inventoryBatches.expiryDate} < ${todayYmd})`
  )!;

  const [stockByBatch, expiryReport, nonSaleableBatches, damagedExpiredReturns, recentCounts, batchPurchases] =
    await Promise.all([
      listBatches({
        status: 'non_depleted',
        expiryWindow: 'all',
        page: 1,
        pageSize: 200,
        role: 'owner',
        shopId,
        shopIds,
      }),
      getExpirySummaryAndList({
        window: '90',
        status: 'non_depleted',
        page: 1,
        pageSize: 200,
        shopId,
        shopIds,
      }),
      db
        .select({
          id: inventoryBatches.id,
          shopId: inventoryBatches.shopId,
          shopCode: shops.code,
          shopName: shops.name,
          batchNumber: inventoryBatches.batchNumber,
          productId: inventoryBatches.productId,
          productName: products.name,
          sku: products.sku,
          unit: products.unit,
          supplierName: suppliers.name,
          expiryDate: inventoryBatches.expiryDate,
          remainingQuantity: inventoryBatches.remainingQuantity,
          writtenOffQty: inventoryBatches.writtenOffQty,
          writtenOffType: inventoryBatches.writtenOffType,
          writtenOffReason: inventoryBatches.writtenOffReason,
          writtenOffAt: inventoryBatches.writtenOffAt,
          quarantineReason: inventoryBatches.quarantineReason,
          quarantinedAt: inventoryBatches.quarantinedAt,
          unitCostSnapshotPaisa: inventoryBatches.unitCostSnapshotPaisa,
          status: inventoryBatches.status,
        })
        .from(inventoryBatches)
        .leftJoin(shops, eq(inventoryBatches.shopId, shops.id))
        .innerJoin(products, eq(inventoryBatches.productId, products.id))
        .leftJoin(suppliers, eq(inventoryBatches.supplierId, suppliers.id))
        .where(batchShopCond ? and(batchShopCond, nonSaleableBaseCond) : nonSaleableBaseCond)
        .orderBy(desc(inventoryBatches.updatedAt), desc(inventoryBatches.id))
        .limit(200),
      db
        .select({
          id: returnItems.id,
          shopId: returns.shopId,
          shopCode: shops.code,
          shopName: shops.name,
          returnId: returns.id,
          returnNumber: returns.returnNumber,
          productId: returnItems.productId,
          productName: returnItems.productNameSnapshot,
          sku: returnItems.skuSnapshot,
          quantity: returnItems.quantity,
          disposition: returnItems.disposition,
          unitPurchaseCostPaisa: returnItems.unitPurchaseCostPaisa,
          createdAt: returns.createdAt,
        })
        .from(returnItems)
        .innerJoin(returns, eq(returnItems.returnId, returns.id))
        .leftJoin(shops, eq(returns.shopId, shops.id))
        .where(
          returnsShopCond
            ? and(returnsShopCond, inArray(returnItems.disposition, ['damaged', 'expired']))
            : inArray(returnItems.disposition, ['damaged', 'expired'])
        )
        .orderBy(desc(returns.createdAt))
        .limit(100),
      db
        .select({
          id: stockCounts.id,
          shopId: stockCounts.shopId,
          shopCode: shops.code,
          shopName: shops.name,
          countNumber: stockCounts.countNumber,
          status: stockCounts.status,
          scopeType: stockCounts.scopeType,
          startedAt: stockCounts.startedAt,
          completedAt: stockCounts.completedAt,
          startedByName: users.fullName,
          itemCount: sql<number>`(SELECT CAST(COUNT(*) AS INTEGER) FROM stock_count_items sci WHERE sci.stock_count_id = ${stockCounts.id})`,
          varianceUnits: sql<number>`COALESCE((SELECT ROUND(SUM(ABS(sci.difference_quantity)), 3) FROM stock_count_items sci WHERE sci.stock_count_id = ${stockCounts.id}), 0)`,
        })
        .from(stockCounts)
        .leftJoin(shops, eq(stockCounts.shopId, shops.id))
        .leftJoin(users, eq(stockCounts.startedBy, users.id))
        .where(countsShopCond)
        .orderBy(desc(stockCounts.createdAt))
        .limit(50),
      db
        .select({
          allocationId: stockPurchaseBatchAllocations.id,
          shopId: stockPurchases.shopId,
          shopCode: shops.code,
          shopName: shops.name,
          purchaseId: stockPurchases.id,
          purchaseNumber: stockPurchases.purchaseNumber,
          purchaseDate: stockPurchases.purchaseDate,
          purchaseStatus: stockPurchases.purchaseStatus,
          supplierName: stockPurchases.supplierName,
          productId: stockPurchaseBatchAllocations.productId,
          productName: products.name,
          sku: products.sku,
          batchId: stockPurchaseBatchAllocations.batchId,
          batchNumber: stockPurchaseBatchAllocations.batchNumber,
          manufacturingDate: stockPurchaseBatchAllocations.manufacturingDate,
          expiryDate: stockPurchaseBatchAllocations.expiryDate,
          quantity: stockPurchaseBatchAllocations.quantity,
          unitCostPaisa: stockPurchaseItems.purchasePricePaisa,
        })
        .from(stockPurchaseBatchAllocations)
        .innerJoin(stockPurchases, eq(stockPurchaseBatchAllocations.purchaseId, stockPurchases.id))
        .leftJoin(shops, eq(stockPurchases.shopId, shops.id))
        .innerJoin(
          stockPurchaseItems,
          eq(stockPurchaseBatchAllocations.purchaseItemId, stockPurchaseItems.id)
        )
        .innerJoin(products, eq(stockPurchaseBatchAllocations.productId, products.id))
        .where(purchasesShopCond)
        .orderBy(desc(stockPurchases.purchaseDate), desc(stockPurchaseBatchAllocations.id))
        .limit(150),
    ]);

  return {
    stockByBatch: stockByBatch.batches,
    expirySummary: expiryReport.summary,
    expiryBatches: expiryReport.items,
    nonSaleableBatches: nonSaleableBatches.map((b) => {
      const affectedUnits = b.status === 'written_off' ? b.writtenOffQty : b.remainingQuantity;
      return {
        ...b,
        effectiveStatus: getEffectiveBatchStatus(b.status, b.remainingQuantity, b.expiryDate, todayYmd),
        affectedUnits,
        affectedCostPaisa: calcAmountPaisaForQty(
          Math.max(0, b.unitCostSnapshotPaisa),
          Math.max(0, affectedUnits)
        ),
      };
    }),
    damagedExpiredReturns,
    recentStockCounts: recentCounts,
    batchWisePurchases: batchPurchases,
  };
}
