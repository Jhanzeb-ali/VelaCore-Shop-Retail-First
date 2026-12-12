import { and, asc, desc, eq, inArray, ne } from 'drizzle-orm';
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

export async function listSuppliers(params: {
  q?: string;
  status: 'active' | 'inactive' | 'archived' | 'all';
  city?: string;
  balanceStatus?: 'all' | 'has_balance' | 'clear';
  page?: number;
  pageSize?: number;
}) {
  const db = getRuntimeDb();
  const { stockPurchases, suppliers } = getRuntimeTables();

  const q = (params.q || '').trim().toLowerCase();
  const cityFilter = (params.city || '').trim().toLowerCase();
  const balanceStatus = params.balanceStatus || 'all';
  const page = Math.max(1, params.page || 1);
  const pageSize = Math.max(1, Math.min(200, params.pageSize || 200));

  const [allSuppliers, allPurchases] = await Promise.all([
    db.select().from(suppliers).orderBy(asc(suppliers.name), asc(suppliers.id)),
    db
      .select({
        id: stockPurchases.id,
        supplierId: stockPurchases.supplierId,
        purchaseDate: stockPurchases.purchaseDate,
        purchaseStatus: stockPurchases.purchaseStatus,
        totalAmountPaisa: stockPurchases.totalAmountPaisa,
        paidAmountPaisa: stockPurchases.paidAmountPaisa,
      })
      .from(stockPurchases),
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
  for (const s of allSuppliers) {
    if (s.status === 'active' && s.normalizedPhone) {
      phoneCounts.set(s.normalizedPhone, (phoneCounts.get(s.normalizedPhone) || 0) + 1);
    }
    if (s.city && s.city.trim()) {
      citySet.add(s.city.trim());
    }
  }

  const enriched = allSuppliers.map((s) => {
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
      ...st,
      hasDuplicatePhone: Boolean(
        s.normalizedPhone && (phoneCounts.get(s.normalizedPhone) || 0) > 1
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

export async function getSupplierById(id: number) {
  const db = getRuntimeDb();
  const {
    purchasePayments,
    stockPurchaseItems,
    stockPurchases,
    supplierNotes,
    suppliers,
    users,
  } = getRuntimeTables();

  const rows = await db.select().from(suppliers).where(eq(suppliers.id, id)).limit(1);
  if (rows.length === 0) return null;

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
    unitsByPurchase.set(item.purchaseId, (unitsByPurchase.get(item.purchaseId) || 0) + item.quantity);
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
        totalUnitsPurchased += unitsByPurchase.get(p.id) || 0;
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
    supplier: rows[0],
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
  actor: { id: number; role: string },
  input: {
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
    .where(eq(suppliers.normalizedName, normalizedName))
    .limit(1);

  if (dup.length > 0) {
    return {
      ok: false as const,
      status: 409,
      code: 'DUPLICATE_SUPPLIER',
      error: 'A supplier with this name already exists',
    };
  }

  if (normalizedPhone) {
    const dupPhone = await db
      .select({ id: suppliers.id, name: suppliers.name })
      .from(suppliers)
      .where(eq(suppliers.normalizedPhone, normalizedPhone))
      .limit(1);
    if (dupPhone.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SUPPLIER_PHONE',
        error: `Supplier "${dupPhone[0].name}" already uses phone number ${cleanPhone}`,
      };
    }
  }

  if (requestedCode) {
    const dupCode = await db
      .select({ id: suppliers.id, name: suppliers.name })
      .from(suppliers)
      .where(eq(suppliers.supplierCode, requestedCode))
      .limit(1);
    if (dupCode.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SUPPLIER_CODE',
        error: `Supplier code ${requestedCode} is already assigned to ${dupCode[0].name}`,
      };
    }
  }

  try {
    const created = await runInRuntimeTransaction(async (tx) => {
      const supplierCode =
        requestedCode ||
        (await nextEntityCode(tx, 'SUP', 'suppliers', 'supplier_code'));

      const [sup] = await tx
        .insert(suppliers)
        .values({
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
    if (isUniqueConstraintError(err)) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SUPPLIER',
        error: 'A supplier with this name or code already exists',
      };
    }
    throw err;
  }
}

export async function updateSupplier(
  actor: { id: number; role: string },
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
  const db = getRuntimeDb();
  const { suppliers } = getRuntimeTables();

  const existingRows = await db.select().from(suppliers).where(eq(suppliers.id, id)).limit(1);
  if (existingRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Supplier not found' };
  }
  const existing = existingRows[0];

  const nextName = input.name !== undefined ? input.name.trim().replace(/\s+/g, ' ') : existing.name;
  const nextNormalized = normalizeSupplierName(nextName);

  if (nextNormalized !== existing.normalizedName) {
    const dup = await db
      .select({ id: suppliers.id })
      .from(suppliers)
      .where(and(eq(suppliers.normalizedName, nextNormalized), ne(suppliers.id, id)))
      .limit(1);
    if (dup.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SUPPLIER',
        error: 'Another supplier with this name already exists',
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
      .where(and(eq(suppliers.supplierCode, nextCode), ne(suppliers.id, id)))
      .limit(1);
    if (dupCode.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SUPPLIER_CODE',
        error: `Supplier code ${nextCode} is already assigned to ${dupCode[0].name}`,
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
      .where(and(eq(suppliers.normalizedPhone, nextNormalizedPhone), ne(suppliers.id, id)))
      .limit(1);
    if (dupPhone.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SUPPLIER_PHONE',
        error: `Another supplier (${dupPhone[0].name}) already uses this phone number`,
      };
    }
  }

  try {
    const updated = await runInRuntimeTransaction(async (tx) => {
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
    if (isUniqueConstraintError(err)) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SUPPLIER',
        error: 'Supplier name or code conflicts with another supplier',
      };
    }
    throw err;
  }
}

export async function setSupplierStatus(
  actor: { id: number; role: string },
  id: number,
  targetStatus: 'active' | 'inactive' | 'archived',
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { suppliers } = getRuntimeTables();

  const existingRows = await db.select().from(suppliers).where(eq(suppliers.id, id)).limit(1);
  if (existingRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Supplier not found' };
  }
  const existing = existingRows[0];

  const actionName =
    targetStatus === 'archived'
      ? 'SUPPLIER_ARCHIVED'
      : targetStatus === 'inactive'
      ? 'SUPPLIER_DEACTIVATED'
      : existing.status === 'archived'
      ? 'SUPPLIER_RESTORED'
      : 'SUPPLIER_ACTIVATED';

  const updated = await runInRuntimeTransaction(async (tx) => {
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

  return { ok: true as const, supplier: updated };
}

export async function addSupplierNote(
  actor: { id: number; role: string },
  supplierId: number,
  input: { noteType: string; note: string },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { supplierNotes, suppliers } = getRuntimeTables();

  const existing = await db
    .select({ id: suppliers.id })
    .from(suppliers)
    .where(eq(suppliers.id, supplierId))
    .limit(1);

  if (existing.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Supplier not found' };
  }

  const [created] = await db
    .insert(supplierNotes)
    .values({
      supplierId,
      noteType: input.noteType,
      note: input.note.trim(),
      createdBy: actor.id,
    })
    .returning();

  await writeAuditLog({
    userId: actor.id,
    userRole: actor.role,
    action: 'SUPPLIER_NOTE_ADDED',
    entityType: 'supplier',
    entityId: supplierId,
    newValues: { noteId: created.id, noteType: created.noteType },
    ipAddress: ipAddress || null,
  });

  return { ok: true as const, note: created };
}

export async function getSupplierReports(params: {
  preset: string;
  start?: string;
  end?: string;
  supplierId?: number;
  purchaseStatus?: 'all' | 'draft' | 'received' | 'cancelled';
  balanceStatus?: 'all' | 'has_balance' | 'clear';
  status?: 'all' | 'active' | 'inactive' | 'archived';
}) {
  const db = getRuntimeDb();
  const {
    purchasePayments,
    stockPurchaseItems,
    stockPurchases,
    suppliers,
  } = getRuntimeTables();

  const bounds = getDateRangeBounds(params.preset, params.start, params.end);

  const [allSuppliers, allPurchases, allPayments, allPurchaseItems] = await Promise.all([
    db.select().from(suppliers).orderBy(asc(suppliers.name), asc(suppliers.id)),
    db
      .select({
        id: stockPurchases.id,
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
      .orderBy(desc(stockPurchases.purchaseDate), desc(stockPurchases.id)),
    db
      .select({
        id: purchasePayments.id,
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

  const filteredSuppliers = allSuppliers.filter((s) => {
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

  const allowedSupplierIds = new Set(filteredSuppliers.map((s) => s.id));

  const unitsByPurchase = new Map<number, number>();
  const itemsByPurchase = new Map<number, typeof allPurchaseItems>();
  for (const pi of allPurchaseItems) {
    unitsByPurchase.set(pi.purchaseId, (unitsByPurchase.get(pi.purchaseId) || 0) + pi.quantity);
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
        cur.unitsPurchased += unitsByPurchase.get(p.id) || 0;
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

  const supplierBreakdown = filteredSuppliers.map((s) => {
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
      activeSuppliers: filteredSuppliers.filter((s) => s.status === 'active').length,
      inactiveSuppliers: filteredSuppliers.filter((s) => s.status !== 'active').length,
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
