import { and, asc, desc, eq, gt, lte, ne, or, sql, type SQL } from 'drizzle-orm';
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
import {
  ensureLegacyStockBatches,
  getEffectiveBatchStatus,
  getProductStockBreakdownMap,
  sanitizeBatchForRole,
} from './batch.service.ts';

export function sanitizeProductForRole<
  T extends {
    purchasePricePaisa: number;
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
}) {
  if (params.role !== 'owner' && params.status !== 'active') {
    return {
      ok: false as const,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Sellers can only view active products',
    };
  }

  const db = getRuntimeDb();
  const { categories, inventoryBalances, products, suppliers } = getRuntimeTables();

  const conditions: SQL[] = [];

  if (params.role !== 'owner') {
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
      const valuation = Number(BigInt(Math.max(0, onHandQty)) * BigInt(Math.max(0, wac)));
      const base = {
        ...p,
        openingStockInitialized: toBool(p.openingStockInitialized),
        onHandQty,
        saleableQty,
        expiredOnHandQty: bd?.expiredOnHandQty || 0,
        quarantinedQty: bd?.quarantinedQty || 0,
        activeBatchCount: bd?.activeBatchCount || 0,
        nearestExpiryDate: bd?.nearestExpiryDate || null,
        currentQty: params.role === 'owner' ? onHandQty : saleableQty,
        weightedAverageCostPaisa: wac,
        inventoryValuationPaisa: valuation,
      };
      if (params.role !== 'owner') {
        const sanitized = sanitizeProductForRole(base, params.role);
        const {
          preferredSupplierId: _psId,
          preferredSupplierName: _psName,
          ...sellerSafe
        } = sanitized;
        return sellerSafe;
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

export async function getProductDetail(id: number, role: 'owner' | 'seller') {
  const db = getRuntimeDb();
  const {
    categories,
    inventoryBalances,
    inventoryBatches,
    inventoryMovements,
    productPriceHistory,
    products,
    stockPurchases,
    suppliers,
    users,
  } = getRuntimeTables();

  await ensureLegacyStockBatches();

  const rows = await db
    .select({
      id: products.id,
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
    .leftJoin(categories, eq(products.categoryId, categories.id))
    .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
    .leftJoin(suppliers, eq(products.preferredSupplierId, suppliers.id))
    .where(eq(products.id, id))
    .limit(1);

  if (rows.length === 0) return null;
  if (role !== 'owner' && rows[0].status !== 'active') return null;

  const raw = rows[0];
  const breakdownMap = await getProductStockBreakdownMap(db, [id]);
  const bd = breakdownMap.get(id);
  const onHandQty = Number(raw.currentQty ?? 0);
  const saleableQty = bd ? bd.saleableQty : Math.max(0, onHandQty);

  const wac = Number(raw.weightedAverageCostPaisa ?? raw.purchasePricePaisa ?? 0);
  const valuation = Number(BigInt(Math.max(0, onHandQty)) * BigInt(Math.max(0, wac)));
  const productBase = sanitizeProductForRole(
    {
      ...raw,
      openingStockInitialized: toBool(raw.openingStockInitialized),
      onHandQty,
      saleableQty,
      expiredOnHandQty: bd?.expiredOnHandQty || 0,
      quarantinedQty: bd?.quarantinedQty || 0,
      activeBatchCount: bd?.activeBatchCount || 0,
      nearestExpiryDate: bd?.nearestExpiryDate || null,
      currentQty: role === 'owner' ? onHandQty : saleableQty,
      weightedAverageCostPaisa: wac,
      inventoryValuationPaisa: valuation,
    },
    role
  );

  if (role !== 'owner') {
    const {
      preferredSupplierId: _psId,
      preferredSupplierName: _psName,
      ...sellerSafeProduct
    } = productBase;
    return { product: sellerSafeProduct, priceHistory: [], stockHistory: [], batches: [] };
  }

  const todayYmd = todayKarachiYmd();
  const [priceHistory, stockHistory, batchRows] = await Promise.all([
    db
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
      .limit(100),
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
  ]);

  const batches = batchRows.map((b) =>
    sanitizeBatchForRole(
      {
        ...b,
        effectiveStatus: getEffectiveBatchStatus(b.status, b.remainingQuantity, b.expiryDate, todayYmd),
        daysUntilExpiry: b.expiryDate ? diffKarachiDays(todayYmd, b.expiryDate) : null,
        remainingCostValuePaisa: Number(
          BigInt(Math.max(0, b.remainingQuantity)) * BigInt(Math.max(0, b.unitCostSnapshotPaisa))
        ),
      },
      role
    )
  );

  return { product: productBase, priceHistory, stockHistory, batches };
}

export async function getProductPriceHistory(productId: number) {
  const db = getRuntimeDb();
  const { productPriceHistory, products, users } = getRuntimeTables();

  const existing = await db
    .select({ id: products.id, name: products.name, sku: products.sku })
    .from(products)
    .where(eq(products.id, productId))
    .limit(1);

  if (existing.length === 0) return null;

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
  actor: { id: number; role: string },
  input: {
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
      .select({ id: categories.id, status: categories.status, isActive: categories.isActive })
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
      .select({ id: suppliers.id, status: suppliers.status })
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
      .select({ storageKey: uploadedAssets.storageKey })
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
    validatedImageKey = asset[0].storageKey;
    validatedImageUrl = `/api/images/${asset[0].storageKey}`;
  }

  const dupSku = await db
    .select({ id: products.id })
    .from(products)
    .where(eq(products.normalizedSku, normalizedSku))
    .limit(1);
  if (dupSku.length > 0) {
    return {
      ok: false as const,
      status: 409,
      code: 'DUPLICATE_SKU',
      error: 'A product with this SKU already exists',
    };
  }

  if (normalizedBarcode) {
    const dupBarcode = await db
      .select({ id: products.id })
      .from(products)
      .where(eq(products.normalizedBarcode, normalizedBarcode))
      .limit(1);
    if (dupBarcode.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_BARCODE',
        error: 'A product with this barcode already exists',
      };
    }
  }

  try {
    const created = await runInRuntimeTransaction(async (tx) => {
      const [prod] = await tx
        .insert(products)
        .values({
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
        productId: prod.id,
        quantityOnHand: input.openingQty,
        weightedAverageCostPaisa: input.purchasePricePkr,
        openingStockInitialized: input.openingQty > 0,
      });

      if (input.openingQty > 0) {
        const batchNum = input.openingBatchNumber?.trim() || `OPEN-${sku}`;
        const [openingBatch] = await tx
          .insert(inventoryBatches)
          .values({
            batchNumber: batchNum,
            productId: prod.id,
            manufacturingDate: input.openingManufacturingDate || null,
            expiryDate: input.openingExpiryDate || null,
            receivedDate: new Date(),
            initialQuantity: input.openingQty,
            remainingQuantity: input.openingQty,
            unitCostSnapshotPaisa: input.purchasePricePkr,
            status: 'active',
            isLegacy: false,
            notes: 'Opening stock at product creation',
            createdBy: actor.id,
          })
          .returning();

        const totalCostPaisa = Number(BigInt(input.openingQty) * BigInt(input.purchasePricePkr));
        await tx.insert(inventoryMovements).values({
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
        });
      }

      await writeAuditLog(
        {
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

    return { ok: true as const, product: created };
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_PRODUCT',
        error: 'A product with this SKU or barcode already exists',
      };
    }
    throw err;
  }
}

export async function updateProduct(
  actor: { id: number; role: string },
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

  if (
    input.categoryId !== undefined &&
    input.categoryId !== null &&
    input.categoryId !== existing.categoryId
  ) {
    const cat = await db
      .select({ id: categories.id, status: categories.status, isActive: categories.isActive })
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
      .select({ id: suppliers.id, status: suppliers.status })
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
      .where(and(eq(products.normalizedSku, nextNormalizedSku), ne(products.id, id)))
      .limit(1);
    if (dupSku.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SKU',
        error: 'SKU already belongs to another product',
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
      .where(and(eq(products.normalizedBarcode, nextNormalizedBarcode), ne(products.id, id)))
      .limit(1);
    if (dupBarcode.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_BARCODE',
        error: 'Barcode already belongs to another product',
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
        .select({ storageKey: uploadedAssets.storageKey })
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

      const reason = input.priceChangeReason?.trim() || 'Updated by owner';

      if (purchaseChanged) {
        await tx.insert(productPriceHistory).values({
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

      await writeAuditLog(
        {
          userId: actor.id,
          userRole: actor.role,
          action: 'PRODUCT_UPDATED',
          entityType: 'product',
          entityId: id,
          previousValues: existing,
          newValues: prod,
          ipAddress,
        },
        tx
      );

      return prod;
    });

    if (imageChanged && existing.imageStorageKey) {
      await deleteAssetIfUnreferenced(existing.imageStorageKey);
    }

    return { ok: true as const, product: updated };
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_PRODUCT',
        error: 'SKU or barcode already belongs to another product',
      };
    }
    throw err;
  }
}

export async function setProductStatus(
  actor: { id: number; role: string },
  id: number,
  targetStatus: 'active' | 'archived',
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { products } = getRuntimeTables();

  const existingRows = await db.select().from(products).where(eq(products.id, id)).limit(1);
  if (existingRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Product not found' };
  }
  const existing = existingRows[0];

  const updated = await runInRuntimeTransaction(async (tx) => {
    const [prod] = await tx
      .update(products)
      .set({ status: targetStatus, updatedAt: new Date() })
      .where(eq(products.id, id))
      .returning();

    await writeAuditLog(
      {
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

  return { ok: true as const, product: updated };
}

export async function removeProductImage(
  actor: { id: number; role: string },
  id: number,
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { products } = getRuntimeTables();

  const existingRows = await db.select().from(products).where(eq(products.id, id)).limit(1);
  if (existingRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Product not found' };
  }
  const existing = existingRows[0];
  const previousKey = existing.imageStorageKey;

  const updated = await runInRuntimeTransaction(async (tx) => {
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

  if (previousKey) {
    await deleteAssetIfUnreferenced(previousKey);
  }

  return { ok: true as const, product: updated };
}
