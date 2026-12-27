import { and, asc, desc, eq, gt, inArray, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import {
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
} from '../../db/runtime.ts';
import {
  ciLike,
  isUniqueConstraintError,
  sqlCountAllInt,
  sqlNullsLastAsc,
  toBool,
} from '../../db/dialect.ts';
import { writeAuditLog } from '../security.ts';
import { diffKarachiDays, todayKarachiYmd } from '../format.ts';
import { normalizeBarcode, normalizeSku } from '../lib/validations/catalog.ts';
import { deleteAssetIfUnreferenced, isValidStorageKey } from './image.service.ts';
import { assertShopActiveForWrite, ShopAccessError } from './shop-scope.service.ts';
import {
  ensureLegacyStockBatches,
  getEffectiveBatchStatus,
  getProductStockBreakdownMap,
  sanitizeBatchForRole,
} from './batch.service.ts';
import { postOpeningStockJournalInTx } from './accounting.service.ts';
import {
  triggerProductStockEvaluationsSafe,
  triggerShopkeeperProductChangeNotificationSafe,
  type ShopkeeperProductDiff,
} from './notification-triggers.service.ts';
import { calcAmountPaisaForQty, formatQty } from '../../shared/catalog.ts';

function formatPkrForDiff(paisa: number | null | undefined): string {
  const num = Number(paisa ?? 0) / 100;
  return `Rs. ${num.toLocaleString('en-PK', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function isSensitiveCostField(field: string): boolean {
  const f = field.toLowerCase();
  return (
    f.includes('purchaseprice') ||
    f.includes('weightedaveragecost') ||
    f.includes('unitcost') ||
    f.includes('inventoryvaluation')
  );
}

const PRODUCT_AUDIT_ACTIONS_SHOWN = new Set([
  'PRODUCT_CREATED',
  'PRODUCT_UPDATED',
  'PRODUCT_UPDATED_BY_SHOPKEEPER',
  'PRODUCT_SELLING_PRICE_CHANGED',
  'PRODUCT_PURCHASE_PRICE_CHANGED',
  'PRODUCT_IMAGE_REPLACED',
  'PRODUCT_IMAGE_REMOVED',
  'PRODUCT_ARCHIVED',
  'PRODUCT_RESTORED',
]);

function formatProductDiffValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Enabled' : 'Disabled';
  return String(value);
}

function buildFallbackDiffs(
  prevObj: Record<string, unknown> | null,
  nextObj: Record<string, unknown> | null,
  isOwner: boolean
): ShopkeeperProductDiff[] {
  if (!prevObj || !nextObj) return [];
  const specs: Array<{ key: string; label: string; isPrice?: boolean }> = [
    { key: 'name', label: 'Name' },
    { key: 'sku', label: 'SKU' },
    { key: 'barcode', label: 'Barcode' },
    { key: 'brand', label: 'Brand' },
    { key: 'categoryId', label: 'Category ID' },
    { key: 'unit', label: 'Unit' },
    { key: 'minStockLevel', label: 'Min Stock Level' },
    { key: 'targetStockLevel', label: 'Target Stock Level' },
    { key: 'defaultExpiryAlertDays', label: 'Expiry Alert Days' },
    { key: 'description', label: 'Description' },
    { key: 'sellingPricePaisa', label: 'Selling Price', isPrice: true },
    { key: 'purchasePricePaisa', label: 'Purchase Price', isPrice: true },
    { key: 'batchTrackingEnabled', label: 'Batch Tracking' },
    { key: 'expiryTrackingEnabled', label: 'Expiry Tracking' },
    { key: 'preferredSupplierId', label: 'Preferred Supplier ID' },
    { key: 'imageStorageKey', label: 'Product Image' },
    { key: 'status', label: 'Status' },
  ];
  const diffs: ShopkeeperProductDiff[] = [];
  for (const spec of specs) {
    if (!isOwner && isSensitiveCostField(spec.key)) continue;
    const prevVal = prevObj[spec.key];
    const nextVal = nextObj[spec.key];
    if (prevVal === undefined && nextVal === undefined) continue;
    if (prevVal === nextVal) continue;
    if (spec.key === 'imageStorageKey') {
      diffs.push({
        field: 'image',
        label: spec.label,
        before: prevVal ? 'Set' : 'None',
        after: nextVal ? 'Set' : 'Removed',
      });
      continue;
    }
    diffs.push({
      field: spec.key,
      label: spec.label,
      before: spec.isPrice ? formatPkrForDiff(Number(prevVal ?? 0)) : formatProductDiffValue(prevVal),
      after: spec.isPrice ? formatPkrForDiff(Number(nextVal ?? 0)) : formatProductDiffValue(nextVal),
    });
  }
  return diffs;
}

export function sanitizeProductForRole<
  T extends Record<string, unknown> & {
    purchasePricePaisa?: number;
    weightedAverageCostPaisa?: number | null;
    inventoryValuationPaisa?: number | null;
  },
>(product: T, role: 'owner' | 'seller') {
  if (role === 'owner') return product;
  const {
    purchasePricePaisa: _hiddenCost,
    weightedAverageCostPaisa: _hiddenWac,
    inventoryValuationPaisa: _hiddenVal,
    ...safe
  } = product;
  return safe;
}

export async function listProducts(params: {
  q?: string;
  categoryId?: number;
  stock: 'all' | 'in' | 'low' | 'out';
  status: 'active' | 'archived' | 'all';
  page: number;
  pageSize: number;
  role: 'owner' | 'seller';
  shopId?: number | null;
  shopIds?: number[] | null;
  posOnly?: boolean;
}) {
  const db = getRuntimeDb();
  const { categories, inventoryBalances, products, shops, suppliers } = getRuntimeTables();

  const conditions: SQL[] = [];

  if (params.shopId && params.shopId > 0) {
    conditions.push(eq(products.shopId, params.shopId));
  } else if (params.shopIds && params.shopIds.length > 0) {
    conditions.push(inArray(products.shopId, params.shopIds));
  }

  if (params.posOnly) {
    conditions.push(eq(products.status, 'active'));
  } else if (params.status !== 'all') {
    conditions.push(eq(products.status, params.status));
  }

  if (params.categoryId) {
    conditions.push(eq(products.categoryId, params.categoryId));
  }

  if (params.stock === 'out') {
    conditions.push(lte(products.currentQty, 0));
  } else if (params.stock === 'low') {
    conditions.push(and(gt(products.currentQty, 0), lte(products.currentQty, products.minStockLevel))!);
  } else if (params.stock === 'in') {
    conditions.push(gt(products.currentQty, 0));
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

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
  const offset = (params.page - 1) * params.pageSize;

  await ensureLegacyStockBatches();

  const [countResult, rows] = await Promise.all([
    db
      .select({ total: sqlCountAllInt() })
      .from(products)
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
        categoryId: products.categoryId,
        categoryName: categories.name,
        categoryStatus: categories.status,
        brand: products.brand,
        imageUrl: products.imageUrl,
        imageStorageKey: products.imageStorageKey,
        description: products.description,
        unit: products.unit,
        purchasePricePaisa: products.purchasePricePaisa,
        weightedAverageCostPaisa: sql<number>`coalesce(${inventoryBalances.weightedAverageCostPaisa}, ${products.purchasePricePaisa})`,
        openingStockInitialized: sql<boolean>`coalesce(${inventoryBalances.openingStockInitialized}, 0)`,
        sellingPricePaisa: products.sellingPricePaisa,
        currentQty: sql<number>`coalesce(${inventoryBalances.quantityOnHand}, ${products.currentQty})`,
        minStockLevel: products.minStockLevel,
        batchTrackingEnabled: products.batchTrackingEnabled,
        expiryTrackingEnabled: products.expiryTrackingEnabled,
        defaultExpiryAlertDays: products.defaultExpiryAlertDays,
        targetStockLevel: products.targetStockLevel,
        preferredSupplierId: products.preferredSupplierId,
        preferredSupplierName: suppliers.name,
        status: products.status,
        createdAt: products.createdAt,
        updatedAt: products.updatedAt,
      })
      .from(products)
      .leftJoin(shops, eq(products.shopId, shops.id))
      .leftJoin(categories, eq(products.categoryId, categories.id))
      .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
      .leftJoin(suppliers, eq(products.preferredSupplierId, suppliers.id))
      .where(whereClause)
      .orderBy(asc(products.name), asc(products.id))
      .limit(params.pageSize)
      .offset(offset),
  ]);

  const breakdownMap = await getProductStockBreakdownMap(
    db,
    rows.map((r) => r.id)
  );

  const total = countResult[0]?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / params.pageSize));

  return {
    ok: true as const,
    products: rows.map((p) => {
      const bd = breakdownMap.get(p.id);
      const onHandQty = Number(p.currentQty ?? 0);
      const saleableQty = bd ? bd.saleableQty : Math.max(0, onHandQty);
      const wac = Number(p.weightedAverageCostPaisa ?? p.purchasePricePaisa ?? 0);
      const valuation = calcAmountPaisaForQty(Math.max(0, wac), Math.max(0, onHandQty));
      const stockState: 'out' | 'low' | 'in' =
        saleableQty <= 0 ? 'out' : saleableQty <= p.minStockLevel ? 'low' : 'in';

      const base = {
        ...p,
        openingStockInitialized: toBool(p.openingStockInitialized),
        onHandQty,
        saleableQty,
        expiredOnHandQty: bd?.expiredOnHandQty || 0,
        quarantinedQty: bd?.quarantinedQty || 0,
        activeBatchCount: bd?.activeBatchCount || 0,
        nearestExpiryDate: bd?.nearestExpiryDate || null,
        currentQty: params.posOnly ? saleableQty : onHandQty,
        stockState,
        isSoldOut: saleableQty <= 0,
        weightedAverageCostPaisa: wac,
        inventoryValuationPaisa: valuation,
      };
      if (params.role !== 'owner') {
        const sanitized = sanitizeProductForRole(base, params.role);
        if (params.posOnly) {
          const {
            preferredSupplierId: _psId,
            preferredSupplierName: _psName,
            ...sellerSafe
          } = sanitized;
          return sellerSafe;
        }
        return sanitized;
      }
      return base;
    }),
    pagination: {
      total,
      page: params.page,
      pageSize: params.pageSize,
      totalPages,
    },
  };
}

export async function getProductDetail(
  id: number,
  role: 'owner' | 'seller',
  shopId?: number | null,
  actor?: { id: number; role: string; ipAddress?: string | null }
) {
  const db = getRuntimeDb();
  const {
    auditLogs,
    categories,
    inventoryBalances,
    inventoryBatches,
    inventoryMovements,
    productPriceHistory,
    products,
    shops,
    stockPurchases,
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
      categoryId: products.categoryId,
      categoryName: categories.name,
      categoryStatus: categories.status,
      brand: products.brand,
      imageUrl: products.imageUrl,
      imageStorageKey: products.imageStorageKey,
      description: products.description,
      unit: products.unit,
      purchasePricePaisa: products.purchasePricePaisa,
      weightedAverageCostPaisa: sql<number>`coalesce(${inventoryBalances.weightedAverageCostPaisa}, ${products.purchasePricePaisa})`,
      openingStockInitialized: sql<boolean>`coalesce(${inventoryBalances.openingStockInitialized}, 0)`,
      sellingPricePaisa: products.sellingPricePaisa,
      currentQty: sql<number>`coalesce(${inventoryBalances.quantityOnHand}, ${products.currentQty})`,
      minStockLevel: products.minStockLevel,
      batchTrackingEnabled: products.batchTrackingEnabled,
      expiryTrackingEnabled: products.expiryTrackingEnabled,
      defaultExpiryAlertDays: products.defaultExpiryAlertDays,
      targetStockLevel: products.targetStockLevel,
      preferredSupplierId: products.preferredSupplierId,
      preferredSupplierName: suppliers.name,
      status: products.status,
      createdAt: products.createdAt,
      updatedAt: products.updatedAt,
    })
    .from(products)
    .leftJoin(shops, eq(products.shopId, shops.id))
    .leftJoin(categories, eq(products.categoryId, categories.id))
    .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
    .leftJoin(suppliers, eq(products.preferredSupplierId, suppliers.id))
    .where(eq(products.id, id))
    .limit(1);

  if (rows.length === 0) return null;

  const raw = rows[0];
  if (shopId && raw.shopId !== shopId) {
    if (actor?.role === 'seller') {
      await writeAuditLog({
        shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'product',
        entityId: id,
        newValues: { recordShopId: raw.shopId, actorShopId: shopId },
        ipAddress: actor.ipAddress ?? null,
      }).catch(() => {});
    }
    throw new ShopAccessError(
      403,
      'CROSS_SHOP_ACCESS_DENIED',
      'Access denied: Product belongs to another shop.'
    );
  }

  const todayYmd = todayKarachiYmd();
  const isOwner = role === 'owner';

  const [breakdownMap, priceHistory, stockHistory, batchRows, rawAuditRows] = await Promise.all([
    getProductStockBreakdownMap(db, [id], { skipEnsureLegacy: true }),
    isOwner
      ? db
          .select({
            id: productPriceHistory.id,
            priceType: productPriceHistory.priceType,
            previousPricePaisa: productPriceHistory.previousPricePaisa,
            newPricePaisa: productPriceHistory.newPricePaisa,
            previousPurchasePricePaisa: productPriceHistory.previousPurchasePricePaisa,
            newPurchasePricePaisa: productPriceHistory.newPurchasePricePaisa,
            previousSellingPricePaisa: productPriceHistory.previousSellingPricePaisa,
            newSellingPricePaisa: productPriceHistory.newSellingPricePaisa,
            reason: productPriceHistory.reason,
            createdAt: productPriceHistory.createdAt,
            changedBy: productPriceHistory.changedBy,
            changedByName: users.fullName,
          })
          .from(productPriceHistory)
          .leftJoin(users, eq(productPriceHistory.changedBy, users.id))
          .where(eq(productPriceHistory.productId, id))
          .orderBy(desc(productPriceHistory.createdAt), desc(productPriceHistory.id))
          .limit(100)
      : Promise.resolve([]),
    db
      .select({
        id: inventoryMovements.id,
        batchId: inventoryMovements.batchId,
        batchNumberSnapshot: inventoryMovements.batchNumberSnapshot,
        movementType: inventoryMovements.movementType,
        quantityChange: inventoryMovements.quantityChange,
        previousQty: inventoryMovements.previousQty,
        newQty: inventoryMovements.newQty,
        referenceType: inventoryMovements.referenceType,
        referenceId: inventoryMovements.referenceId,
        reason: inventoryMovements.reason,
        createdAt: inventoryMovements.createdAt,
        userName: users.fullName,
      })
      .from(inventoryMovements)
      .leftJoin(users, eq(inventoryMovements.userId, users.id))
      .where(eq(inventoryMovements.productId, id))
      .orderBy(desc(inventoryMovements.createdAt), desc(inventoryMovements.id))
      .limit(100),
    db
      .select({
        id: inventoryBatches.id,
        batchNumber: inventoryBatches.batchNumber,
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
        writtenOffQty: inventoryBatches.writtenOffQty,
        writtenOffType: inventoryBatches.writtenOffType,
        notes: inventoryBatches.notes,
      })
      .from(inventoryBatches)
      .leftJoin(stockPurchases, eq(inventoryBatches.purchaseId, stockPurchases.id))
      .leftJoin(suppliers, eq(inventoryBatches.supplierId, suppliers.id))
      .where(eq(inventoryBatches.productId, id))
      .orderBy(
        sqlNullsLastAsc(inventoryBatches.expiryDate),
        asc(inventoryBatches.receivedDate),
        asc(inventoryBatches.id)
      ),
    db
      .select({
        id: auditLogs.id,
        action: auditLogs.action,
        userRole: auditLogs.userRole,
        userName: users.fullName,
        previousValues: auditLogs.previousValues,
        newValues: auditLogs.newValues,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .leftJoin(users, eq(auditLogs.userId, users.id))
      .where(and(eq(auditLogs.entityType, 'product'), eq(auditLogs.entityId, String(id))))
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(35),
  ]);

  const bd = breakdownMap.get(id);
  const onHandQty = Number(raw.currentQty ?? 0);
  const saleableQty = bd ? bd.saleableQty : Math.max(0, onHandQty);

  const wac = Number(raw.weightedAverageCostPaisa ?? raw.purchasePricePaisa ?? 0);
  const valuation = calcAmountPaisaForQty(Math.max(0, wac), Math.max(0, onHandQty));
  const stockState: 'out' | 'low' | 'in' =
    saleableQty <= 0 ? 'out' : saleableQty <= raw.minStockLevel ? 'low' : 'in';

  const productBase = {
    ...raw,
    openingStockInitialized: toBool(raw.openingStockInitialized),
    onHandQty,
    saleableQty,
    expiredOnHandQty: bd?.expiredOnHandQty || 0,
    quarantinedQty: bd?.quarantinedQty || 0,
    activeBatchCount: bd?.activeBatchCount || 0,
    nearestExpiryDate: bd?.nearestExpiryDate || null,
    currentQty: onHandQty,
    stockState,
    isSoldOut: saleableQty <= 0,
    weightedAverageCostPaisa: wac,
    inventoryValuationPaisa: valuation,
  };

  const batches = batchRows.map((b) => ({
    ...b,
    effectiveStatus: getEffectiveBatchStatus(b.status, b.remainingQuantity, b.expiryDate, todayYmd),
    daysUntilExpiry: b.expiryDate ? diffKarachiDays(todayYmd, b.expiryDate) : null,
    remainingCostValuePaisa: calcAmountPaisaForQty(
      Math.max(0, b.unitCostSnapshotPaisa),
      Math.max(0, b.remainingQuantity)
    ),
  }));

  const editHistory = rawAuditRows
    .filter((log) => {
      if (!PRODUCT_AUDIT_ACTIONS_SHOWN.has(log.action)) return false;
      if (!isOwner && log.action === 'PRODUCT_PURCHASE_PRICE_CHANGED') return false;
      return true;
    })
    .map((log) => {
      const prevObj =
        log.previousValues && typeof log.previousValues === 'object'
          ? (log.previousValues as Record<string, unknown>)
          : null;
      const nextObj =
        log.newValues && typeof log.newValues === 'object'
          ? (log.newValues as Record<string, unknown>)
          : null;

      let changes: ShopkeeperProductDiff[] = [];
      if (nextObj && Array.isArray(nextObj.changes)) {
        changes = (nextObj.changes as ShopkeeperProductDiff[]).filter(
          (c) => c && typeof c.field === 'string' && (isOwner || !isSensitiveCostField(c.field))
        );
      } else if (log.action === 'PRODUCT_CREATED') {
        changes = [];
      } else {
        changes = buildFallbackDiffs(prevObj, nextObj, isOwner);
      }

      const summary =
        log.action === 'PRODUCT_CREATED'
          ? `Added product${nextObj?.name ? ` "${String(nextObj.name)}"` : ''}`
          : log.action === 'PRODUCT_ARCHIVED'
            ? 'Archived product'
            : log.action === 'PRODUCT_RESTORED'
              ? 'Restored product'
              : log.action === 'PRODUCT_IMAGE_REMOVED'
                ? 'Removed product image'
                : log.action === 'PRODUCT_IMAGE_REPLACED'
                  ? 'Replaced product image'
                  : changes.length > 0
                    ? changes.map((c) => `${c.label}: ${c.before} → ${c.after}`).join('; ')
                    : null;

      return {
        id: log.id,
        action: log.action,
        actorName: log.userName || (log.userRole === 'owner' ? 'Owner' : 'Shopkeeper'),
        actorRole: log.userRole,
        createdAt: log.createdAt,
        changes,
        summary,
      };
    })
    .filter((entry) => entry.action === 'PRODUCT_CREATED' || entry.changes.length > 0 || Boolean(entry.summary))
    .slice(0, 30);

  if (!isOwner) {
    return {
      product: sanitizeProductForRole(productBase, role),
      priceHistory: [],
      stockHistory,
      batches: batches.map((b) => sanitizeBatchForRole(b, role)),
      editHistory,
    };
  }
  return { product: productBase, priceHistory, stockHistory, batches, editHistory };
}

export async function getProductPriceHistory(
  productId: number,
  shopId?: number | null,
  actor?: { id: number; role: string; ipAddress?: string | null }
) {
  const db = getRuntimeDb();
  const { productPriceHistory, products, users } = getRuntimeTables();

  const existing = await db
    .select({ id: products.id, shopId: products.shopId, name: products.name, sku: products.sku })
    .from(products)
    .where(eq(products.id, productId))
    .limit(1);

  if (existing.length === 0) return null;

  if (shopId && existing[0].shopId !== shopId) {
    if (actor?.role === 'seller') {
      await writeAuditLog({
        shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'product',
        entityId: productId,
        newValues: { recordShopId: existing[0].shopId, actorShopId: shopId },
        ipAddress: actor.ipAddress ?? null,
      }).catch(() => {});
    }
    throw new ShopAccessError(
      403,
      'CROSS_SHOP_ACCESS_DENIED',
      'Access denied: Product belongs to another shop.'
    );
  }

  const priceHistory = await db
    .select({
      id: productPriceHistory.id,
      productId: productPriceHistory.productId,
      priceType: productPriceHistory.priceType,
      previousPricePaisa: productPriceHistory.previousPricePaisa,
      newPricePaisa: productPriceHistory.newPricePaisa,
      previousPurchasePricePaisa: productPriceHistory.previousPurchasePricePaisa,
      newPurchasePricePaisa: productPriceHistory.newPurchasePricePaisa,
      previousSellingPricePaisa: productPriceHistory.previousSellingPricePaisa,
      newSellingPricePaisa: productPriceHistory.newSellingPricePaisa,
      reason: productPriceHistory.reason,
      createdAt: productPriceHistory.createdAt,
      changedBy: productPriceHistory.changedBy,
      changedByName: users.fullName,
    })
    .from(productPriceHistory)
    .leftJoin(users, eq(productPriceHistory.changedBy, users.id))
    .where(eq(productPriceHistory.productId, productId))
    .orderBy(desc(productPriceHistory.createdAt), desc(productPriceHistory.id))
    .limit(100);

  return { product: existing[0], priceHistory };
}

export async function createProduct(
  actor: { id: number; role: string; shopId?: number | null },
  input: {
    shopId?: number | null;
    sku: string;
    barcode?: string | null;
    name: string;
    categoryId?: number | null;
    brand?: string | null;
    imageUrl?: string | null;
    imageStorageKey?: string | null;
    description?: string | null;
    unit: string;
    purchasePricePkr: number; // already converted to paisa by Zod schema
    sellingPricePkr: number; // already converted to paisa by Zod schema
    openingQty: number;
    minStockLevel: number;
    batchTrackingEnabled?: boolean;
    expiryTrackingEnabled?: boolean;
    defaultExpiryAlertDays?: number;
    targetStockLevel?: number;
    preferredSupplierId?: number | null;
    openingBatchNumber?: string | null;
    openingManufacturingDate?: string | null;
    openingExpiryDate?: string | null;
  },
  ipAddress?: string | null
) {
  if (actor.role === 'seller' && (!actor.shopId || actor.shopId <= 0)) {
    return {
      ok: false as const,
      status: 403,
      code: 'SHOP_NOT_ASSIGNED',
      error: 'No active shop is assigned to this shopkeeper account.',
    };
  }
  const targetShopId = actor.role === 'seller' ? actor.shopId : (input.shopId ?? actor.shopId ?? null);
  if (!targetShopId || targetShopId <= 0) {
    return {
      ok: false as const,
      status: 400,
      code: 'SHOP_REQUIRED_FOR_WRITE',
      error: 'A specific active shop must be selected to create a product',
    };
  }

  const db = getRuntimeDb();
  const {
    categories,
    inventoryBalances,
    inventoryBatches,
    inventoryMovements,
    products,
    suppliers,
    uploadedAssets,
  } = getRuntimeTables();

  const sku = input.sku.trim();
  const normalizedSku = normalizeSku(sku);
  const barcode = input.barcode?.trim() ? input.barcode.trim() : null;
  const normalizedBarcode = normalizeBarcode(barcode);

  if (input.categoryId !== null && input.categoryId !== undefined) {
    const cat = await db
      .select({
        id: categories.id,
        shopId: categories.shopId,
        status: categories.status,
        isActive: categories.isActive,
      })
      .from(categories)
      .where(eq(categories.id, input.categoryId))
      .limit(1);

    if (cat.length === 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'INVALID_CATEGORY',
        error: 'Selected category does not exist',
      };
    }
    if (cat[0].shopId !== targetShopId) {
      return {
        ok: false as const,
        status: 400,
        code: 'CROSS_SHOP_REFERENCE',
        error: 'Selected category belongs to a different shop',
      };
    }
    if (cat[0].status !== 'active' || !cat[0].isActive) {
      return {
        ok: false as const,
        status: 400,
        code: 'ARCHIVED_CATEGORY',
        error: 'Cannot assign a new product to an archived category',
      };
    }
  }

  if (input.preferredSupplierId !== null && input.preferredSupplierId !== undefined) {
    const sup = await db
      .select({ id: suppliers.id, shopId: suppliers.shopId, status: suppliers.status })
      .from(suppliers)
      .where(eq(suppliers.id, input.preferredSupplierId))
      .limit(1);
    if (sup.length === 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'INVALID_SUPPLIER',
        error: 'Selected preferred supplier does not exist',
      };
    }
    if (sup[0].shopId !== targetShopId) {
      return {
        ok: false as const,
        status: 400,
        code: 'CROSS_SHOP_REFERENCE',
        error: 'Selected preferred supplier belongs to a different shop',
      };
    }
    if (sup[0].status !== 'active') {
      return {
        ok: false as const,
        status: 400,
        code: 'INACTIVE_SUPPLIER',
        error: 'Preferred supplier must be an active supplier',
      };
    }
  }

  if (
    input.openingQty > 0 &&
    input.expiryTrackingEnabled &&
    !input.openingExpiryDate
  ) {
    return {
      ok: false as const,
      status: 400,
      code: 'EXPIRY_DATE_REQUIRED',
      error: 'Opening stock for an expiry-tracked product requires an expiry date',
    };
  }

  let validatedImageKey: string | null = null;
  let validatedImageUrl: string | null = null;
  if (input.imageStorageKey) {
    if (
      !isValidStorageKey(input.imageStorageKey) ||
      input.imageStorageKey.startsWith('vc_exp_') ||
      input.imageStorageKey.startsWith('vc_doc_') ||
      input.imageStorageKey.startsWith('vc_bkp_')
    ) {
      return {
        ok: false as const,
        status: 400,
        code: 'INVALID_IMAGE_KEY',
        error: 'Invalid product image storage key',
      };
    }
    const asset = await db
      .select({ storageKey: uploadedAssets.storageKey, shopId: uploadedAssets.shopId })
      .from(uploadedAssets)
      .where(eq(uploadedAssets.storageKey, input.imageStorageKey))
      .limit(1);
    if (asset.length === 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'IMAGE_NOT_FOUND',
        error: 'Uploaded product image record was not found. Please upload again.',
      };
    }
    if (asset[0].shopId !== null && asset[0].shopId !== targetShopId) {
      return {
        ok: false as const,
        status: 403,
        code: 'CROSS_SHOP_ASSET_FORBIDDEN',
        error: 'Uploaded image belongs to another shop',
      };
    }
    validatedImageKey = asset[0].storageKey;
    validatedImageUrl = `/api/images/${asset[0].storageKey}`;
  }

  const dupSku = await db
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.shopId, targetShopId), eq(products.normalizedSku, normalizedSku)))
    .limit(1);
  if (dupSku.length > 0) {
    return {
      ok: false as const,
      status: 409,
      code: 'DUPLICATE_SKU',
      error: 'A product with this SKU already exists in this shop',
    };
  }

  if (normalizedBarcode) {
    const dupBarcode = await db
      .select({ id: products.id })
      .from(products)
      .where(and(eq(products.shopId, targetShopId), eq(products.normalizedBarcode, normalizedBarcode)))
      .limit(1);
    if (dupBarcode.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_BARCODE',
        error: 'A product with this barcode already exists in this shop',
      };
    }
  }

  try {
    const created = await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, targetShopId, actor);
      const [prod] = await tx
        .insert(products)
        .values({
          shopId: targetShopId,
          sku,
          normalizedSku,
          barcode,
          normalizedBarcode,
          name: input.name.trim(),
          categoryId: input.categoryId ?? null,
          brand: input.brand?.trim() ? input.brand.trim() : null,
          imageUrl: validatedImageUrl,
          imageStorageKey: validatedImageKey,
          description: input.description?.trim() ? input.description.trim() : null,
          unit: input.unit,
          purchasePricePaisa: input.purchasePricePkr,
          sellingPricePaisa: input.sellingPricePkr,
          currentQty: input.openingQty,
          minStockLevel: input.minStockLevel,
          batchTrackingEnabled: Boolean(input.batchTrackingEnabled || input.expiryTrackingEnabled),
          expiryTrackingEnabled: Boolean(input.expiryTrackingEnabled),
          defaultExpiryAlertDays: input.defaultExpiryAlertDays ?? 30,
          targetStockLevel: input.targetStockLevel ?? 0,
          preferredSupplierId: input.preferredSupplierId ?? null,
          status: 'active',
        })
        .returning();

      await tx.insert(inventoryBalances).values({
        shopId: targetShopId,
        productId: prod.id,
        quantityOnHand: input.openingQty,
        weightedAverageCostPaisa: input.purchasePricePkr,
        openingStockInitialized: input.openingQty > 0,
      });

      if (input.openingQty > 0) {
        const openingRecordedAt = new Date();
        const batchNum = input.openingBatchNumber?.trim() || `OPEN-${sku}`;
        const [openingBatch] = await tx
          .insert(inventoryBatches)
          .values({
            shopId: targetShopId,
            batchNumber: batchNum,
            productId: prod.id,
            manufacturingDate: input.openingManufacturingDate || null,
            expiryDate: input.openingExpiryDate || null,
            receivedDate: openingRecordedAt,
            initialQuantity: input.openingQty,
            remainingQuantity: input.openingQty,
            unitCostSnapshotPaisa: input.purchasePricePkr,
            status: 'active',
            isLegacy: false,
            notes: 'Opening stock at product creation',
            createdBy: actor.id,
          })
          .returning();

        const totalCostPaisa = calcAmountPaisaForQty(input.purchasePricePkr, input.openingQty);
        const [openingMovement] = await tx
          .insert(inventoryMovements)
          .values({
            shopId: targetShopId,
            productId: prod.id,
            batchId: openingBatch.id,
            batchNumberSnapshot: openingBatch.batchNumber,
            movementType: 'opening_stock',
            quantityChange: input.openingQty,
            previousQty: 0,
            newQty: input.openingQty,
            unitCostSnapshotPaisa: input.purchasePricePkr,
            totalCostPaisa,
            referenceType: 'product',
            referenceId: prod.id,
            reason: 'Opening stock at product creation',
            userId: actor.id,
            createdAt: openingRecordedAt,
          })
          .returning();

        await postOpeningStockJournalInTx(tx, {
          shopId: targetShopId,
          movementId: openingMovement.id,
          productId: prod.id,
          productName: prod.name,
          sku: prod.sku,
          totalCostPaisa,
          openingDate: openingRecordedAt,
          createdBy: actor.id,
        });
      }

      await writeAuditLog(
        {
          shopId: targetShopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'PRODUCT_CREATED',
          entityType: 'product',
          entityId: prod.id,
          newValues: prod,
          ipAddress,
        },
        tx
      );

      return prod;
    });

    if (input.openingQty > 0) {
      await triggerProductStockEvaluationsSafe([created.id]);
    }

    if (actor.role === 'seller') {
      const openingDiffs: ShopkeeperProductDiff[] = [
        { field: 'name', label: 'Name', before: '—', after: created.name },
        { field: 'sku', label: 'SKU', before: '—', after: created.sku },
        { field: 'sellingPricePaisa', label: 'Selling Price', before: '—', after: formatPkrForDiff(created.sellingPricePaisa) },
        { field: 'openingQty', label: 'Opening Stock', before: '0', after: `${formatQty(input.openingQty)} ${created.unit}` },
      ];
      await triggerShopkeeperProductChangeNotificationSafe({
        shopId: targetShopId,
        productId: created.id,
        productName: created.name,
        sku: created.sku,
        actorUserId: actor.id,
        eventKind: 'PRODUCT_CREATED',
        summary: `New product added · Price: ${formatPkrForDiff(created.sellingPricePaisa)} · Opening Qty: ${formatQty(input.openingQty)} ${created.unit}`,
        diffs: openingDiffs,
        occurredAt: new Date().toISOString(),
      });
    }

    return { ok: true as const, product: created };
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    if (isUniqueConstraintError(err)) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_PRODUCT',
        error: 'A product with this SKU or barcode already exists in this shop',
      };
    }
    throw err;
  }
}

export async function updateProduct(
  actor: { id: number; role: string; shopId?: number | null },
  id: number,
  input: {
    sku?: string;
    barcode?: string | null;
    name?: string;
    categoryId?: number | null;
    brand?: string | null;
    imageUrl?: string | null;
    imageStorageKey?: string | null;
    description?: string | null;
    unit?: string;
    purchasePricePkr?: number; // already converted to paisa by Zod schema
    sellingPricePkr?: number; // already converted to paisa by Zod schema
    minStockLevel?: number;
    batchTrackingEnabled?: boolean;
    expiryTrackingEnabled?: boolean;
    defaultExpiryAlertDays?: number;
    targetStockLevel?: number;
    preferredSupplierId?: number | null;
    priceChangeReason?: string | null;
  },
  ipAddress?: string | null
) {
  if (actor.role === 'seller' && (!actor.shopId || actor.shopId <= 0)) {
    return {
      ok: false as const,
      status: 403,
      code: 'SHOP_NOT_ASSIGNED',
      error: 'No active shop is assigned to this shopkeeper account.',
    };
  }
  const db = getRuntimeDb();
  const {
    categories,
    productPriceHistory,
    products,
    suppliers,
    uploadedAssets,
  } = getRuntimeTables();

  const existingRows = await db.select().from(products).where(eq(products.id, id)).limit(1);
  if (existingRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Product not found' };
  }
  const existing = existingRows[0];

  if (actor.shopId && existing.shopId !== actor.shopId) {
    if (actor.role === 'seller') {
      await writeAuditLog({
        shopId: actor.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'product',
        entityId: id,
        newValues: { recordShopId: existing.shopId, actorShopId: actor.shopId },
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

  // Anti-fraud: Shopkeepers can edit safe descriptive & operational threshold fields
  // (name, brand, category, unit, barcode, description, image, minStockLevel, targetStockLevel, defaultExpiryAlertDays).
  // Prices, SKU, preferred supplier, and batch/expiry tracking flags are strictly Owner-only.
  if (actor.role !== 'owner') {
    const blockedFields: string[] = [];
    if (
      input.purchasePricePkr !== undefined &&
      input.purchasePricePkr !== existing.purchasePricePaisa
    ) {
      blockedFields.push('purchasePrice');
    }
    if (
      input.sellingPricePkr !== undefined &&
      input.sellingPricePkr !== existing.sellingPricePaisa
    ) {
      blockedFields.push('sellingPrice');
    }
    if (input.sku !== undefined && normalizeSku(input.sku) !== existing.normalizedSku) {
      blockedFields.push('sku');
    }
    if (
      input.preferredSupplierId !== undefined &&
      input.preferredSupplierId !== existing.preferredSupplierId
    ) {
      blockedFields.push('preferredSupplier');
    }
    if (
      input.batchTrackingEnabled !== undefined &&
      Boolean(input.batchTrackingEnabled) !== Boolean(existing.batchTrackingEnabled)
    ) {
      blockedFields.push('batchTracking');
    }
    if (
      input.expiryTrackingEnabled !== undefined &&
      Boolean(input.expiryTrackingEnabled) !== Boolean(existing.expiryTrackingEnabled)
    ) {
      blockedFields.push('expiryTracking');
    }

    if (blockedFields.length > 0) {
      await writeAuditLog({
        shopId: existing.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'SHOPKEEPER_FORBIDDEN_PRODUCT_EDIT',
        actionResult: 'denied',
        entityType: 'product',
        entityId: id,
        newValues: { blockedFields },
        ipAddress,
      }).catch(() => {});
      await triggerShopkeeperProductChangeNotificationSafe({
        shopId: existing.shopId,
        productId: id,
        productName: existing.name,
        sku: existing.sku,
        actorUserId: actor.id,
        eventKind: 'BLOCKED_SENSITIVE_EDIT',
        summary: `Attempted to modify Owner-only field(s): ${blockedFields.join(', ')}.`,
      });
      return {
        ok: false as const,
        status: 403,
        code: 'OWNER_ONLY_PRODUCT_FIELD',
        error: `Only the Owner can change ${blockedFields.join(', ')}. You can update product name, image, brand, category, unit, barcode, description, and stock/expiry alert levels.`,
      };
    }

    if (existing.status !== 'active') {
      return {
        ok: false as const,
        status: 403,
        code: 'ARCHIVED_PRODUCT_LOCKED',
        error: 'Archived products cannot be edited by shopkeepers.',
      };
    }
  }

  if (
    input.categoryId !== undefined &&
    input.categoryId !== null &&
    input.categoryId !== existing.categoryId
  ) {
    const cat = await db
      .select({
        id: categories.id,
        shopId: categories.shopId,
        status: categories.status,
        isActive: categories.isActive,
      })
      .from(categories)
      .where(eq(categories.id, input.categoryId))
      .limit(1);

    if (cat.length === 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'INVALID_CATEGORY',
        error: 'Selected category does not exist',
      };
    }
    if (cat[0].shopId !== existing.shopId) {
      return {
        ok: false as const,
        status: 400,
        code: 'CROSS_SHOP_REFERENCE',
        error: 'Selected category belongs to a different shop',
      };
    }
    if (cat[0].status !== 'active' || !cat[0].isActive) {
      return {
        ok: false as const,
        status: 400,
        code: 'ARCHIVED_CATEGORY',
        error: 'Cannot assign product to an archived category',
      };
    }
  }

  if (input.preferredSupplierId !== undefined && input.preferredSupplierId !== null) {
    const sup = await db
      .select({ id: suppliers.id, shopId: suppliers.shopId, status: suppliers.status })
      .from(suppliers)
      .where(eq(suppliers.id, input.preferredSupplierId))
      .limit(1);
    if (sup.length === 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'INVALID_SUPPLIER',
        error: 'Selected preferred supplier does not exist',
      };
    }
    if (sup[0].shopId !== existing.shopId) {
      return {
        ok: false as const,
        status: 400,
        code: 'CROSS_SHOP_REFERENCE',
        error: 'Selected preferred supplier belongs to a different shop',
      };
    }
    if (sup[0].status !== 'active') {
      return {
        ok: false as const,
        status: 400,
        code: 'INACTIVE_SUPPLIER',
        error: 'Preferred supplier must be active',
      };
    }
  }

  const nextSku = input.sku !== undefined ? input.sku.trim() : existing.sku;
  const nextNormalizedSku = normalizeSku(nextSku);
  if (nextNormalizedSku !== existing.normalizedSku) {
    const dupSku = await db
      .select({ id: products.id })
      .from(products)
      .where(
        and(
          eq(products.shopId, existing.shopId),
          eq(products.normalizedSku, nextNormalizedSku),
          ne(products.id, id)
        )
      )
      .limit(1);
    if (dupSku.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SKU',
        error: 'SKU already belongs to another product in this shop',
      };
    }
  }

  const nextBarcode =
    input.barcode !== undefined
      ? input.barcode?.trim()
        ? input.barcode.trim()
        : null
      : existing.barcode;
  const nextNormalizedBarcode = normalizeBarcode(nextBarcode);
  if (nextNormalizedBarcode && nextNormalizedBarcode !== existing.normalizedBarcode) {
    const dupBarcode = await db
      .select({ id: products.id })
      .from(products)
      .where(
        and(
          eq(products.shopId, existing.shopId),
          eq(products.normalizedBarcode, nextNormalizedBarcode),
          ne(products.id, id)
        )
      )
      .limit(1);
    if (dupBarcode.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_BARCODE',
        error: 'Barcode already belongs to another product in this shop',
      };
    }
  }

  let nextImageKey = existing.imageStorageKey;
  let nextImageUrl = existing.imageUrl;
  if (input.imageStorageKey !== undefined) {
    if (input.imageStorageKey === null || input.imageStorageKey === '') {
      nextImageKey = null;
      nextImageUrl = null;
    } else {
      if (
        !isValidStorageKey(input.imageStorageKey) ||
        input.imageStorageKey.startsWith('vc_exp_') ||
        input.imageStorageKey.startsWith('vc_doc_') ||
        input.imageStorageKey.startsWith('vc_bkp_')
      ) {
        return {
          ok: false as const,
          status: 400,
          code: 'INVALID_IMAGE_KEY',
          error: 'Invalid product image storage key',
        };
      }
      const asset = await db
        .select({ storageKey: uploadedAssets.storageKey, shopId: uploadedAssets.shopId })
        .from(uploadedAssets)
        .where(eq(uploadedAssets.storageKey, input.imageStorageKey))
        .limit(1);
      if (asset.length === 0) {
        return {
          ok: false as const,
          status: 400,
          code: 'IMAGE_NOT_FOUND',
          error: 'Uploaded product image record was not found. Please upload again.',
        };
      }
      if (asset[0].shopId !== null && asset[0].shopId !== existing.shopId) {
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ASSET_FORBIDDEN',
          error: 'Uploaded image belongs to another shop',
        };
      }
      nextImageKey = asset[0].storageKey;
      nextImageUrl = `/api/images/${asset[0].storageKey}`;
    }
  }

  const nextPurchasePaisa =
    input.purchasePricePkr !== undefined ? input.purchasePricePkr : existing.purchasePricePaisa;
  const nextSellingPaisa =
    input.sellingPricePkr !== undefined ? input.sellingPricePkr : existing.sellingPricePaisa;

  const purchaseChanged = nextPurchasePaisa !== existing.purchasePricePaisa;
  const sellingChanged = nextSellingPaisa !== existing.sellingPricePaisa;
  const imageChanged = nextImageKey !== existing.imageStorageKey;

  const nextExpiryTracking = input.expiryTrackingEnabled ?? existing.expiryTrackingEnabled;
  const nextBatchTracking =
    input.batchTrackingEnabled !== undefined
      ? Boolean(input.batchTrackingEnabled || nextExpiryTracking)
      : Boolean(existing.batchTrackingEnabled || nextExpiryTracking);

  try {
    const updated = await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, existing.shopId, actor);
      const [prod] = await tx
        .update(products)
        .set({
          sku: nextSku,
          normalizedSku: nextNormalizedSku,
          barcode: nextBarcode,
          normalizedBarcode: nextNormalizedBarcode,
          name: input.name !== undefined ? input.name.trim() : existing.name,
          categoryId: input.categoryId !== undefined ? input.categoryId : existing.categoryId,
          brand:
            input.brand !== undefined ? (input.brand?.trim() ? input.brand.trim() : null) : existing.brand,
          imageUrl: nextImageUrl,
          imageStorageKey: nextImageKey,
          description:
            input.description !== undefined
              ? input.description?.trim()
                ? input.description.trim()
                : null
              : existing.description,
          unit: input.unit ?? existing.unit,
          purchasePricePaisa: nextPurchasePaisa,
          sellingPricePaisa: nextSellingPaisa,
          minStockLevel: input.minStockLevel ?? existing.minStockLevel,
          batchTrackingEnabled: nextBatchTracking,
          expiryTrackingEnabled: nextExpiryTracking,
          defaultExpiryAlertDays: input.defaultExpiryAlertDays ?? existing.defaultExpiryAlertDays,
          targetStockLevel: input.targetStockLevel ?? existing.targetStockLevel,
          preferredSupplierId:
            input.preferredSupplierId !== undefined
              ? input.preferredSupplierId
              : existing.preferredSupplierId,
          updatedAt: new Date(),
        })
        .where(eq(products.id, id))
        .returning();

      const reason =
        input.priceChangeReason?.trim() ||
        (actor.role === 'seller' ? 'Updated by shopkeeper' : 'Updated by owner');

      if (purchaseChanged) {
        await tx.insert(productPriceHistory).values({
          shopId: existing.shopId,
          productId: id,
          priceType: 'purchase',
          previousPricePaisa: existing.purchasePricePaisa,
          newPricePaisa: nextPurchasePaisa,
          previousPurchasePricePaisa: existing.purchasePricePaisa,
          newPurchasePricePaisa: nextPurchasePaisa,
          previousSellingPricePaisa: existing.sellingPricePaisa,
          newSellingPricePaisa: nextSellingPaisa,
          changedBy: actor.id,
          reason,
        });

        await writeAuditLog(
          {
            shopId: existing.shopId,
            userId: actor.id,
            userRole: actor.role,
            action: 'PRODUCT_PURCHASE_PRICE_CHANGED',
            entityType: 'product',
            entityId: id,
            previousValues: { purchasePricePaisa: existing.purchasePricePaisa },
            newValues: { purchasePricePaisa: nextPurchasePaisa, reason },
            ipAddress,
          },
          tx
        );
      }

      if (sellingChanged) {
        await tx.insert(productPriceHistory).values({
          shopId: existing.shopId,
          productId: id,
          priceType: 'selling',
          previousPricePaisa: existing.sellingPricePaisa,
          newPricePaisa: nextSellingPaisa,
          previousPurchasePricePaisa: existing.purchasePricePaisa,
          newPurchasePricePaisa: nextPurchasePaisa,
          previousSellingPricePaisa: existing.sellingPricePaisa,
          newSellingPricePaisa: nextSellingPaisa,
          changedBy: actor.id,
          reason,
        });

        await writeAuditLog(
          {
            shopId: existing.shopId,
            userId: actor.id,
            userRole: actor.role,
            action: 'PRODUCT_SELLING_PRICE_CHANGED',
            entityType: 'product',
            entityId: id,
            previousValues: { sellingPricePaisa: existing.sellingPricePaisa },
            newValues: { sellingPricePaisa: nextSellingPaisa, reason },
            ipAddress,
          },
          tx
        );
      }

      if (imageChanged) {
        await writeAuditLog(
          {
            shopId: existing.shopId,
            userId: actor.id,
            userRole: actor.role,
            action: nextImageKey ? 'PRODUCT_IMAGE_REPLACED' : 'PRODUCT_IMAGE_REMOVED',
            entityType: 'product',
            entityId: id,
            previousValues: { imageStorageKey: existing.imageStorageKey },
            newValues: { imageStorageKey: nextImageKey },
            ipAddress,
          },
          tx
        );
      }

      const fieldDiffs = buildFallbackDiffs(
        existing as unknown as Record<string, unknown>,
        prod as unknown as Record<string, unknown>,
        true
      );

      await writeAuditLog(
        {
          shopId: existing.shopId,
          userId: actor.id,
          userRole: actor.role,
          action:
            actor.role === 'seller' ? 'PRODUCT_UPDATED_BY_SHOPKEEPER' : 'PRODUCT_UPDATED',
          entityType: 'product',
          entityId: id,
          previousValues: existing,
          newValues: { ...prod, changes: fieldDiffs },
          ipAddress,
        },
        tx
      );

      return { prod, fieldDiffs };
    });

    if (imageChanged && existing.imageStorageKey) {
      await deleteAssetIfUnreferenced(existing.imageStorageKey);
    }

    if (actor.role === 'seller') {
      const safeDiffs = updated.fieldDiffs.filter((d) => !isSensitiveCostField(d.field));
      if (safeDiffs.length > 0) {
        await triggerShopkeeperProductChangeNotificationSafe({
          shopId: existing.shopId,
          productId: id,
          productName: updated.prod.name,
          sku: updated.prod.sku,
          actorUserId: actor.id,
          eventKind: 'PRODUCT_EDITED',
          summary: safeDiffs.map((d) => `${d.label}: "${d.before}" → "${d.after}"`).join('; '),
          diffs: safeDiffs,
          occurredAt: new Date().toISOString(),
        });
      }
    }

    return { ok: true as const, product: updated.prod };
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    if (isUniqueConstraintError(err)) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_PRODUCT',
        error: 'SKU or barcode already belongs to another product in this shop',
      };
    }
    throw err;
  }
}

export async function setProductStatus(
  actor: { id: number; role: string; shopId?: number | null },
  id: number,
  targetStatus: 'active' | 'archived',
  ipAddress?: string | null
) {
  if (actor.role === 'seller' && (!actor.shopId || actor.shopId <= 0)) {
    return {
      ok: false as const,
      status: 403,
      code: 'SHOP_NOT_ASSIGNED',
      error: 'No active shop is assigned to this shopkeeper account.',
    };
  }
  const db = getRuntimeDb();
  const { products } = getRuntimeTables();

  const existingRows = await db.select().from(products).where(eq(products.id, id)).limit(1);
  if (existingRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Product not found' };
  }
  const existing = existingRows[0];

  if (actor.shopId && existing.shopId !== actor.shopId) {
    if (actor.role === 'seller') {
      await writeAuditLog({
        shopId: actor.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'product',
        entityId: id,
        newValues: { recordShopId: existing.shopId, actorShopId: actor.shopId },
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

  // Anti-fraud: Shopkeepers cannot archive or restore (hide/unhide) products.
  if (actor.role !== 'owner') {
    await writeAuditLog({
      shopId: existing.shopId,
      userId: actor.id,
      userRole: actor.role,
      action: 'SHOPKEEPER_FORBIDDEN_ARCHIVE_ATTEMPT',
      actionResult: 'denied',
      entityType: 'product',
      entityId: id,
      newValues: { targetStatus },
      ipAddress,
    }).catch(() => {});
    await triggerShopkeeperProductChangeNotificationSafe({
      shopId: existing.shopId,
      productId: id,
      productName: existing.name,
      sku: existing.sku,
      actorUserId: actor.id,
      eventKind: 'BLOCKED_ARCHIVE',
      summary: `Attempted to set product status to "${targetStatus}".`,
    });
    return {
      ok: false as const,
      status: 403,
      code: 'OWNER_ONLY_ARCHIVE',
      error: 'Only the Owner can archive or restore products.',
    };
  }

  let updated;
  try {
    updated = await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, existing.shopId, actor);
      const [prod] = await tx
        .update(products)
        .set({ status: targetStatus, updatedAt: new Date() })
        .where(eq(products.id, id))
        .returning();

      await writeAuditLog(
        {
          shopId: existing.shopId,
          userId: actor.id,
          userRole: actor.role,
          action: targetStatus === 'archived' ? 'PRODUCT_ARCHIVED' : 'PRODUCT_RESTORED',
          entityType: 'product',
          entityId: id,
          previousValues: { status: existing.status },
          newValues: { status: prod.status },
          ipAddress,
        },
        tx
      );

      return prod;
    });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    throw err;
  }

  return { ok: true as const, product: updated };
}

export async function removeProductImage(
  actor: { id: number; role: string; shopId?: number | null },
  id: number,
  ipAddress?: string | null
) {
  if (actor.role === 'seller' && (!actor.shopId || actor.shopId <= 0)) {
    return {
      ok: false as const,
      status: 403,
      code: 'SHOP_NOT_ASSIGNED',
      error: 'No active shop is assigned to this shopkeeper account.',
    };
  }
  const db = getRuntimeDb();
  const { products } = getRuntimeTables();

  const existingRows = await db.select().from(products).where(eq(products.id, id)).limit(1);
  if (existingRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Product not found' };
  }
  const existing = existingRows[0];

  if (actor.shopId && existing.shopId !== actor.shopId) {
    if (actor.role === 'seller') {
      await writeAuditLog({
        shopId: actor.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'product',
        entityId: id,
        newValues: { recordShopId: existing.shopId, actorShopId: actor.shopId },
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

  const previousKey = existing.imageStorageKey;

  let updated;
  try {
    updated = await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, existing.shopId, actor);
      const [prod] = await tx
        .update(products)
        .set({
          imageUrl: null,
          imageStorageKey: null,
          updatedAt: new Date(),
        })
        .where(eq(products.id, id))
        .returning();

      await writeAuditLog(
        {
          shopId: existing.shopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'PRODUCT_IMAGE_REMOVED',
          entityType: 'product',
          entityId: id,
          previousValues: { imageStorageKey: previousKey },
          newValues: { imageStorageKey: null },
          ipAddress,
        },
        tx
      );

      return prod;
    });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    throw err;
  }

  if (previousKey) {
    await deleteAssetIfUnreferenced(previousKey);
  }

  if (actor.role === 'seller' && previousKey) {
    await triggerShopkeeperProductChangeNotificationSafe({
      shopId: existing.shopId,
      productId: id,
      productName: existing.name,
      sku: existing.sku,
      actorUserId: actor.id,
      eventKind: 'IMAGE_REMOVED',
      summary: 'Removed the product image.',
      diffs: [{ field: 'image', label: 'Product Image', before: 'Set', after: 'Removed' }],
      occurredAt: new Date().toISOString(),
    });
  }

  return { ok: true as const, product: updated };
}

export async function deleteProductSafe(
  actor: { id: number; role: string },
  id: number,
  ipAddress?: string | null
) {
  if (actor.role !== 'owner') {
    return { ok: false as const, status: 403, code: 'FORBIDDEN', error: 'Only the owner can delete products.' };
  }

  const db = getRuntimeDb();
  const {
    inventoryBalances,
    inventoryBatches,
    inventoryMovements,
    orderItems,
    productAlertStates,
    productPriceHistory,
    products,
    returnItems,
    stockCountItems,
    stockPurchaseItems,
  } = getRuntimeTables();

  const [existing] = await db.select().from(products).where(eq(products.id, id)).limit(1);
  if (!existing) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Product not found' };
  }

  const [[linkedOrder], [linkedPurchase], [linkedReturn], [linkedCount]] = await Promise.all([
    db.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.productId, id)).limit(1),
    db.select({ id: stockPurchaseItems.id }).from(stockPurchaseItems).where(eq(stockPurchaseItems.productId, id)).limit(1),
    db.select({ id: returnItems.id }).from(returnItems).where(eq(returnItems.productId, id)).limit(1),
    db.select({ id: stockCountItems.id }).from(stockCountItems).where(eq(stockCountItems.productId, id)).limit(1),
  ]);

  if (linkedOrder || linkedPurchase || linkedReturn || linkedCount) {
    return {
      ok: false as const,
      status: 409,
      code: 'PRODUCT_IN_USE',
      error: 'Cannot delete a product with sales, purchase, return, or stock-count history. Archive it instead.',
    };
  }

  try {
    await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, existing.shopId, actor);
      await tx.delete(productAlertStates).where(eq(productAlertStates.productId, id));
      await tx.delete(inventoryMovements).where(eq(inventoryMovements.productId, id));
      await tx.delete(inventoryBatches).where(eq(inventoryBatches.productId, id));
      await tx.delete(inventoryBalances).where(eq(inventoryBalances.productId, id));
      await tx.delete(productPriceHistory).where(eq(productPriceHistory.productId, id));
      await tx.delete(products).where(eq(products.id, id));
      await writeAuditLog(
        {
          shopId: existing.shopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'PRODUCT_DELETED',
          entityType: 'product',
          entityId: id,
          previousValues: existing,
          ipAddress,
        },
        tx
      );
    });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    throw err;
  }

  if (existing.imageStorageKey) {
    await deleteAssetIfUnreferenced(existing.imageStorageKey);
  }

  return { ok: true as const };
}
