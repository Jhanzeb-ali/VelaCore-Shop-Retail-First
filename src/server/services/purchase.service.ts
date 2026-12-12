import { and, desc, eq, gte, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import {
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
  type RuntimeDb,
} from '../../db/runtime.ts';
import { ciLike, sqlCountAllInt } from '../../db/dialect.ts';
import {
  getKarachiDayBounds,
  isBatchExpiredYmd,
  nextSequenceCode,
  todayKarachiYmd,
} from '../format.ts';
import { writeAuditLog } from '../security.ts';
import {
  calculateWeightedAverageCostPaisa,
  lockProductAndBalance,
} from './inventory.service.ts';
import { ensureLegacyStockBatches } from './batch.service.ts';
import {
  postPurchasePaymentJournalInTx,
  postPurchaseReceivedJournalInTx,
} from './accounting.service.ts';
import { triggerProductStockEvaluationsSafe } from './notification-triggers.service.ts';

type TxExecutor = RuntimeDb;

interface PurchaseBatchInput {
  batchNumber: string;
  manufacturingDate?: string | null;
  expiryDate?: string | null;
  quantity: number;
  notes?: string | null;
}

interface PreparedPurchaseItem {
  productId: number;
  productNameSnapshot: string;
  skuSnapshot: string;
  unitSnapshot: string;
  quantity: number;
  purchasePricePaisa: number;
  discountAmountPaisa: number;
  lineTotalPaisa: number;
  batchTrackingEnabled: boolean;
  expiryTrackingEnabled: boolean;
  batches: Array<{
    batchNumber: string;
    manufacturingDate: string | null;
    expiryDate: string | null;
    quantity: number;
    notes: string | null;
  }>;
}

async function preparePurchaseItems(
  tx: TxExecutor,
  itemsInput: Array<{
    productId: number;
    quantity: number;
    purchasePricePkr: number;
    discountAmountPkr: number;
    batches?: PurchaseBatchInput[];
  }>
) {
  const { products } = getRuntimeTables();
  const uniqueIds = Array.from(new Set(itemsInput.map((i) => i.productId)));
  const prodRows = await tx
    .select({
      id: products.id,
      name: products.name,
      sku: products.sku,
      unit: products.unit,
      status: products.status,
      batchTrackingEnabled: products.batchTrackingEnabled,
      expiryTrackingEnabled: products.expiryTrackingEnabled,
    })
    .from(products)
    .where(inArray(products.id, uniqueIds));

  const prodMap = new Map(prodRows.map((p) => [p.id, p]));
  let subtotalBigInt = 0n;
  const prepared: PreparedPurchaseItem[] = [];

  for (const item of itemsInput) {
    const p = prodMap.get(item.productId);
    if (!p) {
      return {
        ok: false as const,
        status: 404,
        code: 'PRODUCT_NOT_FOUND',
        error: `Product #${item.productId} not found`,
      };
    }
    if (p.status !== 'active') {
      return {
        ok: false as const,
        status: 400,
        code: 'ARCHIVED_PRODUCT',
        error: `Product "${p.name}" is archived and cannot be purchased`,
      };
    }

    const grossLine = BigInt(item.quantity) * BigInt(item.purchasePricePkr);
    const itemDiscount = BigInt(item.discountAmountPkr || 0);
    if (itemDiscount > grossLine) {
      return {
        ok: false as const,
        status: 400,
        code: 'INVALID_ITEM_DISCOUNT',
        error: `Item discount for "${p.name}" cannot exceed line subtotal`,
      };
    }
    const lineTotal = grossLine - itemDiscount;
    subtotalBigInt += lineTotal;

    const cleanBatches: PreparedPurchaseItem['batches'] = [];
    if (item.batches && item.batches.length > 0) {
      let batchSum = 0;
      for (const b of item.batches) {
        const bNum = b.batchNumber.trim();
        if (!bNum) {
          return {
            ok: false as const,
            status: 400,
            code: 'INVALID_BATCH_NUMBER',
            error: `Batch number cannot be empty for "${p.name}"`,
          };
        }
        const mfg = b.manufacturingDate || null;
        const exp = b.expiryDate || null;
        if (mfg && exp && exp < mfg) {
          return {
            ok: false as const,
            status: 400,
            code: 'INVALID_BATCH_DATES',
            error: `Expiry date cannot be earlier than manufacturing date for batch ${bNum} of "${p.name}"`,
          };
        }
        batchSum += b.quantity;
        cleanBatches.push({
          batchNumber: bNum,
          manufacturingDate: mfg,
          expiryDate: exp,
          quantity: b.quantity,
          notes: b.notes?.trim() || null,
        });
      }
      if (batchSum !== item.quantity) {
        return {
          ok: false as const,
          status: 400,
          code: 'BATCH_QUANTITY_MISMATCH',
          error: `Batch split quantities (${batchSum}) must equal line quantity (${item.quantity}) for "${p.name}"`,
        };
      }
    }

    prepared.push({
      productId: p.id,
      productNameSnapshot: p.name,
      skuSnapshot: p.sku,
      unitSnapshot: p.unit,
      quantity: item.quantity,
      purchasePricePaisa: item.purchasePricePkr,
      discountAmountPaisa: Number(itemDiscount),
      lineTotalPaisa: Number(lineTotal),
      batchTrackingEnabled: p.batchTrackingEnabled,
      expiryTrackingEnabled: p.expiryTrackingEnabled,
      batches: cleanBatches,
    });
  }

  return {
    ok: true as const,
    subtotalPaisa: Number(subtotalBigInt),
    items: prepared,
  };
}

async function resolveSupplierSnapshot(
  tx: TxExecutor,
  input: {
    supplierId?: number | null;
    supplierName?: string | null;
    supplierPhone?: string | null;
  }
) {
  const { suppliers } = getRuntimeTables();
  if (input.supplierId) {
    const supRows = await tx
      .select()
      .from(suppliers)
      .where(eq(suppliers.id, input.supplierId))
      .limit(1);
    if (supRows.length === 0) {
      return {
        ok: false as const,
        status: 404,
        code: 'SUPPLIER_NOT_FOUND',
        error: 'Selected supplier was not found',
      };
    }
    if (supRows[0].status !== 'active') {
      return {
        ok: false as const,
        status: 400,
        code: 'ARCHIVED_SUPPLIER',
        error: 'Cannot assign a new purchase to an archived supplier',
      };
    }
    return {
      ok: true as const,
      supplierId: supRows[0].id,
      supplierName: supRows[0].name,
      supplierPhone: supRows[0].phone,
    };
  }

  return {
    ok: true as const,
    supplierId: null,
    supplierName: input.supplierName?.trim() || null,
    supplierPhone: input.supplierPhone?.trim() || null,
  };
}

async function applyReceivePurchaseInTx(params: {
  tx: TxExecutor;
  actor: { id: number; role: string };
  purchaseId: number;
  paidAmountPaisa?: number;
  paymentMethod: string;
  paymentReference?: string | null;
  paymentNotes?: string | null;
  receiveIdempotencyKey?: string;
  itemBatches?: Array<{ purchaseItemId: number; batches: PurchaseBatchInput[] }>;
  ipAddress?: string | null;
}) {
  const { tx, actor, purchaseId } = params;
  const {
    inventoryBatches,
    inventoryBalances,
    inventoryMovements,
    productPriceHistory,
    products,
    purchasePayments,
    stockPurchaseBatchAllocations,
    stockPurchaseItems,
    stockPurchases,
  } = getRuntimeTables();

  const lockedPurchaseRows = await tx
    .select()
    .from(stockPurchases)
    .where(eq(stockPurchases.id, purchaseId))
    .limit(1);
  if (lockedPurchaseRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Purchase not found' };
  }

  const pRow = lockedPurchaseRows[0];

  if (
    params.receiveIdempotencyKey &&
    pRow.receiveIdempotencyKey === params.receiveIdempotencyKey
  ) {
    return { ok: true as const, status: 200 as const, purchase: pRow, deduplicated: true };
  }

  if (pRow.purchaseStatus === 'received') {
    return {
      ok: false as const,
      status: 409,
      code: 'ALREADY_RECEIVED',
      error: `Purchase ${pRow.purchaseNumber} has already been received`,
    };
  }

  if (pRow.purchaseStatus === 'cancelled') {
    return {
      ok: false as const,
      status: 400,
      code: 'PURCHASE_CANCELLED',
      error: `Cancelled purchase ${pRow.purchaseNumber} cannot be received`,
    };
  }

  const lineItems = await tx
    .select()
    .from(stockPurchaseItems)
    .where(eq(stockPurchaseItems.purchaseId, purchaseId));

  if (lineItems.length === 0) {
    return {
      ok: false as const,
      status: 400,
      code: 'EMPTY_PURCHASE',
      error: 'Cannot receive a purchase with no line items',
    };
  }

  const grandTotalPaisa = Number(pRow.totalAmountPaisa);
  const initialPaymentPaisa = params.paidAmountPaisa ?? 0;

  if (initialPaymentPaisa > grandTotalPaisa) {
    return {
      ok: false as const,
      status: 400,
      code: 'OVERPAYMENT_NOT_ALLOWED',
      error: 'Paid amount cannot exceed purchase grand total',
    };
  }

  // Apply optional per-item batch overrides supplied at receive time (validate ALL before mutating)
  if (params.itemBatches && params.itemBatches.length > 0) {
    const itemById = new Map(lineItems.map((l) => [l.id, l]));
    for (const override of params.itemBatches) {
      const targetItem = itemById.get(override.purchaseItemId);
      if (!targetItem) {
        return {
          ok: false as const,
          status: 400,
          code: 'INVALID_PURCHASE_ITEM',
          error: `Purchase item #${override.purchaseItemId} does not belong to purchase ${pRow.purchaseNumber}`,
        };
      }
      let sumQty = 0;
      for (const b of override.batches) {
        const mfg = b.manufacturingDate || null;
        const exp = b.expiryDate || null;
        if (mfg && exp && exp < mfg) {
          return {
            ok: false as const,
            status: 400,
            code: 'INVALID_BATCH_DATES',
            error: `Expiry date cannot be earlier than manufacturing date for batch ${b.batchNumber}`,
          };
        }
        sumQty += b.quantity;
      }
      if (sumQty !== targetItem.quantity) {
        return {
          ok: false as const,
          status: 400,
          code: 'BATCH_QUANTITY_MISMATCH',
          error: `Batch quantities (${sumQty}) must equal purchased quantity (${targetItem.quantity}) for "${targetItem.productNameSnapshot || 'item'}"`,
        };
      }
    }

    for (const override of params.itemBatches) {
      const targetItem = itemById.get(override.purchaseItemId)!;
      await tx
        .delete(stockPurchaseBatchAllocations)
        .where(eq(stockPurchaseBatchAllocations.purchaseItemId, targetItem.id));
      for (const b of override.batches) {
        await tx.insert(stockPurchaseBatchAllocations).values({
          purchaseId,
          purchaseItemId: targetItem.id,
          productId: targetItem.productId,
          batchNumber: b.batchNumber.trim(),
          manufacturingDate: b.manufacturingDate || null,
          expiryDate: b.expiryDate || null,
          quantity: b.quantity,
          notes: b.notes?.trim() || null,
        });
      }
    }
  }

  const existingAllocRows = await tx
    .select()
    .from(stockPurchaseBatchAllocations)
    .where(eq(stockPurchaseBatchAllocations.purchaseId, purchaseId));
  const allocsByItemId = new Map<number, typeof existingAllocRows>();
  for (const row of existingAllocRows) {
    const list = allocsByItemId.get(row.purchaseItemId) || [];
    list.push(row);
    allocsByItemId.set(row.purchaseItemId, list);
  }

  // Lock all referenced products in deterministic sorted order to prevent concurrent deadlocks
  const sortedProductIds = Array.from(new Set(lineItems.map((l) => l.productId))).sort(
    (a, b) => a - b
  );
  const trackingRows = await tx
    .select({
      id: products.id,
      batchTrackingEnabled: products.batchTrackingEnabled,
      expiryTrackingEnabled: products.expiryTrackingEnabled,
    })
    .from(products)
    .where(inArray(products.id, sortedProductIds));
  const trackingMap = new Map(trackingRows.map((t) => [t.id, t]));

  // Validate all batch & expiry rules BEFORE mutating inventory
  for (const item of lineItems) {
    const meta = trackingMap.get(item.productId);
    const allocs = allocsByItemId.get(item.id) || [];
    const prodLabel = item.productNameSnapshot || `Product #${item.productId}`;
    if (meta && (meta.batchTrackingEnabled || meta.expiryTrackingEnabled)) {
      if (allocs.length === 0) {
        return {
          ok: false as const,
          status: 400,
          code: 'BATCH_ALLOCATION_REQUIRED',
          error: `Batch information is required to receive "${prodLabel}"`,
        };
      }
    }
    if (allocs.length > 0) {
      const allocSum = allocs.reduce((s, a) => s + a.quantity, 0);
      if (allocSum !== item.quantity) {
        return {
          ok: false as const,
          status: 400,
          code: 'BATCH_QUANTITY_MISMATCH',
          error: `Batch allocation sum (${allocSum}) does not match item quantity (${item.quantity}) for "${prodLabel}"`,
        };
      }
      if (meta?.expiryTrackingEnabled) {
        for (const a of allocs) {
          if (!a.expiryDate) {
            return {
              ok: false as const,
              status: 400,
              code: 'EXPIRY_DATE_REQUIRED',
              error: `Expiry date is required for batch ${a.batchNumber} of "${prodLabel}"`,
            };
          }
        }
      }
    }
  }

  const lockedMap = new Map<
    number,
    NonNullable<Awaited<ReturnType<typeof lockProductAndBalance>>>
  >();
  for (const pid of sortedProductIds) {
    const locked = await lockProductAndBalance(tx, pid);
    if (!locked) {
      return {
        ok: false as const,
        status: 404,
        code: 'PRODUCT_NOT_FOUND',
        error: `Product #${pid} no longer exists`,
      };
    }
    lockedMap.set(pid, locked);
  }

  const now = new Date();
  const todayYmd = todayKarachiYmd();
  const movementsCreated: Array<{ productId: number; previousQty: number; newQty: number; newWacPaisa: number }> = [];

  for (const item of lineItems) {
    const state = lockedMap.get(item.productId)!;
    const previousQty = state.balance.quantityOnHand;
    const existingWac = state.balance.weightedAverageCostPaisa;
    const newQty = previousQty + item.quantity;

    // Effective cost of received batch = lineTotalPaisa (which is quantity * unitCost - itemDiscount)
    const receivedBatchCostPaisa = item.lineTotalPaisa;
    const effectiveUnitCostPaisa = Number(
      (BigInt(receivedBatchCostPaisa) + BigInt(item.quantity) / 2n) / BigInt(item.quantity)
    );

    const newWacPaisa = calculateWeightedAverageCostPaisa(
      previousQty,
      existingWac,
      item.quantity,
      receivedBatchCostPaisa
    );

    // Keep state updated in case the same product appears on multiple rows in one purchase
    state.balance.quantityOnHand = newQty;
    state.balance.weightedAverageCostPaisa = newWacPaisa;

    await tx
      .update(products)
      .set({
        currentQty: newQty,
        purchasePricePaisa: item.purchasePricePaisa,
        updatedAt: now,
      })
      .where(eq(products.id, item.productId));

    await tx
      .update(inventoryBalances)
      .set({
        quantityOnHand: newQty,
        weightedAverageCostPaisa: newWacPaisa,
        updatedAt: now,
      })
      .where(eq(inventoryBalances.productId, item.productId));

    let itemAllocs = allocsByItemId.get(item.id) || [];
    if (itemAllocs.length === 0) {
      const [autoAlloc] = await tx
        .insert(stockPurchaseBatchAllocations)
        .values({
          purchaseId,
          purchaseItemId: item.id,
          productId: item.productId,
          batchNumber: `PUR-${pRow.purchaseNumber}-${item.id}`,
          manufacturingDate: null,
          expiryDate: null,
          quantity: item.quantity,
          notes: 'Auto-assigned default batch on receipt',
        })
        .returning();
      itemAllocs = [autoAlloc];
    }

    let runningQty = previousQty;
    let allocatedCostSum = 0;

    for (let idx = 0; idx < itemAllocs.length; idx++) {
      const alloc = itemAllocs[idx];
      const allocExpired = isBatchExpiredYmd(alloc.expiryDate, todayYmd);
      const [createdBatch] = await tx
        .insert(inventoryBatches)
        .values({
          batchNumber: alloc.batchNumber,
          productId: item.productId,
          purchaseId,
          purchaseItemId: item.id,
          supplierId: pRow.supplierId ? Number(pRow.supplierId) : null,
          manufacturingDate: alloc.manufacturingDate || null,
          expiryDate: alloc.expiryDate || null,
          receivedDate: now,
          initialQuantity: alloc.quantity,
          remainingQuantity: alloc.quantity,
          unitCostSnapshotPaisa: effectiveUnitCostPaisa,
          status: allocExpired ? 'expired' : 'active',
          isLegacy: false,
          notes: alloc.notes || `Purchase ${pRow.purchaseNumber}`,
          createdBy: actor.id,
        })
        .returning();

      await tx
        .update(stockPurchaseBatchAllocations)
        .set({ batchId: createdBatch.id })
        .where(eq(stockPurchaseBatchAllocations.id, alloc.id));

      const sliceCostPaisa =
        idx === itemAllocs.length - 1
          ? receivedBatchCostPaisa - allocatedCostSum
          : Number((BigInt(receivedBatchCostPaisa) * BigInt(alloc.quantity)) / BigInt(item.quantity));
      allocatedCostSum += sliceCostPaisa;

      const sliceNextQty = runningQty + alloc.quantity;
      await tx.insert(inventoryMovements).values({
        productId: item.productId,
        batchId: createdBatch.id,
        batchNumberSnapshot: createdBatch.batchNumber,
        movementType: 'purchase',
        quantityChange: alloc.quantity,
        previousQty: runningQty,
        newQty: sliceNextQty,
        unitCostSnapshotPaisa: effectiveUnitCostPaisa,
        totalCostPaisa: sliceCostPaisa,
        referenceType: 'stock_purchase',
        referenceId: purchaseId,
        reason: `Purchase received: ${pRow.purchaseNumber}${
          pRow.supplierName ? ` (${pRow.supplierName})` : ''
        } — Batch ${createdBatch.batchNumber}`,
        userId: actor.id,
      });
      runningQty = sliceNextQty;
    }

    if (item.purchasePricePaisa !== state.product.purchasePricePaisa) {
      await tx.insert(productPriceHistory).values({
        productId: item.productId,
        priceType: 'purchase',
        previousPricePaisa: state.product.purchasePricePaisa,
        newPricePaisa: item.purchasePricePaisa,
        previousPurchasePricePaisa: state.product.purchasePricePaisa,
        newPurchasePricePaisa: item.purchasePricePaisa,
        previousSellingPricePaisa: state.product.sellingPricePaisa,
        newSellingPricePaisa: state.product.sellingPricePaisa,
        changedBy: actor.id,
        reason: `Purchase received: ${pRow.purchaseNumber}`,
      });
      state.product.purchasePricePaisa = item.purchasePricePaisa;
    }

    movementsCreated.push({
      productId: item.productId,
      previousQty,
      newQty,
      newWacPaisa,
    });
  }

  let totalPaidPaisa = Number(pRow.paidAmountPaisa);
  let initialPurchasePay = null;
  if (initialPaymentPaisa > 0) {
    const payNum = await nextSequenceCode(tx, 'PPAY', 'purchase_payments', 'payment_number');
    const [ppRow] = await tx
      .insert(purchasePayments)
      .values({
        paymentNumber: payNum,
        purchaseId,
        amountPaisa: initialPaymentPaisa,
        entryType: 'payment',
        paymentMethod: params.paymentMethod || 'cash',
        referenceNumber: params.paymentReference?.trim() || null,
        notes: params.paymentNotes?.trim() || `Initial payment on receipt of ${pRow.purchaseNumber}`,
        paidAt: now,
        recordedBy: actor.id,
      })
      .returning();
    initialPurchasePay = ppRow;
    totalPaidPaisa += initialPaymentPaisa;
  }

  const nextPaymentStatus =
    totalPaidPaisa >= grandTotalPaisa ? 'paid' : totalPaidPaisa > 0 ? 'partial' : 'unpaid';

  const [updatedPurchase] = await tx
    .update(stockPurchases)
    .set({
      purchaseStatus: 'received',
      paidAmountPaisa: totalPaidPaisa,
      paymentStatus: nextPaymentStatus,
      receivedBy: actor.id,
      receivedAt: now,
      receiveIdempotencyKey: params.receiveIdempotencyKey || pRow.receiveIdempotencyKey,
      updatedAt: now,
    })
    .where(eq(stockPurchases.id, purchaseId))
    .returning();

  await postPurchaseReceivedJournalInTx(tx, {
    purchaseId,
    purchaseNumber: pRow.purchaseNumber,
    supplierName: pRow.supplierName,
    totalAmountPaisa: grandTotalPaisa,
    receivedAt: now,
    createdBy: actor.id,
  });

  if (initialPurchasePay) {
    await postPurchasePaymentJournalInTx(tx, {
      purchasePaymentId: initialPurchasePay.id,
      paymentNumber: initialPurchasePay.paymentNumber,
      purchaseNumber: pRow.purchaseNumber,
      entryType: initialPurchasePay.entryType,
      signedAmountPaisa: initialPurchasePay.amountPaisa,
      paymentMethod: initialPurchasePay.paymentMethod,
      paidAt: initialPurchasePay.paidAt,
      createdBy: actor.id,
    });
  }

  await writeAuditLog(
    {
      userId: actor.id,
      userRole: actor.role,
      action: 'PURCHASE_RECEIVED',
      entityType: 'stock_purchase',
      entityId: purchaseId,
      previousValues: { purchaseStatus: 'draft', paymentStatus: pRow.paymentStatus },
      newValues: {
        purchaseNumber: pRow.purchaseNumber,
        purchaseStatus: 'received',
        paidAmountPaisa: totalPaidPaisa,
        paymentStatus: nextPaymentStatus,
        movementsCreated,
      },
      ipAddress: params.ipAddress,
    },
    tx
  );

  return {
    ok: true as const,
    status: 200 as const,
    purchase: updatedPurchase,
    deduplicated: false,
    _receivedProductIds: movementsCreated.map((m) => m.productId),
  };
}

export async function listPurchases(params: {
  q?: string;
  purchaseStatus: 'all' | 'draft' | 'received' | 'cancelled';
  paymentStatus: 'all' | 'unpaid' | 'partial' | 'paid';
  supplierId?: number;
  start?: string;
  end?: string;
  page: number;
  pageSize: number;
}) {
  const db = getRuntimeDb();
  const { products, stockPurchaseItems, stockPurchases, users } = getRuntimeTables();

  const conditions: SQL[] = [];

  if (params.purchaseStatus !== 'all') {
    conditions.push(eq(stockPurchases.purchaseStatus, params.purchaseStatus));
  }
  if (params.paymentStatus !== 'all') {
    conditions.push(eq(stockPurchases.paymentStatus, params.paymentStatus));
  }
  if (params.supplierId) {
    conditions.push(eq(stockPurchases.supplierId, params.supplierId));
  }
  if (params.start && /^\d{4}-\d{2}-\d{2}$/.test(params.start)) {
    conditions.push(gte(stockPurchases.purchaseDate, getKarachiDayBounds(params.start).start));
  }
  if (params.end && /^\d{4}-\d{2}-\d{2}$/.test(params.end)) {
    conditions.push(lte(stockPurchases.purchaseDate, getKarachiDayBounds(params.end).end));
  }
  if (params.q && params.q.trim()) {
    const pattern = `%${params.q.trim()}%`;
    conditions.push(
      or(
        ciLike(stockPurchases.purchaseNumber, pattern),
        ciLike(stockPurchases.supplierName, pattern),
        ciLike(stockPurchases.supplierInvoiceNumber, pattern)
      )!
    );
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
  const offset = (params.page - 1) * params.pageSize;

  const [countRes, rows] = await Promise.all([
    db
      .select({ total: sqlCountAllInt() })
      .from(stockPurchases)
      .where(whereClause),
    db
      .select({
        id: stockPurchases.id,
        purchaseNumber: stockPurchases.purchaseNumber,
        supplierId: stockPurchases.supplierId,
        supplierName: stockPurchases.supplierName,
        supplierPhone: stockPurchases.supplierPhone,
        supplierInvoiceNumber: stockPurchases.supplierInvoiceNumber,
        purchaseDate: stockPurchases.purchaseDate,
        subtotalPaisa: stockPurchases.subtotalPaisa,
        discountAmountPaisa: stockPurchases.discountAmountPaisa,
        additionalExpensesPaisa: stockPurchases.additionalExpensesPaisa,
        totalAmountPaisa: stockPurchases.totalAmountPaisa,
        paidAmountPaisa: stockPurchases.paidAmountPaisa,
        paymentStatus: stockPurchases.paymentStatus,
        purchaseStatus: stockPurchases.purchaseStatus,
        notes: stockPurchases.notes,
        createdByName: users.fullName,
        receivedAt: stockPurchases.receivedAt,
        createdAt: stockPurchases.createdAt,
      })
      .from(stockPurchases)
      .leftJoin(users, eq(stockPurchases.createdBy, users.id))
      .where(whereClause)
      .orderBy(desc(stockPurchases.purchaseDate), desc(stockPurchases.id))
      .limit(params.pageSize)
      .offset(offset),
  ]);

  const total = countRes[0]?.total ?? 0;
  if (rows.length === 0) {
    return {
      purchases: [],
      pagination: {
        total,
        page: params.page,
        pageSize: params.pageSize,
        totalPages: Math.max(1, Math.ceil(total / params.pageSize)),
      },
    };
  }

  const purchaseIds = rows.map((r) => r.id);
  const items = await db
    .select({
      id: stockPurchaseItems.id,
      purchaseId: stockPurchaseItems.purchaseId,
      productId: stockPurchaseItems.productId,
      productName: sql<string>`coalesce(${stockPurchaseItems.productNameSnapshot}, ${products.name})`,
      sku: sql<string>`coalesce(${stockPurchaseItems.skuSnapshot}, ${products.sku})`,
      unit: sql<string>`coalesce(${stockPurchaseItems.unitSnapshot}, ${products.unit})`,
      quantity: stockPurchaseItems.quantity,
      purchasePricePaisa: stockPurchaseItems.purchasePricePaisa,
      discountAmountPaisa: stockPurchaseItems.discountAmountPaisa,
      lineTotalPaisa: stockPurchaseItems.lineTotalPaisa,
    })
    .from(stockPurchaseItems)
    .leftJoin(products, eq(stockPurchaseItems.productId, products.id))
    .where(inArray(stockPurchaseItems.purchaseId, purchaseIds));

  const itemsMap = new Map<number, typeof items>();
  for (const item of items) {
    const list = itemsMap.get(item.purchaseId) || [];
    list.push(item);
    itemsMap.set(item.purchaseId, list);
  }

  return {
    purchases: rows.map((p) => ({
      ...p,
      amountDuePaisa: Math.max(0, p.totalAmountPaisa - p.paidAmountPaisa),
      items: itemsMap.get(p.id) || [],
    })),
    pagination: {
      total,
      page: params.page,
      pageSize: params.pageSize,
      totalPages: Math.max(1, Math.ceil(total / params.pageSize)),
    },
  };
}

export async function getPurchaseById(id: number) {
  const db = getRuntimeDb();
  const {
    products,
    purchasePayments,
    stockPurchaseBatchAllocations,
    stockPurchaseItems,
    stockPurchases,
    suppliers,
    users,
  } = getRuntimeTables();

  const rows = await db
    .select()
    .from(stockPurchases)
    .where(eq(stockPurchases.id, id))
    .limit(1);

  if (rows.length === 0) return null;
  const purchase = rows[0];

  const [items, batchAllocs, paymentRows, userRows, supplierRows] = await Promise.all([
    db
      .select({
        id: stockPurchaseItems.id,
        purchaseId: stockPurchaseItems.purchaseId,
        productId: stockPurchaseItems.productId,
        productName: sql<string>`coalesce(${stockPurchaseItems.productNameSnapshot}, ${products.name})`,
        sku: sql<string>`coalesce(${stockPurchaseItems.skuSnapshot}, ${products.sku})`,
        unit: sql<string>`coalesce(${stockPurchaseItems.unitSnapshot}, ${products.unit})`,
        batchTrackingEnabled: products.batchTrackingEnabled,
        expiryTrackingEnabled: products.expiryTrackingEnabled,
        quantity: stockPurchaseItems.quantity,
        purchasePricePaisa: stockPurchaseItems.purchasePricePaisa,
        discountAmountPaisa: stockPurchaseItems.discountAmountPaisa,
        lineTotalPaisa: stockPurchaseItems.lineTotalPaisa,
      })
      .from(stockPurchaseItems)
      .leftJoin(products, eq(stockPurchaseItems.productId, products.id))
      .where(eq(stockPurchaseItems.purchaseId, id)),
    db
      .select()
      .from(stockPurchaseBatchAllocations)
      .where(eq(stockPurchaseBatchAllocations.purchaseId, id)),
    db
      .select({
        id: purchasePayments.id,
        paymentNumber: purchasePayments.paymentNumber,
        purchaseId: purchasePayments.purchaseId,
        amountPaisa: purchasePayments.amountPaisa,
        entryType: purchasePayments.entryType,
        paymentMethod: purchasePayments.paymentMethod,
        referenceNumber: purchasePayments.referenceNumber,
        notes: purchasePayments.notes,
        paidAt: purchasePayments.paidAt,
        recordedBy: purchasePayments.recordedBy,
        recordedByName: users.fullName,
        createdAt: purchasePayments.createdAt,
      })
      .from(purchasePayments)
      .leftJoin(users, eq(purchasePayments.recordedBy, users.id))
      .where(eq(purchasePayments.purchaseId, id))
      .orderBy(desc(purchasePayments.paidAt), desc(purchasePayments.id)),
    db.select({ id: users.id, fullName: users.fullName }).from(users),
    purchase.supplierId
      ? db.select().from(suppliers).where(eq(suppliers.id, purchase.supplierId)).limit(1)
      : Promise.resolve([]),
  ]);

  const userNameMap = new Map(userRows.map((u) => [u.id, u.fullName]));
  const batchesByItem = new Map<number, typeof batchAllocs>();
  for (const alloc of batchAllocs) {
    const list = batchesByItem.get(alloc.purchaseItemId) || [];
    list.push(alloc);
    batchesByItem.set(alloc.purchaseItemId, list);
  }

  return {
    purchase: {
      ...purchase,
      amountDuePaisa: Math.max(0, purchase.totalAmountPaisa - purchase.paidAmountPaisa),
      createdByName: userNameMap.get(purchase.createdBy) || 'Owner',
      receivedByName: purchase.receivedBy ? userNameMap.get(purchase.receivedBy) || 'Owner' : null,
      cancelledByName: purchase.cancelledBy
        ? userNameMap.get(purchase.cancelledBy) || 'Owner'
        : null,
      supplier: supplierRows[0] || null,
    },
    items: items.map((item) => ({
      ...item,
      batches: batchesByItem.get(item.id) || [],
    })),
    payments: paymentRows,
  };
}

export async function createPurchase(
  actor: { id: number; role: string },
  input: {
    supplierId?: number | null;
    supplierName?: string | null;
    supplierPhone?: string | null;
    supplierInvoiceNumber?: string | null;
    purchaseDate?: string | null;
    discountAmountPkr: number;
    additionalExpensesPkr: number;
    paidAmountPkr?: number;
    paymentMethod: string;
    paymentReference?: string | null;
    notes?: string | null;
    receiveImmediately: boolean;
    idempotencyKey?: string;
    items: Array<{
      productId: number;
      quantity: number;
      purchasePricePkr: number;
      discountAmountPkr: number;
      batches?: PurchaseBatchInput[];
    }>;
  },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { stockPurchaseBatchAllocations, stockPurchaseItems, stockPurchases } = getRuntimeTables();

  if (input.idempotencyKey) {
    const existing = await db
      .select()
      .from(stockPurchases)
      .where(eq(stockPurchases.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (existing.length > 0) {
      return {
        ok: true as const,
        status: 200 as const,
        purchase: existing[0],
        deduplicated: true,
      };
    }
  }

  let purchaseDate = new Date();
  if (input.purchaseDate) {
    const d = new Date(input.purchaseDate);
    if (Number.isNaN(d.getTime())) {
      return {
        ok: false as const,
        status: 400,
        code: 'INVALID_DATE',
        error: 'Invalid purchase date',
      };
    }
    purchaseDate = d;
  }

  await ensureLegacyStockBatches();

  try {
    const txRes = await runInRuntimeTransaction(async (tx) => {
      if (input.idempotencyKey) {
        const existingTx = await tx
          .select()
          .from(stockPurchases)
          .where(eq(stockPurchases.idempotencyKey, input.idempotencyKey))
          .limit(1);
        if (existingTx.length > 0) {
          return {
            ok: true as const,
            status: 200 as const,
            purchase: existingTx[0],
            deduplicated: true,
          };
        }
      }

      const supRes = await resolveSupplierSnapshot(tx, input);
      if (!supRes.ok) return supRes;

      const prep = await preparePurchaseItems(tx, input.items);
      if (!prep.ok) return prep;

      const discountAmountPaisa = input.discountAmountPkr || 0;
      const additionalExpensesPaisa = input.additionalExpensesPkr || 0;

      if (discountAmountPaisa > prep.subtotalPaisa) {
        return {
          ok: false as const,
          status: 400,
          code: 'INVALID_DISCOUNT',
          error: 'Purchase discount cannot exceed subtotal',
        };
      }

      const grandTotalPaisa = Number(
        BigInt(prep.subtotalPaisa) - BigInt(discountAmountPaisa) + BigInt(additionalExpensesPaisa)
      );

      if (input.paidAmountPkr !== undefined && input.paidAmountPkr > grandTotalPaisa) {
        return {
          ok: false as const,
          status: 400,
          code: 'OVERPAYMENT_NOT_ALLOWED',
          error: 'Paid amount cannot exceed purchase grand total',
        };
      }

      const purchaseNumber = await nextSequenceCode(tx, 'PUR', 'stock_purchases', 'purchase_number');

      const [createdPurchase] = await tx
        .insert(stockPurchases)
        .values({
          purchaseNumber,
          supplierId: supRes.supplierId,
          supplierName: supRes.supplierName,
          supplierPhone: supRes.supplierPhone,
          supplierInvoiceNumber: input.supplierInvoiceNumber?.trim() || null,
          purchaseDate,
          subtotalPaisa: prep.subtotalPaisa,
          discountAmountPaisa,
          additionalExpensesPaisa,
          totalAmountPaisa: grandTotalPaisa,
          paidAmountPaisa: 0,
          paymentStatus: 'unpaid',
          purchaseStatus: 'draft',
          notes: input.notes?.trim() || null,
          idempotencyKey: input.idempotencyKey || null,
          createdBy: actor.id,
        })
        .returning();

      for (const item of prep.items) {
        const [insertedItem] = await tx
          .insert(stockPurchaseItems)
          .values({
            purchaseId: createdPurchase.id,
            productId: item.productId,
            productNameSnapshot: item.productNameSnapshot,
            skuSnapshot: item.skuSnapshot,
            unitSnapshot: item.unitSnapshot,
            quantity: item.quantity,
            purchasePricePaisa: item.purchasePricePaisa,
            discountAmountPaisa: item.discountAmountPaisa,
            lineTotalPaisa: item.lineTotalPaisa,
          })
          .returning();

        for (const batch of item.batches) {
          await tx.insert(stockPurchaseBatchAllocations).values({
            purchaseId: createdPurchase.id,
            purchaseItemId: insertedItem.id,
            productId: item.productId,
            batchNumber: batch.batchNumber,
            manufacturingDate: batch.manufacturingDate,
            expiryDate: batch.expiryDate,
            quantity: batch.quantity,
            notes: batch.notes,
          });
        }
      }

      await writeAuditLog(
        {
          userId: actor.id,
          userRole: actor.role,
          action: 'PURCHASE_CREATED',
          entityType: 'stock_purchase',
          entityId: createdPurchase.id,
          newValues: {
            purchaseNumber,
            supplierId: supRes.supplierId,
            supplierName: supRes.supplierName,
            purchaseStatus: 'draft',
            totalAmountPaisa: grandTotalPaisa,
            itemCount: prep.items.length,
          },
          ipAddress,
        },
        tx
      );

      if (input.receiveImmediately) {
        const receiveRes = await applyReceivePurchaseInTx({
          tx,
          actor,
          purchaseId: createdPurchase.id,
          paidAmountPaisa: input.paidAmountPkr,
          paymentMethod: input.paymentMethod,
          paymentReference: input.paymentReference,
          ipAddress,
        });
        if (!receiveRes.ok) {
          throw new Error(
            `__PURCHASE_RECEIVE_FAIL__:${receiveRes.status}:${receiveRes.code}:${receiveRes.error}`
          );
        }
        return {
          ok: true as const,
          status: 201 as const,
          purchase: receiveRes.purchase,
          deduplicated: false,
          _receivedProductIds: receiveRes._receivedProductIds,
        };
      }

      return {
        ok: true as const,
        status: 201 as const,
        purchase: createdPurchase,
        deduplicated: false,
        _receivedProductIds: [] as number[],
      };
    });

    if (
      txRes.ok &&
      !txRes.deduplicated &&
      '_receivedProductIds' in txRes &&
      Array.isArray(txRes._receivedProductIds) &&
      txRes._receivedProductIds.length > 0
    ) {
      await triggerProductStockEvaluationsSafe(txRes._receivedProductIds);
      return {
        ok: true as const,
        status: txRes.status,
        purchase: txRes.purchase,
        deduplicated: false,
      };
    }
    return txRes;
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('__PURCHASE_RECEIVE_FAIL__:')) {
      const rest = err.message.slice('__PURCHASE_RECEIVE_FAIL__:'.length);
      const firstColon = rest.indexOf(':');
      const secondColon = rest.indexOf(':', firstColon + 1);
      const status = Number(rest.slice(0, firstColon)) || 400;
      const code = rest.slice(firstColon + 1, secondColon) || 'PURCHASE_ERROR';
      const error = rest.slice(secondColon + 1) || 'Failed to receive purchase';
      return { ok: false as const, status, code, error };
    }
    throw err;
  }
}

export async function updateDraftPurchase(
  actor: { id: number; role: string },
  id: number,
  input: {
    supplierId?: number | null;
    supplierName?: string | null;
    supplierPhone?: string | null;
    supplierInvoiceNumber?: string | null;
    purchaseDate?: string | null;
    discountAmountPkr?: number;
    additionalExpensesPkr?: number;
    notes?: string | null;
    items?: Array<{
      productId: number;
      quantity: number;
      purchasePricePkr: number;
      discountAmountPkr: number;
      batches?: PurchaseBatchInput[];
    }>;
  },
  ipAddress?: string | null
) {
  const { stockPurchaseBatchAllocations, stockPurchaseItems, stockPurchases } = getRuntimeTables();

  return runInRuntimeTransaction(async (tx) => {
    const existingRows = await tx
      .select()
      .from(stockPurchases)
      .where(eq(stockPurchases.id, id))
      .limit(1);
    if (existingRows.length === 0) {
      return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Purchase not found' };
    }

    const existing = existingRows[0];

    if (existing.purchaseStatus !== 'draft') {
      return {
        ok: false as const,
        status: 409,
        code: 'PURCHASE_LOCKED',
        error: `Cannot edit a ${existing.purchaseStatus} purchase. Received or cancelled purchases cannot be silently modified.`,
      };
    }

    let nextSupplierId = existing.supplierId;
    let nextSupplierName = existing.supplierName;
    let nextSupplierPhone = existing.supplierPhone;
    if (
      input.supplierId !== undefined ||
      input.supplierName !== undefined ||
      input.supplierPhone !== undefined
    ) {
      const supRes = await resolveSupplierSnapshot(tx, {
        supplierId: input.supplierId !== undefined ? input.supplierId : existing.supplierId,
        supplierName:
          input.supplierName !== undefined ? input.supplierName : existing.supplierName,
        supplierPhone:
          input.supplierPhone !== undefined ? input.supplierPhone : existing.supplierPhone,
      });
      if (!supRes.ok) return supRes;
      nextSupplierId = supRes.supplierId;
      nextSupplierName = supRes.supplierName;
      nextSupplierPhone = supRes.supplierPhone;
    }

    let nextSubtotalPaisa = existing.subtotalPaisa;
    if (input.items) {
      const prep = await preparePurchaseItems(tx, input.items);
      if (!prep.ok) return prep;
      nextSubtotalPaisa = prep.subtotalPaisa;

      await tx
        .delete(stockPurchaseBatchAllocations)
        .where(eq(stockPurchaseBatchAllocations.purchaseId, id));
      await tx.delete(stockPurchaseItems).where(eq(stockPurchaseItems.purchaseId, id));
      for (const item of prep.items) {
        const [insertedItem] = await tx
          .insert(stockPurchaseItems)
          .values({
            purchaseId: id,
            productId: item.productId,
            productNameSnapshot: item.productNameSnapshot,
            skuSnapshot: item.skuSnapshot,
            unitSnapshot: item.unitSnapshot,
            quantity: item.quantity,
            purchasePricePaisa: item.purchasePricePaisa,
            discountAmountPaisa: item.discountAmountPaisa,
            lineTotalPaisa: item.lineTotalPaisa,
          })
          .returning();

        for (const batch of item.batches) {
          await tx.insert(stockPurchaseBatchAllocations).values({
            purchaseId: id,
            purchaseItemId: insertedItem.id,
            productId: item.productId,
            batchNumber: batch.batchNumber,
            manufacturingDate: batch.manufacturingDate,
            expiryDate: batch.expiryDate,
            quantity: batch.quantity,
            notes: batch.notes,
          });
        }
      }
    }

    const nextDiscount =
      input.discountAmountPkr !== undefined
        ? input.discountAmountPkr
        : existing.discountAmountPaisa;
    const nextCharges =
      input.additionalExpensesPkr !== undefined
        ? input.additionalExpensesPkr
        : existing.additionalExpensesPaisa;

    if (nextDiscount > nextSubtotalPaisa) {
      return {
        ok: false as const,
        status: 400,
        code: 'INVALID_DISCOUNT',
        error: 'Purchase discount cannot exceed subtotal',
      };
    }

    const nextGrandTotal = Number(
      BigInt(nextSubtotalPaisa) - BigInt(nextDiscount) + BigInt(nextCharges)
    );

    let nextDate = existing.purchaseDate;
    if (input.purchaseDate) {
      const d = new Date(input.purchaseDate);
      if (Number.isNaN(d.getTime())) {
        return { ok: false as const, status: 400, code: 'INVALID_DATE', error: 'Invalid purchase date' };
      }
      nextDate = d;
    }

    const [updated] = await tx
      .update(stockPurchases)
      .set({
        supplierId: nextSupplierId,
        supplierName: nextSupplierName,
        supplierPhone: nextSupplierPhone,
        supplierInvoiceNumber:
          input.supplierInvoiceNumber !== undefined
            ? input.supplierInvoiceNumber?.trim() || null
            : existing.supplierInvoiceNumber,
        purchaseDate: nextDate,
        subtotalPaisa: nextSubtotalPaisa,
        discountAmountPaisa: nextDiscount,
        additionalExpensesPaisa: nextCharges,
        totalAmountPaisa: nextGrandTotal,
        notes: input.notes !== undefined ? input.notes?.trim() || null : existing.notes,
        updatedAt: new Date(),
      })
      .where(eq(stockPurchases.id, id))
      .returning();

    await writeAuditLog(
      {
        userId: actor.id,
        userRole: actor.role,
        action: 'PURCHASE_UPDATED',
        entityType: 'stock_purchase',
        entityId: id,
        previousValues: {
          subtotalPaisa: existing.subtotalPaisa,
          totalAmountPaisa: existing.totalAmountPaisa,
          supplierName: existing.supplierName,
        },
        newValues: {
          subtotalPaisa: updated.subtotalPaisa,
          totalAmountPaisa: updated.totalAmountPaisa,
          supplierName: updated.supplierName,
        },
        ipAddress,
      },
      tx
    );

    return { ok: true as const, purchase: updated };
  });
}

export async function receivePurchase(
  actor: { id: number; role: string },
  id: number,
  input: {
    paidAmountPkr?: number;
    paymentMethod: string;
    paymentReference?: string | null;
    paymentNotes?: string | null;
    idempotencyKey?: string;
    itemBatches?: Array<{ purchaseItemId: number; batches: PurchaseBatchInput[] }>;
  },
  ipAddress?: string | null
) {
  await ensureLegacyStockBatches();
  const txRes = await runInRuntimeTransaction((tx) =>
    applyReceivePurchaseInTx({
      tx,
      actor,
      purchaseId: id,
      paidAmountPaisa: input.paidAmountPkr,
      paymentMethod: input.paymentMethod,
      paymentReference: input.paymentReference,
      paymentNotes: input.paymentNotes,
      receiveIdempotencyKey: input.idempotencyKey,
      itemBatches: input.itemBatches,
      ipAddress,
    })
  );

  if (
    txRes.ok &&
    !txRes.deduplicated &&
    '_receivedProductIds' in txRes &&
    Array.isArray(txRes._receivedProductIds) &&
    txRes._receivedProductIds.length > 0
  ) {
    await triggerProductStockEvaluationsSafe(txRes._receivedProductIds);
    return {
      ok: true as const,
      status: txRes.status,
      purchase: txRes.purchase,
      deduplicated: false,
    };
  }
  return txRes;
}

export async function cancelPurchase(
  actor: { id: number; role: string },
  id: number,
  reason?: string | null,
  ipAddress?: string | null
) {
  const { stockPurchases } = getRuntimeTables();

  return runInRuntimeTransaction(async (tx) => {
    const lockedRows = await tx
      .select({
        id: stockPurchases.id,
        purchaseNumber: stockPurchases.purchaseNumber,
        purchaseStatus: stockPurchases.purchaseStatus,
      })
      .from(stockPurchases)
      .where(eq(stockPurchases.id, id))
      .limit(1);
    if (lockedRows.length === 0) {
      return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Purchase not found' };
    }
    const row = lockedRows[0];

    if (row.purchaseStatus === 'received') {
      return {
        ok: false as const,
        status: 409,
        code: 'CANNOT_CANCEL_RECEIVED',
        error: 'A received purchase cannot be cancelled directly because stock has already entered inventory.',
      };
    }

    if (row.purchaseStatus === 'cancelled') {
      return {
        ok: false as const,
        status: 409,
        code: 'ALREADY_CANCELLED',
        error: 'Purchase is already cancelled',
      };
    }

    const now = new Date();
    const [updated] = await tx
      .update(stockPurchases)
      .set({
        purchaseStatus: 'cancelled',
        cancelledBy: actor.id,
        cancelledAt: now,
        cancelReason: reason?.trim() || 'Cancelled by owner',
        updatedAt: now,
      })
      .where(eq(stockPurchases.id, id))
      .returning();

    await writeAuditLog(
      {
        userId: actor.id,
        userRole: actor.role,
        action: 'PURCHASE_CANCELLED',
        entityType: 'stock_purchase',
        entityId: id,
        previousValues: { purchaseStatus: 'draft' },
        newValues: {
          purchaseNumber: row.purchaseNumber,
          purchaseStatus: 'cancelled',
          cancelReason: updated.cancelReason,
        },
        ipAddress,
      },
      tx
    );

    return { ok: true as const, purchase: updated };
  });
}

export async function listPurchasePayments(purchaseId: number) {
  const db = getRuntimeDb();
  const { purchasePayments, stockPurchases, users } = getRuntimeTables();

  const existing = await db
    .select({ id: stockPurchases.id })
    .from(stockPurchases)
    .where(eq(stockPurchases.id, purchaseId))
    .limit(1);
  if (existing.length === 0) return null;

  return db
    .select({
      id: purchasePayments.id,
      paymentNumber: purchasePayments.paymentNumber,
      purchaseId: purchasePayments.purchaseId,
      amountPaisa: purchasePayments.amountPaisa,
      entryType: purchasePayments.entryType,
      paymentMethod: purchasePayments.paymentMethod,
      referenceNumber: purchasePayments.referenceNumber,
      notes: purchasePayments.notes,
      paidAt: purchasePayments.paidAt,
      recordedBy: purchasePayments.recordedBy,
      recordedByName: users.fullName,
      createdAt: purchasePayments.createdAt,
    })
    .from(purchasePayments)
    .leftJoin(users, eq(purchasePayments.recordedBy, users.id))
    .where(eq(purchasePayments.purchaseId, purchaseId))
    .orderBy(desc(purchasePayments.paidAt), desc(purchasePayments.id));
}

export async function recordPurchasePayment(
  actor: { id: number; role: string },
  purchaseId: number,
  input: {
    amountPkr: number; // already paisa
    entryType: 'payment' | 'reversal' | 'adjustment';
    paymentMethod: string;
    referenceNumber?: string | null;
    notes?: string | null;
    paidAt?: string | null;
    idempotencyKey?: string;
  },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { purchasePayments, stockPurchases } = getRuntimeTables();

  if (input.amountPkr <= 0) {
    return {
      ok: false as const,
      status: 400,
      code: 'INVALID_PAYMENT_AMOUNT',
      error: 'Payment amount must be greater than zero',
    };
  }

  if (input.idempotencyKey) {
    const existing = await db
      .select()
      .from(purchasePayments)
      .where(eq(purchasePayments.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (existing.length > 0) {
      const [purchase] = await db
        .select()
        .from(stockPurchases)
        .where(eq(stockPurchases.id, existing[0].purchaseId))
        .limit(1);
      return {
        ok: true as const,
        status: 200 as const,
        payment: existing[0],
        purchase,
        deduplicated: true,
      };
    }
  }

  let paidAt = new Date();
  if (input.paidAt) {
    const d = new Date(input.paidAt);
    if (Number.isNaN(d.getTime())) {
      return {
        ok: false as const,
        status: 400,
        code: 'INVALID_DATE',
        error: 'Invalid payment date',
      };
    }
    paidAt = d;
  }

  return runInRuntimeTransaction(async (tx) => {
    if (input.idempotencyKey) {
      const existingTx = await tx
        .select()
        .from(purchasePayments)
        .where(eq(purchasePayments.idempotencyKey, input.idempotencyKey))
        .limit(1);
      if (existingTx.length > 0) {
        const [purchase] = await tx
          .select()
          .from(stockPurchases)
          .where(eq(stockPurchases.id, existingTx[0].purchaseId))
          .limit(1);
        return {
          ok: true as const,
          status: 200 as const,
          payment: existingTx[0],
          purchase,
          deduplicated: true,
        };
      }
    }

    const lockedRows = await tx
      .select({
        id: stockPurchases.id,
        purchaseNumber: stockPurchases.purchaseNumber,
        totalAmountPaisa: stockPurchases.totalAmountPaisa,
        paidAmountPaisa: stockPurchases.paidAmountPaisa,
        paymentStatus: stockPurchases.paymentStatus,
        purchaseStatus: stockPurchases.purchaseStatus,
      })
      .from(stockPurchases)
      .where(eq(stockPurchases.id, purchaseId))
      .limit(1);
    if (lockedRows.length === 0) {
      return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Purchase not found' };
    }

    const row = lockedRows[0];

    if (row.purchaseStatus !== 'received') {
      return {
        ok: false as const,
        status: 400,
        code: 'PURCHASE_NOT_RECEIVED',
        error: 'Payments can only be recorded against received purchases',
      };
    }

    const totalAmount = Number(row.totalAmountPaisa);
    const currentPaid = Number(row.paidAmountPaisa);
    const remainingDue = Math.max(0, totalAmount - currentPaid);

    const signedAmount =
      input.entryType === 'reversal' ? -input.amountPkr : input.amountPkr;

    if (input.entryType !== 'reversal' && input.amountPkr > remainingDue) {
      return {
        ok: false as const,
        status: 400,
        code: 'OVERPAYMENT_NOT_ALLOWED',
        error: `Payment exceeds remaining payable balance (${(remainingDue / 100).toFixed(2)} PKR)`,
      };
    }

    const nextPaid = currentPaid + signedAmount;
    if (nextPaid < 0 || nextPaid > totalAmount) {
      return {
        ok: false as const,
        status: 400,
        code: 'INVALID_PAYMENT_BALANCE',
        error: 'Resulting paid amount cannot be negative or exceed grand total',
      };
    }

    const nextPaymentStatus =
      nextPaid >= totalAmount ? 'paid' : nextPaid > 0 ? 'partial' : 'unpaid';

    const paymentNumber = await nextSequenceCode(tx, 'PPAY', 'purchase_payments', 'payment_number');

    const [payment] = await tx
      .insert(purchasePayments)
      .values({
        paymentNumber,
        purchaseId,
        amountPaisa: signedAmount,
        entryType: input.entryType,
        paymentMethod: input.paymentMethod,
        referenceNumber: input.referenceNumber?.trim() || null,
        notes: input.notes?.trim() || null,
        idempotencyKey: input.idempotencyKey || null,
        paidAt,
        recordedBy: actor.id,
      })
      .returning();

    const [updatedPurchase] = await tx
      .update(stockPurchases)
      .set({
        paidAmountPaisa: nextPaid,
        paymentStatus: nextPaymentStatus,
        updatedAt: new Date(),
      })
      .where(eq(stockPurchases.id, purchaseId))
      .returning();

    await postPurchasePaymentJournalInTx(tx, {
      purchasePaymentId: payment.id,
      paymentNumber,
      purchaseNumber: row.purchaseNumber,
      entryType: input.entryType,
      signedAmountPaisa: signedAmount,
      paymentMethod: input.paymentMethod,
      paidAt,
      createdBy: actor.id,
    });

    await writeAuditLog(
      {
        userId: actor.id,
        userRole: actor.role,
        action: 'PURCHASE_PAYMENT_RECORDED',
        entityType: 'purchase_payment',
        entityId: payment.id,
        previousValues: {
          purchaseId,
          paidAmountPaisa: currentPaid,
          paymentStatus: row.paymentStatus,
        },
        newValues: {
          purchaseId,
          purchaseNumber: row.purchaseNumber,
          paymentNumber,
          entryType: input.entryType,
          amountPaisa: signedAmount,
          paymentMethod: input.paymentMethod,
          paidAmountPaisa: nextPaid,
          paymentStatus: nextPaymentStatus,
        },
        ipAddress,
      },
      tx
    );

    return {
      ok: true as const,
      status: 201 as const,
      payment,
      purchase: updatedPurchase,
      deduplicated: false,
    };
  });
}
