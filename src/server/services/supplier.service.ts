import { and, asc, desc, eq, inArray, ne, type SQL } from 'drizzle-orm';
import {
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
} from '../../db/runtime.ts';
import { isUniqueConstraintError } from '../../db/dialect.ts';
import {
  getDateRangeBounds,
  getKarachiDateParts,
  nextEntityCode,
} from '../format.ts';
import { writeAuditLog } from '../security.ts';
import { normalizeSupplierName } from '../lib/validations/inventory.ts';
import { normalizeCustomerPhone } from '../lib/validations/sales.ts';
import { assertShopActiveForWrite, ShopAccessError } from './shop-scope.service.ts';
import { addQty } from '../../shared/catalog.ts';

export async function listSuppliers(params: {
  q?: string;
  status: 'active' | 'inactive' | 'archived' | 'all';
  city?: string;
  balanceStatus?: 'all' | 'has_balance' | 'clear';
  page?: number;
  pageSize?: number;
  shopId?: number | null;
  shopIds?: number[] | null;
}) {
  const db = getRuntimeDb();
  const { shops, stockPurchases, suppliers } = getRuntimeTables();

  const q = (params.q || '').trim().toLowerCase();
  const cityFilter = (params.city || '').trim().toLowerCase();
  const balanceStatus = params.balanceStatus || 'all';
  const page = Math.max(1, params.page || 1);
  const pageSize = Math.max(1, Math.min(200, params.pageSize || 200));

  const supplierCond: SQL | undefined =
    params.shopId && params.shopId > 0
      ? eq(suppliers.shopId, params.shopId)
      : params.shopIds && params.shopIds.length > 0
      ? inArray(suppliers.shopId, params.shopIds)
      : undefined;

  const purchaseCond: SQL | undefined =
    params.shopId && params.shopId > 0
      ? eq(stockPurchases.shopId, params.shopId)
      : params.shopIds && params.shopIds.length > 0
      ? inArray(stockPurchases.shopId, params.shopIds)
      : undefined;

  const [allSuppliers, allPurchases] = await Promise.all([
    db
      .select({
        supplier: suppliers,
        shopCode: shops.code,
        shopName: shops.name,
      })
      .from(suppliers)
      .leftJoin(shops, eq(suppliers.shopId, shops.id))
      .where(supplierCond)
      .orderBy(asc(suppliers.name), asc(suppliers.id)),
    db
      .select({
        id: stockPurchases.id,
        supplierId: stockPurchases.supplierId,
        purchaseDate: stockPurchases.purchaseDate,
        purchaseStatus: stockPurchases.purchaseStatus,
        totalAmountPaisa: stockPurchases.totalAmountPaisa,
        paidAmountPaisa: stockPurchases.paidAmountPaisa,
      })
      .from(stockPurchases)
      .where(purchaseCond),
  ]);

  const statMap = new Map<
    number,
    {
      purchaseCount: number;
      receivedCount: number;
      draftCount: number;
      totalPurchasedPaisa: number;
      totalPaidPaisa: number;
      outstandingBalancePaisa: number;
      lastPurchaseDate: Date | null;
    }
  >();

  for (const p of allPurchases) {
    if (!p.supplierId || p.purchaseStatus === 'cancelled') continue;
    const st = statMap.get(p.supplierId) || {
      purchaseCount: 0,
      receivedCount: 0,
      draftCount: 0,
      totalPurchasedPaisa: 0,
      totalPaidPaisa: 0,
      outstandingBalancePaisa: 0,
      lastPurchaseDate: null,
    };
    st.purchaseCount += 1;
    if (p.purchaseStatus === 'draft') {
      st.draftCount += 1;
    } else if (p.purchaseStatus === 'received') {
      st.receivedCount += 1;
      st.totalPurchasedPaisa += p.totalAmountPaisa;
      st.totalPaidPaisa += p.paidAmountPaisa;
      st.outstandingBalancePaisa += Math.max(0, p.totalAmountPaisa - p.paidAmountPaisa);
    }
    if (!st.lastPurchaseDate || p.purchaseDate > st.lastPurchaseDate) {
      st.lastPurchaseDate = p.purchaseDate;
    }
    statMap.set(p.supplierId, st);
  }

  const phoneCounts = new Map<string, number>();
  const citySet = new Set<string>();
  for (const row of allSuppliers) {
    const s = row.supplier;
    if (s.status === 'active' && s.normalizedPhone) {
      const k = `${s.shopId}:${s.normalizedPhone}`;
      phoneCounts.set(k, (phoneCounts.get(k) || 0) + 1);
    }
    if (s.city && s.city.trim()) {
      citySet.add(s.city.trim());
    }
  }

  const enriched = allSuppliers.map(({ supplier: s, shopCode, shopName }) => {
    const st = statMap.get(s.id) || {
      purchaseCount: 0,
      receivedCount: 0,
      draftCount: 0,
      totalPurchasedPaisa: 0,
      totalPaidPaisa: 0,
      outstandingBalancePaisa: 0,
      lastPurchaseDate: null,
    };
    return {
      ...s,
      shopCode,
      shopName,
      ...st,
      hasDuplicatePhone: Boolean(
        s.normalizedPhone && (phoneCounts.get(`${s.shopId}:${s.normalizedPhone}`) || 0) > 1
      ),
    };
  });

  const filtered = enriched.filter((s) => {
    if (params.status === 'active' && s.status !== 'active') return false;
    if (params.status === 'inactive' && s.status !== 'inactive' && s.status !== 'archived') {
      return false;
    }
    if (params.status === 'archived' && s.status !== 'archived') return false;

    if (cityFilter && (s.city || '').trim().toLowerCase() !== cityFilter) return false;
    if (balanceStatus === 'has_balance' && s.outstandingBalancePaisa <= 0) return false;
    if (balanceStatus === 'clear' && s.outstandingBalancePaisa > 0) return false;

    if (q) {
      const hay = [
        s.name,
        s.supplierCode || '',
        s.contactPerson || '',
        s.phone || '',
        s.normalizedPhone || '',
        s.alternatePhone || '',
        s.email || '',
        s.city || '',
        s.taxRegistrationNumber || '',
        s.address || '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);
  const offset = (safePage - 1) * pageSize;
  const paginated = filtered.slice(offset, offset + pageSize);

  return {
    suppliers: paginated,
    cities: Array.from(citySet).sort((a, b) => a.localeCompare(b)),
    summary: {
      totalMatching: total,
      activeCount: filtered.filter((s) => s.status === 'active').length,
      inactiveCount: filtered.filter((s) => s.status !== 'active').length,
      withBalanceCount: filtered.filter((s) => s.outstandingBalancePaisa > 0).length,
      totalPurchasedPaisa: filtered.reduce((sum, s) => sum + s.totalPurchasedPaisa, 0),
      totalPaidPaisa: filtered.reduce((sum, s) => sum + s.totalPaidPaisa, 0),
      totalPayablePaisa: filtered.reduce((sum, s) => sum + s.outstandingBalancePaisa, 0),
    },
    pagination: {
      total,
      page: safePage,
      pageSize,
      totalPages,
    },
  };
}

export async function getSupplierById(
  id: number,
  shopId?: number | null,
  actor?: { id: number; role: string; ipAddress?: string | null }
) {
  const db = getRuntimeDb();
  const {
    purchasePayments,
    shops,
    stockPurchaseItems,
    stockPurchases,
    supplierNotes,
    suppliers,
    users,
  } = getRuntimeTables();

  const rows = await db
    .select({
      supplier: suppliers,
      shopCode: shops.code,
      shopName: shops.name,
    })
    .from(suppliers)
    .leftJoin(shops, eq(suppliers.shopId, shops.id))
    .where(eq(suppliers.id, id))
    .limit(1);
  if (rows.length === 0) return null;

  const supplierRow = rows[0].supplier;
  if (shopId && supplierRow.shopId !== shopId) {
    if (actor?.role === 'seller') {
      await writeAuditLog({
        shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'supplier',
        entityId: id,
        newValues: { recordShopId: supplierRow.shopId, actorShopId: shopId },
        ipAddress: actor.ipAddress ?? null,
      }).catch(() => {});
    }
    throw new ShopAccessError(
      403,
      'CROSS_SHOP_ACCESS_DENIED',
      'Access denied: Supplier belongs to another shop.'
    );
  }

  const [purchasesRows, noteRows] = await Promise.all([
    db
      .select({
        id: stockPurchases.id,
        purchaseNumber: stockPurchases.purchaseNumber,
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
        notes: stockPurchases.notes,
        createdAt: stockPurchases.createdAt,
      })
      .from(stockPurchases)
      .where(eq(stockPurchases.supplierId, id))
      .orderBy(desc(stockPurchases.purchaseDate), desc(stockPurchases.id)),
    db
      .select({
        id: supplierNotes.id,
        supplierId: supplierNotes.supplierId,
        noteType: supplierNotes.noteType,
        note: supplierNotes.note,
        createdBy: supplierNotes.createdBy,
        authorName: users.fullName,
        createdAt: supplierNotes.createdAt,
      })
      .from(supplierNotes)
      .leftJoin(users, eq(supplierNotes.createdBy, users.id))
      .where(eq(supplierNotes.supplierId, id))
      .orderBy(desc(supplierNotes.createdAt), desc(supplierNotes.id)),
  ]);

  const purchaseIds = purchasesRows.map((p) => p.id);

  const [itemRows, paymentRows] = await Promise.all([
    purchaseIds.length > 0
      ? db
          .select({
            id: stockPurchaseItems.id,
            purchaseId: stockPurchaseItems.purchaseId,
            productId: stockPurchaseItems.productId,
            productNameSnapshot: stockPurchaseItems.productNameSnapshot,
            skuSnapshot: stockPurchaseItems.skuSnapshot,
            unitSnapshot: stockPurchaseItems.unitSnapshot,
            quantity: stockPurchaseItems.quantity,
            purchasePricePaisa: stockPurchaseItems.purchasePricePaisa,
            discountAmountPaisa: stockPurchaseItems.discountAmountPaisa,
            lineTotalPaisa: stockPurchaseItems.lineTotalPaisa,
          })
          .from(stockPurchaseItems)
          .where(inArray(stockPurchaseItems.purchaseId, purchaseIds))
          .orderBy(asc(stockPurchaseItems.id))
      : Promise.resolve([]),
    purchaseIds.length > 0
      ? db
          .select({
            id: purchasePayments.id,
            paymentNumber: purchasePayments.paymentNumber,
            purchaseId: purchasePayments.purchaseId,
            purchaseNumber: stockPurchases.purchaseNumber,
            amountPaisa: purchasePayments.amountPaisa,
            entryType: purchasePayments.entryType,
            paymentMethod: purchasePayments.paymentMethod,
            referenceNumber: purchasePayments.referenceNumber,
            notes: purchasePayments.notes,
            paidAt: purchasePayments.paidAt,
            recordedByName: users.fullName,
          })
          .from(purchasePayments)
          .innerJoin(stockPurchases, eq(purchasePayments.purchaseId, stockPurchases.id))
          .leftJoin(users, eq(purchasePayments.recordedBy, users.id))
          .where(inArray(purchasePayments.purchaseId, purchaseIds))
          .orderBy(desc(purchasePayments.paidAt), desc(purchasePayments.id))
      : Promise.resolve([]),
  ]);

  const itemsByPurchase = new Map<number, typeof itemRows>();
  const unitsByPurchase = new Map<number, number>();
  for (const item of itemRows) {
    const arr = itemsByPurchase.get(item.purchaseId) || [];
    arr.push(item);
    itemsByPurchase.set(item.purchaseId, arr);
    unitsByPurchase.set(item.purchaseId, addQty(unitsByPurchase.get(item.purchaseId) || 0, item.quantity));
  }

  let totalPurchaseOrders = 0;
  let totalReceivedOrders = 0;
  let draftOrders = 0;
  let totalUnitsPurchased = 0;
  let totalPurchasedPaisa = 0;
  let totalPaidPaisa = 0;
  let outstandingPayablePaisa = 0;
  let lastPurchaseDate: Date | null = null;

  const enrichedPurchases = purchasesRows.map((p) => {
    const items = itemsByPurchase.get(p.id) || [];
    const remainingBalancePaisa =
      p.purchaseStatus === 'received'
        ? Math.max(0, p.totalAmountPaisa - p.paidAmountPaisa)
        : 0;

    if (p.purchaseStatus !== 'cancelled') {
      totalPurchaseOrders += 1;
      if (p.purchaseStatus === 'draft') {
        draftOrders += 1;
      } else if (p.purchaseStatus === 'received') {
        totalReceivedOrders += 1;
        totalUnitsPurchased = addQty(totalUnitsPurchased, unitsByPurchase.get(p.id) || 0);
        totalPurchasedPaisa += p.totalAmountPaisa;
        totalPaidPaisa += p.paidAmountPaisa;
        outstandingPayablePaisa += remainingBalancePaisa;
      }
      if (!lastPurchaseDate || p.purchaseDate > lastPurchaseDate) {
        lastPurchaseDate = p.purchaseDate;
      }
    }

    return {
      ...p,
      remainingBalancePaisa,
      items,
    };
  });

  const lastPaymentDate = paymentRows.length > 0 ? paymentRows[0].paidAt : null;

  return {
    supplier: {
      ...supplierRow,
      shopCode: rows[0].shopCode,
      shopName: rows[0].shopName,
    },
    summary: {
      totalPurchaseOrders,
      totalReceivedOrders,
      draftOrders,
      totalUnitsPurchased,
      totalPurchasedPaisa,
      totalPaidPaisa,
      outstandingPayablePaisa,
      lastPurchaseDate,
      lastPaymentDate,
    },
    purchases: enrichedPurchases,
    recentPurchases: enrichedPurchases.slice(0, 50),
    payments: paymentRows,
    notes: noteRows,
  };
}

export async function createSupplier(
  actor: { id: number; role: string; shopId?: number | null },
  input: {
    shopId?: number | null;
    supplierCode?: string | null;
    name: string;
    contactPerson?: string | null;
    phone?: string | null;
    alternatePhone?: string | null;
    email?: string | null;
    address?: string | null;
    city?: string | null;
    taxRegistrationNumber?: string | null;
    notes?: string | null;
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
      error: 'A specific active shop must be selected to create a supplier',
    };
  }

  const db = getRuntimeDb();
  const { suppliers } = getRuntimeTables();

  const name = input.name.trim().replace(/\s+/g, ' ');
  const normalizedName = normalizeSupplierName(name);
  const cleanPhone = input.phone?.trim() || null;
  const normalizedPhone = normalizeCustomerPhone(cleanPhone);
  const requestedCode = input.supplierCode?.trim().toUpperCase() || null;

  const dup = await db
    .select({ id: suppliers.id })
    .from(suppliers)
    .where(and(eq(suppliers.shopId, targetShopId), eq(suppliers.normalizedName, normalizedName)))
    .limit(1);

  if (dup.length > 0) {
    return {
      ok: false as const,
      status: 409,
      code: 'DUPLICATE_SUPPLIER',
      error: 'A supplier with this name already exists in this shop',
    };
  }

  if (normalizedPhone) {
    const dupPhone = await db
      .select({ id: suppliers.id, name: suppliers.name })
      .from(suppliers)
      .where(and(eq(suppliers.shopId, targetShopId), eq(suppliers.normalizedPhone, normalizedPhone)))
      .limit(1);
    if (dupPhone.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SUPPLIER_PHONE',
        error: `Supplier "${dupPhone[0].name}" already uses phone number ${cleanPhone} in this shop`,
      };
    }
  }

  if (requestedCode) {
    const dupCode = await db
      .select({ id: suppliers.id, name: suppliers.name })
      .from(suppliers)
      .where(and(eq(suppliers.shopId, targetShopId), eq(suppliers.supplierCode, requestedCode)))
      .limit(1);
    if (dupCode.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SUPPLIER_CODE',
        error: `Supplier code ${requestedCode} is already assigned to ${dupCode[0].name} in this shop`,
      };
    }
  }

  try {
    const created = await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, targetShopId, actor);
      const supplierCode =
        requestedCode ||
        (await nextEntityCode(tx, 'SUP', 'suppliers', 'supplier_code', targetShopId));

      const [sup] = await tx
        .insert(suppliers)
        .values({
          shopId: targetShopId,
          supplierCode,
          name,
          normalizedName,
          contactPerson: input.contactPerson?.trim() || null,
          phone: cleanPhone,
          normalizedPhone,
          alternatePhone: input.alternatePhone?.trim() || null,
          email: input.email?.trim() || null,
          address: input.address?.trim() || null,
          city: input.city?.trim() || null,
          taxRegistrationNumber: input.taxRegistrationNumber?.trim() || null,
          notes: input.notes?.trim() || null,
          status: 'active',
        })
        .returning();

      await writeAuditLog(
        {
          shopId: targetShopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'SUPPLIER_CREATED',
          entityType: 'supplier',
          entityId: sup.id,
          newValues: sup,
          ipAddress,
        },
        tx
      );

      return sup;
    });

    return { ok: true as const, supplier: created };
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    if (isUniqueConstraintError(err)) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SUPPLIER',
        error: 'A supplier with this name or code already exists in this shop',
      };
    }
    throw err;
  }
}

export async function updateSupplier(
  actor: { id: number; role: string; shopId?: number | null },
  id: number,
  input: {
    supplierCode?: string | null;
    name?: string;
    contactPerson?: string | null;
    phone?: string | null;
    alternatePhone?: string | null;
    email?: string | null;
    address?: string | null;
    city?: string | null;
    taxRegistrationNumber?: string | null;
    notes?: string | null;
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
  const { suppliers } = getRuntimeTables();

  const existingRows = await db.select().from(suppliers).where(eq(suppliers.id, id)).limit(1);
  if (existingRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Supplier not found' };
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
        entityType: 'supplier',
        entityId: id,
        newValues: { recordShopId: existing.shopId, actorShopId: actor.shopId },
        ipAddress,
      }).catch(() => {});
    }
    return {
      ok: false as const,
      status: 403,
      code: 'CROSS_SHOP_ACCESS_DENIED',
      error: 'Access denied: Supplier belongs to another shop.',
    };
  }

  const nextName = input.name !== undefined ? input.name.trim().replace(/\s+/g, ' ') : existing.name;
  const nextNormalized = normalizeSupplierName(nextName);

  if (nextNormalized !== existing.normalizedName) {
    const dup = await db
      .select({ id: suppliers.id })
      .from(suppliers)
      .where(
        and(
          eq(suppliers.shopId, existing.shopId),
          eq(suppliers.normalizedName, nextNormalized),
          ne(suppliers.id, id)
        )
      )
      .limit(1);
    if (dup.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SUPPLIER',
        error: 'Another supplier with this name already exists in this shop',
      };
    }
  }

  const nextCode =
    input.supplierCode !== undefined && input.supplierCode
      ? input.supplierCode.trim().toUpperCase()
      : existing.supplierCode;
  if (nextCode && nextCode !== existing.supplierCode) {
    const dupCode = await db
      .select({ id: suppliers.id, name: suppliers.name })
      .from(suppliers)
      .where(
        and(
          eq(suppliers.shopId, existing.shopId),
          eq(suppliers.supplierCode, nextCode),
          ne(suppliers.id, id)
        )
      )
      .limit(1);
    if (dupCode.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SUPPLIER_CODE',
        error: `Supplier code ${nextCode} is already assigned to ${dupCode[0].name} in this shop`,
      };
    }
  }

  const nextPhone = input.phone !== undefined ? input.phone?.trim() || null : existing.phone;
  const nextNormalizedPhone =
    input.phone !== undefined ? normalizeCustomerPhone(nextPhone) : existing.normalizedPhone;
  if (nextNormalizedPhone) {
    const dupPhone = await db
      .select({ id: suppliers.id, name: suppliers.name })
      .from(suppliers)
      .where(
        and(
          eq(suppliers.shopId, existing.shopId),
          eq(suppliers.normalizedPhone, nextNormalizedPhone),
          ne(suppliers.id, id)
        )
      )
      .limit(1);
    if (dupPhone.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SUPPLIER_PHONE',
        error: `Another supplier (${dupPhone[0].name}) already uses this phone number in this shop`,
      };
    }
  }

  try {
    const updated = await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, existing.shopId, actor);
      const [sup] = await tx
        .update(suppliers)
        .set({
          supplierCode: nextCode,
          name: nextName,
          normalizedName: nextNormalized,
          contactPerson:
            input.contactPerson !== undefined
              ? input.contactPerson?.trim() || null
              : existing.contactPerson,
          phone: nextPhone,
          normalizedPhone: nextNormalizedPhone,
          alternatePhone:
            input.alternatePhone !== undefined
              ? input.alternatePhone?.trim() || null
              : existing.alternatePhone,
          email: input.email !== undefined ? input.email?.trim() || null : existing.email,
          address: input.address !== undefined ? input.address?.trim() || null : existing.address,
          city: input.city !== undefined ? input.city?.trim() || null : existing.city,
          taxRegistrationNumber:
            input.taxRegistrationNumber !== undefined
              ? input.taxRegistrationNumber?.trim() || null
              : existing.taxRegistrationNumber,
          notes: input.notes !== undefined ? input.notes?.trim() || null : existing.notes,
          updatedAt: new Date(),
        })
        .where(eq(suppliers.id, id))
        .returning();

      await writeAuditLog(
        {
          shopId: existing.shopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'SUPPLIER_UPDATED',
          entityType: 'supplier',
          entityId: id,
          previousValues: existing,
          newValues: sup,
          ipAddress,
        },
        tx
      );

      return sup;
    });

    return { ok: true as const, supplier: updated };
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    if (isUniqueConstraintError(err)) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SUPPLIER',
        error: 'Supplier name or code conflicts with another supplier in this shop',
      };
    }
    throw err;
  }
}

export async function setSupplierStatus(
  actor: { id: number; role: string; shopId?: number | null },
  id: number,
  targetStatus: 'active' | 'inactive' | 'archived',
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
  const { suppliers } = getRuntimeTables();

  const existingRows = await db.select().from(suppliers).where(eq(suppliers.id, id)).limit(1);
  if (existingRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Supplier not found' };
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
        entityType: 'supplier',
        entityId: id,
        newValues: { recordShopId: existing.shopId, actorShopId: actor.shopId },
        ipAddress,
      }).catch(() => {});
    }
    return {
      ok: false as const,
      status: 403,
      code: 'CROSS_SHOP_ACCESS_DENIED',
      error: 'Access denied: Supplier belongs to another shop.',
    };
  }

  const actionName =
    targetStatus === 'archived'
      ? 'SUPPLIER_ARCHIVED'
      : targetStatus === 'inactive'
      ? 'SUPPLIER_DEACTIVATED'
      : existing.status === 'archived'
      ? 'SUPPLIER_RESTORED'
      : 'SUPPLIER_ACTIVATED';

  let updated;
  try {
    updated = await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, existing.shopId, actor);
      const [sup] = await tx
        .update(suppliers)
        .set({
          status: targetStatus,
          updatedAt: new Date(),
        })
        .where(eq(suppliers.id, id))
        .returning();

      await writeAuditLog(
        {
          shopId: existing.shopId,
          userId: actor.id,
          userRole: actor.role,
          action: actionName,
          entityType: 'supplier',
          entityId: id,
          previousValues: { status: existing.status },
          newValues: { status: sup.status },
          ipAddress,
        },
        tx
      );

      return sup;
    });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    throw err;
  }

  return { ok: true as const, supplier: updated };
}

export async function addSupplierNote(
  actor: { id: number; role: string; shopId?: number | null },
  supplierId: number,
  input: { noteType: string; note: string },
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
  const { supplierNotes, suppliers } = getRuntimeTables();

  const existing = await db
    .select({ id: suppliers.id, shopId: suppliers.shopId })
    .from(suppliers)
    .where(eq(suppliers.id, supplierId))
    .limit(1);

  if (existing.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Supplier not found' };
  }

  if (actor.shopId && existing[0].shopId !== actor.shopId) {
    if (actor.role === 'seller') {
      await writeAuditLog({
        shopId: actor.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'supplier',
        entityId: supplierId,
        newValues: { recordShopId: existing[0].shopId, actorShopId: actor.shopId },
        ipAddress,
      }).catch(() => {});
    }
    return {
      ok: false as const,
      status: 403,
      code: 'CROSS_SHOP_ACCESS_DENIED',
      error: 'Access denied: Supplier belongs to another shop.',
    };
  }

  let created;
  try {
    created = await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, existing[0].shopId, actor);
      const [row] = await tx
        .insert(supplierNotes)
        .values({
          supplierId,
          noteType: input.noteType,
          note: input.note.trim(),
          createdBy: actor.id,
        })
        .returning();

      await writeAuditLog(
        {
          shopId: existing[0].shopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'SUPPLIER_NOTE_ADDED',
          entityType: 'supplier',
          entityId: supplierId,
          newValues: { noteId: row.id, noteType: row.noteType },
          ipAddress: ipAddress || null,
        },
        tx
      );
      return row;
    });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    throw err;
  }

  return { ok: true as const, note: created };
}

export async function deleteSupplierSafe(
  actor: { id: number; role: string },
  id: number,
  ipAddress?: string | null
) {
  if (actor.role !== 'owner') {
    return { ok: false as const, status: 403, code: 'FORBIDDEN', error: 'Only the owner can delete suppliers.' };
  }

  const db = getRuntimeDb();
  const { inventoryBatches, products, stockPurchases, supplierNotes, suppliers } = getRuntimeTables();

  const [existing] = await db.select().from(suppliers).where(eq(suppliers.id, id)).limit(1);
  if (!existing) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Supplier not found' };
  }

  const [[linkedPurchase], [linkedProduct], [linkedBatch]] = await Promise.all([
    db.select({ id: stockPurchases.id }).from(stockPurchases).where(eq(stockPurchases.supplierId, id)).limit(1),
    db.select({ id: products.id }).from(products).where(eq(products.preferredSupplierId, id)).limit(1),
    db.select({ id: inventoryBatches.id }).from(inventoryBatches).where(eq(inventoryBatches.supplierId, id)).limit(1),
  ]);

  if (linkedPurchase || linkedProduct || linkedBatch) {
    return {
      ok: false as const,
      status: 409,
      code: 'SUPPLIER_IN_USE',
      error: 'Cannot delete supplier with linked purchases, batches, or preferred products. Archive it instead.',
    };
  }

  try {
    await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, existing.shopId, actor);
      await tx.delete(supplierNotes).where(eq(supplierNotes.supplierId, id));
      await tx.delete(suppliers).where(eq(suppliers.id, id));
      await writeAuditLog(
        {
          shopId: existing.shopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'SUPPLIER_DELETED',
          entityType: 'supplier',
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

  return { ok: true as const };
}

export async function getSupplierReports(params: {
  preset: string;
  start?: string;
  end?: string;
  supplierId?: number;
  purchaseStatus?: 'all' | 'draft' | 'received' | 'cancelled';
  balanceStatus?: 'all' | 'has_balance' | 'clear';
  status?: 'all' | 'active' | 'inactive' | 'archived';
  shopId?: number | null;
  shopIds?: number[] | null;
}) {
  const db = getRuntimeDb();
  const {
    purchasePayments,
    shops,
    stockPurchaseItems,
    stockPurchases,
    suppliers,
  } = getRuntimeTables();

  const bounds = getDateRangeBounds(params.preset, params.start, params.end);

  const supplierCond: SQL | undefined =
    params.shopId && params.shopId > 0
      ? eq(suppliers.shopId, params.shopId)
      : params.shopIds && params.shopIds.length > 0
      ? inArray(suppliers.shopId, params.shopIds)
      : undefined;

  const purchaseCond: SQL | undefined =
    params.shopId && params.shopId > 0
      ? eq(stockPurchases.shopId, params.shopId)
      : params.shopIds && params.shopIds.length > 0
      ? inArray(stockPurchases.shopId, params.shopIds)
      : undefined;

  const paymentCond: SQL | undefined =
    params.shopId && params.shopId > 0
      ? eq(purchasePayments.shopId, params.shopId)
      : params.shopIds && params.shopIds.length > 0
      ? inArray(purchasePayments.shopId, params.shopIds)
      : undefined;

  const [allSuppliers, allPurchases, allPayments, allPurchaseItems] = await Promise.all([
    db
      .select({
        supplier: suppliers,
        shopCode: shops.code,
        shopName: shops.name,
      })
      .from(suppliers)
      .leftJoin(shops, eq(suppliers.shopId, shops.id))
      .where(supplierCond)
      .orderBy(asc(suppliers.name), asc(suppliers.id)),
    db
      .select({
        id: stockPurchases.id,
        shopId: stockPurchases.shopId,
        purchaseNumber: stockPurchases.purchaseNumber,
        supplierId: stockPurchases.supplierId,
        supplierName: stockPurchases.supplierName,
        supplierInvoiceNumber: stockPurchases.supplierInvoiceNumber,
        purchaseDate: stockPurchases.purchaseDate,
        totalAmountPaisa: stockPurchases.totalAmountPaisa,
        paidAmountPaisa: stockPurchases.paidAmountPaisa,
        paymentStatus: stockPurchases.paymentStatus,
        purchaseStatus: stockPurchases.purchaseStatus,
      })
      .from(stockPurchases)
      .where(purchaseCond)
      .orderBy(desc(stockPurchases.purchaseDate), desc(stockPurchases.id)),
    db
      .select({
        id: purchasePayments.id,
        shopId: purchasePayments.shopId,
        paymentNumber: purchasePayments.paymentNumber,
        purchaseId: purchasePayments.purchaseId,
        purchaseNumber: stockPurchases.purchaseNumber,
        supplierId: stockPurchases.supplierId,
        supplierName: stockPurchases.supplierName,
        amountPaisa: purchasePayments.amountPaisa,
        entryType: purchasePayments.entryType,
        paymentMethod: purchasePayments.paymentMethod,
        referenceNumber: purchasePayments.referenceNumber,
        paidAt: purchasePayments.paidAt,
      })
      .from(purchasePayments)
      .innerJoin(stockPurchases, eq(purchasePayments.purchaseId, stockPurchases.id))
      .where(paymentCond)
      .orderBy(desc(purchasePayments.paidAt), desc(purchasePayments.id)),
    db
      .select({
        purchaseId: stockPurchaseItems.purchaseId,
        productId: stockPurchaseItems.productId,
        productNameSnapshot: stockPurchaseItems.productNameSnapshot,
        skuSnapshot: stockPurchaseItems.skuSnapshot,
        quantity: stockPurchaseItems.quantity,
        lineTotalPaisa: stockPurchaseItems.lineTotalPaisa,
      })
      .from(stockPurchaseItems),
  ]);

  // Lifetime outstanding payable per supplier (exact CoA 2000 parity: received purchases only)
  const lifetimePayableMap = new Map<number, number>();
  const lastPurchaseMap = new Map<number, Date>();
  for (const p of allPurchases) {
    if (!p.supplierId || p.purchaseStatus === 'cancelled') continue;
    const prevDate = lastPurchaseMap.get(p.supplierId);
    if (!prevDate || p.purchaseDate > prevDate) {
      lastPurchaseMap.set(p.supplierId, p.purchaseDate);
    }
    if (p.purchaseStatus === 'received') {
      const due = Math.max(0, p.totalAmountPaisa - p.paidAmountPaisa);
      lifetimePayableMap.set(p.supplierId, (lifetimePayableMap.get(p.supplierId) || 0) + due);
    }
  }

  const filteredSuppliers = allSuppliers.filter(({ supplier: s }) => {
    if (params.supplierId && s.id !== params.supplierId) return false;
    if (params.status === 'active' && s.status !== 'active') return false;
    if (params.status === 'inactive' && s.status !== 'inactive' && s.status !== 'archived') {
      return false;
    }
    if (params.status === 'archived' && s.status !== 'archived') return false;
    const bal = lifetimePayableMap.get(s.id) || 0;
    if (params.balanceStatus === 'has_balance' && bal <= 0) return false;
    if (params.balanceStatus === 'clear' && bal > 0) return false;
    return true;
  });

  const allowedSupplierIds = new Set(filteredSuppliers.map(({ supplier: s }) => s.id));

  const unitsByPurchase = new Map<number, number>();
  const itemsByPurchase = new Map<number, typeof allPurchaseItems>();
  for (const pi of allPurchaseItems) {
    unitsByPurchase.set(pi.purchaseId, addQty(unitsByPurchase.get(pi.purchaseId) || 0, pi.quantity));
    const arr = itemsByPurchase.get(pi.purchaseId) || [];
    arr.push(pi);
    itemsByPurchase.set(pi.purchaseId, arr);
  }

  const periodPurchases = allPurchases.filter((p) => {
    if (p.supplierId !== null && !allowedSupplierIds.has(p.supplierId)) return false;
    if (params.supplierId && p.supplierId !== params.supplierId) return false;
    if (params.purchaseStatus && params.purchaseStatus !== 'all') {
      if (p.purchaseStatus !== params.purchaseStatus) return false;
    } else if (p.purchaseStatus === 'cancelled') {
      return false;
    }
    return p.purchaseDate >= bounds.start && p.purchaseDate <= bounds.end;
  });

  const periodPayments = allPayments.filter((pay) => {
    if (pay.supplierId !== null && !allowedSupplierIds.has(pay.supplierId)) return false;
    if (params.supplierId && pay.supplierId !== params.supplierId) return false;
    return pay.paidAt >= bounds.start && pay.paidAt <= bounds.end;
  });

  const supPeriodStats = new Map<
    number,
    {
      purchaseCount: number;
      receivedCount: number;
      unitsPurchased: number;
      totalPurchasedPaisa: number;
      totalPaidOnOrdersPaisa: number;
      cashPaidInPeriodPaisa: number;
    }
  >();

  const trendMap = new Map<
    string,
    { date: string; purchaseCount: number; totalPurchasedPaisa: number; totalPaidPaisa: number }
  >();

  for (const p of periodPurchases) {
    if (p.supplierId) {
      const cur = supPeriodStats.get(p.supplierId) || {
        purchaseCount: 0,
        receivedCount: 0,
        unitsPurchased: 0,
        totalPurchasedPaisa: 0,
        totalPaidOnOrdersPaisa: 0,
        cashPaidInPeriodPaisa: 0,
      };
      cur.purchaseCount += 1;
      if (p.purchaseStatus === 'received') {
        cur.receivedCount += 1;
        cur.unitsPurchased = addQty(cur.unitsPurchased, unitsByPurchase.get(p.id) || 0);
        cur.totalPurchasedPaisa += p.totalAmountPaisa;
        cur.totalPaidOnOrdersPaisa += p.paidAmountPaisa;
      }
      supPeriodStats.set(p.supplierId, cur);
    }

    if (p.purchaseStatus === 'received') {
      const ymd = getKarachiDateParts(p.purchaseDate).ymdDashed;
      const tr = trendMap.get(ymd) || {
        date: ymd,
        purchaseCount: 0,
        totalPurchasedPaisa: 0,
        totalPaidPaisa: 0,
      };
      tr.purchaseCount += 1;
      tr.totalPurchasedPaisa += p.totalAmountPaisa;
      trendMap.set(ymd, tr);
    }
  }

  for (const pay of periodPayments) {
    const signed = pay.entryType === 'reversal' ? -pay.amountPaisa : pay.amountPaisa;
    if (pay.supplierId) {
      const cur = supPeriodStats.get(pay.supplierId) || {
        purchaseCount: 0,
        receivedCount: 0,
        unitsPurchased: 0,
        totalPurchasedPaisa: 0,
        totalPaidOnOrdersPaisa: 0,
        cashPaidInPeriodPaisa: 0,
      };
      cur.cashPaidInPeriodPaisa += signed;
      supPeriodStats.set(pay.supplierId, cur);
    }
    const ymd = getKarachiDateParts(pay.paidAt).ymdDashed;
    const tr = trendMap.get(ymd) || {
      date: ymd,
      purchaseCount: 0,
      totalPurchasedPaisa: 0,
      totalPaidPaisa: 0,
    };
    tr.totalPaidPaisa += signed;
    trendMap.set(ymd, tr);
  }

  const supplierBreakdown = filteredSuppliers.map(({ supplier: s, shopCode, shopName }) => {
    const st = supPeriodStats.get(s.id) || {
      purchaseCount: 0,
      receivedCount: 0,
      unitsPurchased: 0,
      totalPurchasedPaisa: 0,
      totalPaidOnOrdersPaisa: 0,
      cashPaidInPeriodPaisa: 0,
    };
    return {
      id: s.id,
      shopId: s.shopId,
      shopCode,
      shopName,
      supplierCode: s.supplierCode,
      name: s.name,
      contactPerson: s.contactPerson,
      phone: s.phone,
      city: s.city,
      status: s.status,
      outstandingPayablePaisa: lifetimePayableMap.get(s.id) || 0,
      lastPurchaseDate: lastPurchaseMap.get(s.id) || null,
      periodPurchaseCount: st.purchaseCount,
      periodReceivedCount: st.receivedCount,
      periodUnitsPurchased: st.unitsPurchased,
      periodPurchasedPaisa: st.totalPurchasedPaisa,
      periodPaidOnOrdersPaisa: st.totalPaidOnOrdersPaisa,
      periodCashPaidPaisa: st.cashPaidInPeriodPaisa,
    };
  });

  const outstandingPayables = supplierBreakdown
    .filter((s) => s.outstandingPayablePaisa > 0)
    .sort((a, b) => b.outstandingPayablePaisa - a.outstandingPayablePaisa);

  const topSuppliersByVolume = [...supplierBreakdown]
    .filter((s) => s.periodPurchasedPaisa > 0 || s.periodPurchaseCount > 0)
    .sort((a, b) => b.periodPurchasedPaisa - a.periodPurchasedPaisa || b.periodPurchaseCount - a.periodPurchaseCount);

  return {
    range: {
      preset: params.preset,
      startYmd: bounds.startYmd,
      endYmd: bounds.endYmd,
      label: bounds.label,
    },
    summary: {
      totalSuppliers: filteredSuppliers.length,
      activeSuppliers: filteredSuppliers.filter(({ supplier: s }) => s.status === 'active').length,
      inactiveSuppliers: filteredSuppliers.filter(({ supplier: s }) => s.status !== 'active').length,
      suppliersWithPayablesCount: outstandingPayables.length,
      totalOutstandingPayablesPaisa: outstandingPayables.reduce(
        (sum, s) => sum + s.outstandingPayablePaisa,
        0
      ),
      periodPurchaseOrdersCount: periodPurchases.length,
      periodReceivedCount: periodPurchases.filter((p) => p.purchaseStatus === 'received').length,
      periodTotalPurchasedPaisa: periodPurchases
        .filter((p) => p.purchaseStatus === 'received')
        .reduce((sum, p) => sum + p.totalAmountPaisa, 0),
      periodTotalPaidPaisa: periodPayments.reduce(
        (sum, pay) => sum + (pay.entryType === 'reversal' ? -pay.amountPaisa : pay.amountPaisa),
        0
      ),
    },
    outstandingPayables,
    topSuppliersByVolume,
    recentPurchases: periodPurchases.slice(0, 50).map((p) => ({
      ...p,
      remainingBalancePaisa:
        p.purchaseStatus === 'received'
          ? Math.max(0, p.totalAmountPaisa - p.paidAmountPaisa)
          : 0,
      itemCount: (itemsByPurchase.get(p.id) || []).length,
      unitCount: unitsByPurchase.get(p.id) || 0,
    })),
    recentPayments: periodPayments.slice(0, 50),
    purchaseTrends: Array.from(trendMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
    suppliers: supplierBreakdown,
  };
}
