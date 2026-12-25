import { and, asc, desc, eq, inArray, ne, sql, type SQL } from 'drizzle-orm';
import {
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
} from '../../db/runtime.ts';
import {
  isUniqueConstraintError,
  sqlCastInt,
  toBool,
  toDateValue,
  toNullableDateValue,
} from '../../db/dialect.ts';
import {
  ensurePlatformDefaults,
  ensureShopDefaults,
  getDateRangeBounds,
  getKarachiDateParts,
  nextEntityCode,
} from '../format.ts';
import { writeAuditLog } from '../security.ts';
import {
  formatCustomerCnic,
  normalizeCustomerCnic,
  normalizeCustomerPhone,
} from '../lib/validations/sales.ts';
import { computeUdharLateCharge, type UdharPolicyConfig } from '../../shared/udhar.ts';
import { assertShopActiveForWrite, ShopAccessError } from './shop-scope.service.ts';

async function loadUdharPolicy(db: ReturnType<typeof getRuntimeDb>): Promise<UdharPolicyConfig> {
  await ensurePlatformDefaults(db);
  const { platformSettings } = getRuntimeTables();
  const [ps] = await db.select().from(platformSettings).limit(1);
  return {
    enabled: ps ? toBool(ps.udharLateChargeEnabled) : true,
    graceDays: ps?.udharGraceDays ?? 15,
    frequency: ps?.udharChargeFrequency === 'monthly' ? 'monthly' : 'weekly',
    rateBps: ps?.udharChargeRateBps ?? 500,
  };
}

export interface CustomerActor {
  id: number;
  role: 'owner' | 'seller' | string;
  shopId?: number | null;
  ipAddress?: string | null;
}

export interface ListCustomersParams {
  q?: string;
  status?: 'active' | 'inactive' | 'all';
  city?: string;
  balanceStatus?: 'all' | 'has_balance' | 'clear';
  page?: number;
  pageSize?: number;
  shopId?: number | null;
  shopIds?: number[] | null;
}

async function getRefundedOutByOrderMap(
  orderIds?: number[],
  shopScope?: { shopId?: number | null; shopIds?: number[] | null }
): Promise<Map<number, number>> {
  const map = new Map<number, number>();
  if (orderIds && orderIds.length === 0) return map;

  const db = getRuntimeDb();
  const { payments } = getRuntimeTables();

  const baseConditions: SQL[] = [inArray(payments.transactionType, ['refund', 'store_credit'])];
  if (orderIds && orderIds.length > 0) {
    baseConditions.push(inArray(payments.orderId, orderIds));
  }
  if (shopScope?.shopId && shopScope.shopId > 0) {
    baseConditions.push(eq(payments.shopId, shopScope.shopId));
  } else if (shopScope?.shopIds && shopScope.shopIds.length > 0) {
    baseConditions.push(inArray(payments.shopId, shopScope.shopIds));
  }

  const rows = await db
    .select({
      orderId: payments.orderId,
      refundedOutPaisa: sqlCastInt(sql`coalesce(sum(${payments.amountPaisa}), 0)`),
    })
    .from(payments)
    .where(and(...baseConditions))
    .groupBy(payments.orderId);

  for (const r of rows) {
    if (r.orderId !== null) {
      map.set(r.orderId, Number(r.refundedOutPaisa || 0));
    }
  }
  return map;
}

export async function listCustomersWithStats(
  actorOrQuery?: CustomerActor | string,
  maybeParams?: ListCustomersParams
) {
  let actor: CustomerActor = { id: 0, role: 'owner' };
  let params: ListCustomersParams = {};

  if (typeof actorOrQuery === 'string' || actorOrQuery === undefined) {
    params = { q: actorOrQuery, ...(maybeParams || {}) };
  } else {
    actor = actorOrQuery;
    params = maybeParams || {};
  }

  const effectiveShopId =
    params.shopId && params.shopId > 0
      ? params.shopId
      : actor.role === 'seller' && actor.shopId && actor.shopId > 0
      ? actor.shopId
      : null;
  const effectiveShopIds =
    effectiveShopId ? null : params.shopIds && params.shopIds.length > 0 ? params.shopIds : null;

  if (effectiveShopId && effectiveShopId > 0) {
    await ensureShopDefaults(effectiveShopId);
  }

  const q = (params.q || '').trim().toLowerCase();
  const statusFilter = params.status || 'all';
  const cityFilter = (params.city || '').trim().toLowerCase();
  const balanceStatus = params.balanceStatus || 'all';
  const page = Math.max(1, params.page || 1);
  const pageSize = Math.max(1, Math.min(200, params.pageSize || 200));

  const db = getRuntimeDb();
  const { customers, orders, shops } = getRuntimeTables();

  const custCond: SQL | undefined = effectiveShopId
    ? eq(customers.shopId, effectiveShopId)
    : effectiveShopIds
    ? inArray(customers.shopId, effectiveShopIds)
    : undefined;

  const orderCond: SQL | undefined = effectiveShopId
    ? eq(orders.shopId, effectiveShopId)
    : effectiveShopIds
    ? inArray(orders.shopId, effectiveShopIds)
    : undefined;

  const [allCustomers, allOrders, refundedOutMap, udharPolicy] = await Promise.all([
    db
      .select({
        customer: customers,
        shopCode: shops.code,
        shopName: shops.name,
      })
      .from(customers)
      .leftJoin(shops, eq(customers.shopId, shops.id))
      .where(custCond)
      .orderBy(desc(customers.isWalkIn), asc(customers.name), asc(customers.id)),
    db
      .select({
        id: orders.id,
        shopId: orders.shopId,
        customerId: orders.customerId,
        sellerId: orders.sellerId,
        grandTotalPaisa: orders.grandTotalPaisa,
        paidAmountPaisa: orders.paidAmountPaisa,
        returnedAmountPaisa: orders.returnedAmountPaisa,
        udharFeePaidPaisa: orders.udharFeePaidPaisa,
        udharFeeWaivedPaisa: orders.udharFeeWaivedPaisa,
        orderStatus: orders.orderStatus,
        soldAt: orders.soldAt,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .where(orderCond),
    getRefundedOutByOrderMap(undefined, { shopId: effectiveShopId, shopIds: effectiveShopIds }),
    loadUdharPolicy(db),
  ]);

  const statsMap = new Map<
    number,
    {
      orderCount: number;
      totalPurchasesPaisa: number;
      totalReturnsPaisa: number;
      netPurchasesPaisa: number;
      totalPaidPaisa: number;
      outstandingBalancePaisa: number;
      lateFeeDuePaisa: number;
      overdueOrderCount: number;
      totalDueWithLateFeePaisa: number;
      lastPurchaseDate: Date | null;
    }
  >();

  for (const o of allOrders) {
    if (o.orderStatus === 'cancelled') continue;

    const s = statsMap.get(o.customerId) || {
      orderCount: 0,
      totalPurchasesPaisa: 0,
      totalReturnsPaisa: 0,
      netPurchasesPaisa: 0,
      totalPaidPaisa: 0,
      outstandingBalancePaisa: 0,
      lateFeeDuePaisa: 0,
      overdueOrderCount: 0,
      totalDueWithLateFeePaisa: 0,
      lastPurchaseDate: null,
    };

    const refundedOut = refundedOutMap.get(o.id) || 0;
    const netOrderTotal = Math.max(0, o.grandTotalPaisa - o.returnedAmountPaisa);
    const effectivePaid = Math.max(0, o.paidAmountPaisa - refundedOut);
    const outstanding = Math.max(0, netOrderTotal - effectivePaid);
    const udhar = computeUdharLateCharge({
      grandTotalPaisa: o.grandTotalPaisa,
      returnedAmountPaisa: o.returnedAmountPaisa,
      paidAmountPaisa: effectivePaid,
      orderStatus: o.orderStatus,
      soldAt: o.soldAt || o.createdAt,
      udharFeePaidPaisa: o.udharFeePaidPaisa,
      udharFeeWaivedPaisa: o.udharFeeWaivedPaisa,
      policy: udharPolicy,
    });

    s.orderCount += 1;
    s.totalPurchasesPaisa += o.grandTotalPaisa;
    s.totalReturnsPaisa += o.returnedAmountPaisa;
    s.netPurchasesPaisa += netOrderTotal;
    s.totalPaidPaisa += effectivePaid;
    s.outstandingBalancePaisa += outstanding;
    s.lateFeeDuePaisa += udhar.outstandingLateFeePaisa;
    if (udhar.isOverdue) {
      s.overdueOrderCount += 1;
    }
    s.totalDueWithLateFeePaisa = s.outstandingBalancePaisa + s.lateFeeDuePaisa;
    const purchaseDate = o.soldAt || o.createdAt;
    if (!s.lastPurchaseDate || purchaseDate > s.lastPurchaseDate) {
      s.lastPurchaseDate = purchaseDate;
    }
    statsMap.set(o.customerId, s);
  }

  // Potential duplicate phone detection helper per shop
  const phoneCounts = new Map<string, number>();
  const citySet = new Set<string>();
  for (const { customer: c } of allCustomers) {
    if (c.status === 'active' && c.normalizedPhone) {
      const k = `${c.shopId}:${c.normalizedPhone}`;
      phoneCounts.set(k, (phoneCounts.get(k) || 0) + 1);
    }
    if (c.city && c.city.trim()) {
      citySet.add(c.city.trim());
    }
  }

  const enrichedAll = allCustomers.map(({ customer: c, shopCode, shopName }) => {
    const stats = statsMap.get(c.id) || {
      orderCount: 0,
      totalPurchasesPaisa: 0,
      totalReturnsPaisa: 0,
      netPurchasesPaisa: 0,
      totalPaidPaisa: 0,
      outstandingBalancePaisa: 0,
      lateFeeDuePaisa: 0,
      overdueOrderCount: 0,
      totalDueWithLateFeePaisa: 0,
      lastPurchaseDate: null,
    };
    return {
      ...c,
      shopCode,
      shopName,
      ...stats,
      statsScope: effectiveShopId ? 'shop_wide' : 'store_wide',
      hasDuplicatePhone: Boolean(
        c.normalizedPhone && (phoneCounts.get(`${c.shopId}:${c.normalizedPhone}`) || 0) > 1
      ),
    };
  });

  const filtered = enrichedAll.filter((c) => {
    if (statusFilter !== 'all' && c.status !== statusFilter) return false;
    if (cityFilter && (c.city || '').trim().toLowerCase() !== cityFilter) return false;
    if (balanceStatus === 'has_balance' && c.outstandingBalancePaisa <= 0 && c.lateFeeDuePaisa <= 0)
      return false;
    if (balanceStatus === 'clear' && (c.outstandingBalancePaisa > 0 || c.lateFeeDuePaisa > 0))
      return false;
    if (q) {
      const hay = [
        c.name,
        c.customerCode || '',
        c.phone || '',
        c.normalizedPhone || '',
        c.alternatePhone || '',
        c.normalizedAlternatePhone || '',
        c.cnic || '',
        c.normalizedCnic || '',
        c.email || '',
        c.city || '',
        c.address || '',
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

  const summary = {
    totalMatching: total,
    activeCount: filtered.filter((c) => c.status === 'active').length,
    inactiveCount: filtered.filter((c) => c.status === 'inactive').length,
    withBalanceCount: filtered.filter((c) => c.outstandingBalancePaisa > 0 || c.lateFeeDuePaisa > 0).length,
    totalReceivablesPaisa: filtered.reduce((s, c) => s + c.outstandingBalancePaisa, 0),
    totalLateFeesDuePaisa: filtered.reduce((s, c) => s + c.lateFeeDuePaisa, 0),
    totalNetPurchasesPaisa: filtered.reduce((s, c) => s + c.netPurchasesPaisa, 0),
  };

  return {
    customers: paginated,
    cities: Array.from(citySet).sort((a, b) => a.localeCompare(b)),
    udharPolicy,
    summary,
    pagination: {
      total,
      page: safePage,
      pageSize,
      totalPages,
    },
  };
}

export async function createCustomerRecord(
  actor: CustomerActor,
  input: {
    shopId?: number | null;
    customerCode?: string | null;
    name: string;
    phone?: string | null;
    alternatePhone?: string | null;
    cnic?: string | null;
    email?: string | null;
    address?: string | null;
    city?: string | null;
    notes?: string | null;
  },
  ipAddress?: string | null
) {
  if (actor.role === 'seller') {
    if (!actor.shopId || actor.shopId <= 0) {
      return {
        ok: false as const,
        status: 403,
        code: 'SHOP_NOT_ASSIGNED',
        error: 'No active shop is assigned to this shopkeeper account.',
      };
    }
    if (input.shopId && input.shopId !== actor.shopId) {
      return {
        ok: false as const,
        status: 403,
        code: 'CROSS_SHOP_ACCESS_DENIED',
        error: 'Access denied: Shopkeepers can only create customers for their assigned shop.',
      };
    }
  }
  const targetShopId =
    actor.role === 'seller' ? actor.shopId! : (input.shopId ?? actor.shopId ?? null);
  if (!targetShopId || targetShopId <= 0) {
    return {
      ok: false as const,
      status: 400,
      code: 'SHOP_REQUIRED_FOR_WRITE',
      error: 'A specific active shop must be selected to create a customer',
    };
  }

  const cleanPhone = input.phone?.trim() || null;
  const normalizedPhone = normalizeCustomerPhone(cleanPhone);
  const cleanAltPhone = input.alternatePhone?.trim() || null;
  const normalizedAlternatePhone = normalizeCustomerPhone(cleanAltPhone);
  const cleanCnic = formatCustomerCnic(input.cnic);
  const normalizedCnic = normalizeCustomerCnic(input.cnic);
  const requestedCode = input.customerCode?.trim().toUpperCase() || null;

  if (requestedCode === 'CUS-WALKIN') {
    return {
      ok: false as const,
      status: 400,
      code: 'RESERVED_CODE',
      error: 'CUS-WALKIN is reserved for the default Walk-in Customer',
    };
  }

  const { customers } = getRuntimeTables();
  try {
    return await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, targetShopId, actor);
      if (normalizedPhone) {
        const existing = await tx
          .select({ id: customers.id, name: customers.name, customerCode: customers.customerCode })
          .from(customers)
          .where(
            and(eq(customers.shopId, targetShopId), eq(customers.normalizedPhone, normalizedPhone))
          )
          .limit(1);
        if (existing.length > 0) {
          return {
            ok: false as const,
            status: 409,
            code: 'DUPLICATE_PHONE',
            error: `A customer with this phone number already exists in this shop (${existing[0].name}${existing[0].customerCode ? ` · ${existing[0].customerCode}` : ''})`,
          };
        }
      }

      if (normalizedCnic) {
        const existingCnic = await tx
          .select({ id: customers.id, name: customers.name, customerCode: customers.customerCode })
          .from(customers)
          .where(
            and(eq(customers.shopId, targetShopId), eq(customers.normalizedCnic, normalizedCnic))
          )
          .limit(1);
        if (existingCnic.length > 0) {
          return {
            ok: false as const,
            status: 409,
            code: 'DUPLICATE_CNIC',
            error: `A customer with this CNIC already exists in this shop (${existingCnic[0].name}${existingCnic[0].customerCode ? ` · ${existingCnic[0].customerCode}` : ''})`,
          };
        }
      }

      if (requestedCode) {
        const dupCode = await tx
          .select({ id: customers.id, name: customers.name })
          .from(customers)
          .where(and(eq(customers.shopId, targetShopId), eq(customers.customerCode, requestedCode)))
          .limit(1);
        if (dupCode.length > 0) {
          return {
            ok: false as const,
            status: 409,
            code: 'DUPLICATE_CUSTOMER_CODE',
            error: `Customer code ${requestedCode} is already assigned to ${dupCode[0].name} in this shop`,
          };
        }
      }

      const customerCode =
        requestedCode ||
        (await nextEntityCode(tx, 'CUS', 'customers', 'customer_code', targetShopId));

      const [created] = await tx
        .insert(customers)
        .values({
          shopId: targetShopId,
          customerCode,
          name: input.name.trim(),
          phone: cleanPhone,
          normalizedPhone,
          alternatePhone: cleanAltPhone,
          normalizedAlternatePhone,
          cnic: cleanCnic,
          normalizedCnic,
          email: input.email?.trim() || null,
          address: input.address?.trim() || null,
          city: input.city?.trim() || null,
          notes: input.notes?.trim() || null,
          status: 'active',
          isWalkIn: false,
        })
        .returning();

      await writeAuditLog(
        {
          shopId: targetShopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'CUSTOMER_CREATED',
          entityType: 'customer',
          entityId: created.id,
          newValues: created,
          ipAddress: ipAddress || null,
        },
        tx
      );

      return { ok: true as const, customer: created };
    });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    if (isUniqueConstraintError(err)) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_CUSTOMER',
        error: 'A customer with this phone number, CNIC, or code already exists in this shop',
      };
    }
    throw err;
  }
}

export async function updateCustomerRecord(
  actor: CustomerActor,
  customerId: number,
  input: {
    customerCode?: string;
    name?: string;
    phone?: string | null;
    alternatePhone?: string | null;
    cnic?: string | null;
    email?: string | null;
    address?: string | null;
    city?: string | null;
    notes?: string | null;
  },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { customers } = getRuntimeTables();
  const existingRows = await db
    .select()
    .from(customers)
    .where(eq(customers.id, customerId))
    .limit(1);

  if (existingRows.length === 0) {
    return {
      ok: false as const,
      status: 404,
      code: 'NOT_FOUND',
      error: 'Customer not found',
    };
  }

  if (actor.role === 'seller' && (!actor.shopId || actor.shopId <= 0)) {
    return {
      ok: false as const,
      status: 403,
      code: 'SHOP_NOT_ASSIGNED',
      error: 'No active shop is assigned to this shopkeeper account.',
    };
  }
  const current = existingRows[0];

  if (actor.shopId && current.shopId !== actor.shopId) {
    if (actor.role === 'seller') {
      await writeAuditLog({
        shopId: actor.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'customer',
        entityId: customerId,
        newValues: { recordShopId: current.shopId, actorShopId: actor.shopId },
        ipAddress: ipAddress || null,
      }).catch(() => {});
    }
    return {
      ok: false as const,
      status: 403,
      code: 'CROSS_SHOP_ACCESS_DENIED',
      error: 'Access denied: Customer belongs to another shop.',
    };
  }

  if (current.isWalkIn && input.name !== undefined && input.name.trim() !== current.name) {
    return {
      ok: false as const,
      status: 400,
      code: 'WALK_IN_PROTECTED',
      error: 'The default Walk-in Customer name cannot be renamed',
    };
  }

  if (input.customerCode !== undefined && input.customerCode.trim().toUpperCase() !== current.customerCode) {
    if (actor.role !== 'owner') {
      return {
        ok: false as const,
        status: 403,
        code: 'FORBIDDEN',
        error: 'Only the Shop Owner can modify customer codes',
      };
    }
    if (current.isWalkIn) {
      return {
        ok: false as const,
        status: 400,
        code: 'WALK_IN_PROTECTED',
        error: 'The Walk-in Customer code cannot be changed',
      };
    }
  }

  const nextCode =
    input.customerCode !== undefined
      ? input.customerCode.trim().toUpperCase()
      : current.customerCode;

  if (nextCode && nextCode !== current.customerCode) {
    const dupCode = await db
      .select({ id: customers.id, name: customers.name })
      .from(customers)
      .where(
        and(
          eq(customers.shopId, current.shopId),
          eq(customers.customerCode, nextCode),
          ne(customers.id, customerId)
        )
      )
      .limit(1);
    if (dupCode.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_CUSTOMER_CODE',
        error: `Customer code ${nextCode} is already in use by ${dupCode[0].name} in this shop`,
      };
    }
  }

  const nextPhone = input.phone !== undefined ? input.phone?.trim() || null : current.phone;
  const nextNormalizedPhone =
    input.phone !== undefined ? normalizeCustomerPhone(nextPhone) : current.normalizedPhone;

  const nextAltPhone =
    input.alternatePhone !== undefined
      ? input.alternatePhone?.trim() || null
      : current.alternatePhone;
  const nextNormalizedAltPhone =
    input.alternatePhone !== undefined
      ? normalizeCustomerPhone(nextAltPhone)
      : current.normalizedAlternatePhone;

  const nextCnic = input.cnic !== undefined ? formatCustomerCnic(input.cnic) : current.cnic;
  const nextNormalizedCnic =
    input.cnic !== undefined ? normalizeCustomerCnic(input.cnic) : current.normalizedCnic;

  if (nextNormalizedPhone) {
    const duplicate = await db
      .select({ id: customers.id, name: customers.name })
      .from(customers)
      .where(
        and(
          eq(customers.shopId, current.shopId),
          eq(customers.normalizedPhone, nextNormalizedPhone),
          ne(customers.id, customerId)
        )
      )
      .limit(1);

    if (duplicate.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_PHONE',
        error: `Another customer (${duplicate[0].name}) already uses this phone number in this shop`,
      };
    }
  }

  if (nextNormalizedCnic) {
    const dupCnic = await db
      .select({ id: customers.id, name: customers.name })
      .from(customers)
      .where(
        and(
          eq(customers.shopId, current.shopId),
          eq(customers.normalizedCnic, nextNormalizedCnic),
          ne(customers.id, customerId)
        )
      )
      .limit(1);

    if (dupCnic.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_CNIC',
        error: `Another customer (${dupCnic[0].name}) already uses this CNIC in this shop`,
      };
    }
  }

  try {
    return await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, current.shopId, actor);
      const [updated] = await tx
        .update(customers)
        .set({
          customerCode: nextCode,
          name: input.name !== undefined ? input.name.trim() : current.name,
          phone: nextPhone,
          normalizedPhone: nextNormalizedPhone,
          alternatePhone: nextAltPhone,
          normalizedAlternatePhone: nextNormalizedAltPhone,
          cnic: nextCnic,
          normalizedCnic: nextNormalizedCnic,
          email: input.email !== undefined ? input.email?.trim() || null : current.email,
          address: input.address !== undefined ? input.address?.trim() || null : current.address,
          city: input.city !== undefined ? input.city?.trim() || null : current.city,
          notes: input.notes !== undefined ? input.notes?.trim() || null : current.notes,
          updatedAt: new Date(),
        })
        .where(eq(customers.id, customerId))
        .returning();

      await writeAuditLog(
        {
          shopId: current.shopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'CUSTOMER_UPDATED',
          entityType: 'customer',
          entityId: customerId,
          previousValues: current,
          newValues: updated,
          ipAddress: ipAddress || null,
        },
        tx
      );

      return { ok: true as const, customer: updated };
    });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    if (isUniqueConstraintError(err)) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_CUSTOMER',
        error: 'Phone number, CNIC, or customer code conflicts with another customer record in this shop',
      };
    }
    throw err;
  }
}

export async function setCustomerStatus(
  actor: CustomerActor,
  customerId: number,
  targetStatus: 'active' | 'inactive',
  ipAddress?: string | null
) {
  if (actor.role !== 'owner') {
    return {
      ok: false as const,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Only the Shop Owner can activate or deactivate customer accounts',
    };
  }

  const db = getRuntimeDb();
  const { customers } = getRuntimeTables();
  const rows = await db
    .select()
    .from(customers)
    .where(eq(customers.id, customerId))
    .limit(1);

  if (rows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Customer not found' };
  }

  const current = rows[0];
  if (actor.shopId && current.shopId !== actor.shopId) {
    return {
      ok: false as const,
      status: 403,
      code: 'CROSS_SHOP_ACCESS_DENIED',
      error: 'Access denied: Customer belongs to another shop.',
    };
  }

  if (current.isWalkIn && targetStatus === 'inactive') {
    return {
      ok: false as const,
      status: 400,
      code: 'WALK_IN_PROTECTED',
      error: 'The default Walk-in Customer cannot be deactivated',
    };
  }

  if (current.mergedIntoCustomerId && targetStatus === 'active') {
    return {
      ok: false as const,
      status: 400,
      code: 'MERGED_CUSTOMER_LOCKED',
      error: 'This duplicate profile was merged into another customer and cannot be reactivated',
    };
  }

  if (current.status === targetStatus) {
    return { ok: true as const, customer: current };
  }

  try {
    return await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, current.shopId, actor);
      const [updated] = await tx
        .update(customers)
        .set({ status: targetStatus, updatedAt: new Date() })
        .where(eq(customers.id, customerId))
        .returning();

      await writeAuditLog(
        {
          shopId: current.shopId,
          userId: actor.id,
          userRole: actor.role,
          action: targetStatus === 'inactive' ? 'CUSTOMER_DEACTIVATED' : 'CUSTOMER_ACTIVATED',
          entityType: 'customer',
          entityId: customerId,
          previousValues: { status: current.status },
          newValues: { status: updated.status },
          ipAddress: ipAddress || null,
        },
        tx
      );

      return { ok: true as const, customer: updated };
    });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    throw err;
  }
}

export async function getCustomerProfile(actor: CustomerActor, customerId: number) {
  const db = getRuntimeDb();
  const {
    customerNotes,
    customers,
    invoices,
    orderItems,
    orders,
    payments,
    products,
    refunds,
    returnItems,
    returns,
    shops,
    users,
  } = getRuntimeTables();
  const rows = await db
    .select({
      customer: customers,
      shopCode: shops.code,
      shopName: shops.name,
    })
    .from(customers)
    .leftJoin(shops, eq(customers.shopId, shops.id))
    .where(eq(customers.id, customerId))
    .limit(1);
  if (rows.length === 0) return null;

  const customer = rows[0].customer;
  const shopCode = rows[0].shopCode;
  const shopName = rows[0].shopName;

  if (actor.shopId && customer.shopId !== actor.shopId) {
    if (actor.role === 'seller') {
      await writeAuditLog({
        shopId: actor.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'customer',
        entityId: customerId,
        newValues: { recordShopId: customer.shopId, actorShopId: actor.shopId },
        ipAddress: actor.ipAddress ?? null,
      }).catch(() => {});
    }
    throw new ShopAccessError(
      403,
      'CROSS_SHOP_ACCESS_DENIED',
      'Access denied: Customer belongs to another shop.'
    );
  }

  const isSeller = actor.role === 'seller';

  let mergedIntoCustomer: { id: number; customerCode: string | null; name: string } | null = null;
  if (customer.mergedIntoCustomerId) {
    const [target] = await db
      .select({
        id: customers.id,
        customerCode: customers.customerCode,
        name: customers.name,
      })
      .from(customers)
      .where(eq(customers.id, customer.mergedIntoCustomerId))
      .limit(1);
    mergedIntoCustomer = target || null;
  }

  const [rawOrders, rawReturns, rawPayments, rawRefunds, rawNotes, udharPolicy] = await Promise.all([
    db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        invoiceNumber: orders.invoiceNumber,
        customerId: orders.customerId,
        customerCnicSnapshot: orders.customerCnicSnapshot,
        sellerId: orders.sellerId,
        sellerName: users.fullName,
        subtotalPaisa: orders.subtotalPaisa,
        discountPaisa: orders.discountPaisa,
        extraChargesPaisa: orders.extraChargesPaisa,
        grandTotalPaisa: orders.grandTotalPaisa,
        paidAmountPaisa: orders.paidAmountPaisa,
        returnedAmountPaisa: orders.returnedAmountPaisa,
        udharFeeChargedPaisa: orders.udharFeeChargedPaisa,
        udharFeePaidPaisa: orders.udharFeePaidPaisa,
        udharFeeWaivedPaisa: orders.udharFeeWaivedPaisa,
        paymentStatus: orders.paymentStatus,
        paymentMethodSummary: orders.paymentMethodSummary,
        returnStatus: orders.returnStatus,
        orderStatus: orders.orderStatus,
        notes: orders.notes,
        soldAt: orders.soldAt,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .leftJoin(users, eq(orders.sellerId, users.id))
      .where(eq(orders.customerId, customerId))
      .orderBy(desc(orders.soldAt), desc(orders.id)),
    db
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
        createdAt: returns.createdAt,
      })
      .from(returns)
      .leftJoin(users, eq(returns.sellerId, users.id))
      .where(eq(returns.customerId, customerId))
      .orderBy(desc(returns.createdAt), desc(returns.id)),
    db
      .select({
        id: payments.id,
        paymentNumber: payments.paymentNumber,
        referenceType: payments.referenceType,
        orderId: payments.orderId,
        returnId: payments.returnId,
        paymentMethod: payments.paymentMethod,
        transactionType: payments.transactionType,
        entryType: payments.entryType,
        amountPaisa: payments.amountPaisa,
        lateFeePortionPaisa: payments.lateFeePortionPaisa,
        referenceNumber: payments.referenceNumber,
        sellerId: payments.sellerId,
        userId: payments.userId,
        userName: users.fullName,
        notes: payments.notes,
        receivedAt: payments.receivedAt,
        createdAt: payments.createdAt,
      })
      .from(payments)
      .leftJoin(users, eq(payments.userId, users.id))
      .where(eq(payments.customerId, customerId))
      .orderBy(desc(payments.receivedAt), desc(payments.id)),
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
      })
      .from(refunds)
      .leftJoin(users, eq(refunds.processedByUserId, users.id))
      .where(eq(refunds.customerId, customerId))
      .orderBy(desc(refunds.refundedAt), desc(refunds.id)),
    db
      .select({
        id: customerNotes.id,
        customerId: customerNotes.customerId,
        noteType: customerNotes.noteType,
        note: customerNotes.note,
        isPrivate: customerNotes.isPrivate,
        relatedProductId: customerNotes.relatedProductId,
        relatedProductName: products.name,
        relatedProductSku: products.sku,
        createdBy: customerNotes.createdBy,
        authorName: users.fullName,
        authorRole: users.role,
        createdAt: customerNotes.createdAt,
      })
      .from(customerNotes)
      .leftJoin(users, eq(customerNotes.createdBy, users.id))
      .leftJoin(products, eq(customerNotes.relatedProductId, products.id))
      .where(eq(customerNotes.customerId, customerId))
      .orderBy(desc(customerNotes.createdAt), desc(customerNotes.id)),
    loadUdharPolicy(db),
  ]);

  const visibleOrders = rawOrders;
  const visibleOrderIds = visibleOrders.map((o) => o.id);

  const visibleReturns = rawReturns;
  const visibleReturnIds = visibleReturns.map((r) => r.id);

  const visiblePayments = rawPayments;

  const visibleRefunds = rawRefunds;

  // Shopkeepers NEVER see private Owner notes
  const visibleNotes = isSeller
    ? rawNotes.filter((n) => !n.isPrivate && n.noteType !== 'private_owner')
    : rawNotes;

  const [orderItemsRows, invoiceRows, returnItemsRows, refundedOutMap] = await Promise.all([
    visibleOrderIds.length > 0
      ? db
          .select({
            id: orderItems.id,
            orderId: orderItems.orderId,
            productId: orderItems.productId,
            productNameSnapshot: orderItems.productNameSnapshot,
            skuSnapshot: orderItems.skuSnapshot,
            unitSnapshot: orderItems.unitSnapshot,
            quantity: orderItems.quantity,
            returnedQty: orderItems.returnedQty,
            unitSellingPricePaisa: orderItems.unitSellingPricePaisa,
            lineSubtotalPaisa: orderItems.lineSubtotalPaisa,
            allocatedDiscountPaisa: orderItems.allocatedDiscountPaisa,
            netLineTotalPaisa: orderItems.netLineTotalPaisa,
          })
          .from(orderItems)
          .where(inArray(orderItems.orderId, visibleOrderIds))
          .orderBy(asc(orderItems.id))
      : Promise.resolve([]),
    visibleOrderIds.length > 0
      ? db
          .select({ id: invoices.id, orderId: invoices.orderId, invoiceNumber: invoices.invoiceNumber })
          .from(invoices)
          .where(inArray(invoices.orderId, visibleOrderIds))
      : Promise.resolve([]),
    visibleReturnIds.length > 0
      ? db
          .select({
            id: returnItems.id,
            returnId: returnItems.returnId,
            productId: returnItems.productId,
            productNameSnapshot: returnItems.productNameSnapshot,
            skuSnapshot: returnItems.skuSnapshot,
            quantity: returnItems.quantity,
            refundAmountPaisa: returnItems.refundAmountPaisa,
            disposition: returnItems.disposition,
          })
          .from(returnItems)
          .where(inArray(returnItems.returnId, visibleReturnIds))
          .orderBy(asc(returnItems.id))
      : Promise.resolve([]),
    visibleOrderIds.length > 0 ? getRefundedOutByOrderMap(visibleOrderIds) : Promise.resolve(new Map()),
  ]);

  const itemsByOrder = new Map<number, typeof orderItemsRows>();
  for (const item of orderItemsRows) {
    const arr = itemsByOrder.get(item.orderId) || [];
    arr.push(item);
    itemsByOrder.set(item.orderId, arr);
  }

  const invoiceByOrder = new Map<number, { id: number; invoiceNumber: string }>();
  for (const inv of invoiceRows) {
    invoiceByOrder.set(inv.orderId, inv);
  }

  const itemsByReturn = new Map<number, typeof returnItemsRows>();
  for (const ri of returnItemsRows) {
    const arr = itemsByReturn.get(ri.returnId) || [];
    arr.push(ri);
    itemsByReturn.set(ri.returnId, arr);
  }

  const refundsByReturn = new Map<number, typeof visibleRefunds>();
  for (const rf of visibleRefunds) {
    const arr = refundsByReturn.get(rf.returnId) || [];
    arr.push(rf);
    refundsByReturn.set(rf.returnId, arr);
  }

  const orderNumMap = new Map(visibleOrders.map((o) => [o.id, o]));

  let orderCount = 0;
  let grossPurchasesPaisa = 0;
  let discountsReceivedPaisa = 0;
  let totalReturnsPaisa = 0;
  let netPurchasesPaisa = 0;
  let totalPaymentsMadePaisa = 0;
  let grossPaymentsReceivedPaisa = 0;
  let refundedOutPaisa = 0;
  let outstandingBalancePaisa = 0;
  let overdueOrderCount = 0;
  let totalLateFeesDuePaisa = 0;
  let totalLateFeesPaidPaisa = 0;
  let totalLateFeesWaivedPaisa = 0;
  let lastPurchaseDate: Date | null = null;

  const enrichedOrders = visibleOrders.map((o) => {
    const orderRefundedOut = refundedOutMap.get(o.id) || 0;
    const netAmountPaisa =
      o.orderStatus === 'cancelled'
        ? 0
        : Math.max(0, o.grandTotalPaisa - o.returnedAmountPaisa);
    const effectivePaidPaisa =
      o.orderStatus === 'cancelled'
        ? 0
        : Math.max(0, o.paidAmountPaisa - orderRefundedOut);
    const remainingBalancePaisa =
      o.orderStatus === 'cancelled'
        ? 0
        : Math.max(0, netAmountPaisa - effectivePaidPaisa);

    const udhar = computeUdharLateCharge({
      grandTotalPaisa: o.grandTotalPaisa,
      returnedAmountPaisa: o.returnedAmountPaisa,
      paidAmountPaisa: effectivePaidPaisa,
      orderStatus: o.orderStatus,
      soldAt: o.soldAt || o.createdAt,
      udharFeePaidPaisa: o.udharFeePaidPaisa,
      udharFeeWaivedPaisa: o.udharFeeWaivedPaisa,
      policy: udharPolicy,
    });

    if (o.orderStatus !== 'cancelled') {
      orderCount += 1;
      grossPurchasesPaisa += o.grandTotalPaisa;
      discountsReceivedPaisa += o.discountPaisa;
      totalReturnsPaisa += o.returnedAmountPaisa;
      netPurchasesPaisa += netAmountPaisa;
      totalPaymentsMadePaisa += effectivePaidPaisa;
      grossPaymentsReceivedPaisa += o.paidAmountPaisa;
      refundedOutPaisa += orderRefundedOut;
      outstandingBalancePaisa += remainingBalancePaisa;
      totalLateFeesDuePaisa += udhar.outstandingLateFeePaisa;
      totalLateFeesPaidPaisa += udhar.udharFeePaidPaisa;
      totalLateFeesWaivedPaisa += udhar.udharFeeWaivedPaisa;
      if (udhar.isOverdue) {
        overdueOrderCount += 1;
      }
      const d = o.soldAt || o.createdAt;
      if (!lastPurchaseDate || d > lastPurchaseDate) {
        lastPurchaseDate = d;
      }
    }

    const inv = invoiceByOrder.get(o.id);
    return {
      ...o,
      invoiceId: inv?.id ?? null,
      netAmountPaisa,
      effectivePaidPaisa,
      refundedOutPaisa: orderRefundedOut,
      remainingBalancePaisa,
      udhar,
      items: itemsByOrder.get(o.id) || [],
    };
  });

  let lastPaymentDate: Date | null = null;
  const enrichedPayments = visiblePayments.map((p) => {
    if (
      ['sale_payment', 'partial_payment'].includes(p.transactionType) &&
      (!lastPaymentDate || p.receivedAt > lastPaymentDate)
    ) {
      lastPaymentDate = p.receivedAt;
    }
    const ord = p.orderId ? orderNumMap.get(p.orderId) : undefined;
    return {
      ...p,
      orderNumber: ord?.orderNumber || null,
      invoiceNumber: ord?.invoiceNumber || null,
    };
  });

  const enrichedReturns = visibleReturns.map((r) => ({
    ...r,
    remainingRefundablePaisa: Math.max(0, r.totalRefundPaisa - r.refundedAmountPaisa),
    items: itemsByReturn.get(r.id) || [],
    refunds: refundsByReturn.get(r.id) || [],
  }));

  const averageOrderValuePaisa =
    orderCount > 0 ? Math.round(netPurchasesPaisa / orderCount) : 0;

  return {
    customer: {
      ...customer,
      shopCode,
      shopName,
      mergedIntoCustomer,
    },
    udharPolicy,
    statsScope: 'shop_wide',
    summary: {
      orderCount,
      grossPurchasesPaisa,
      totalPurchasesPaisa: grossPurchasesPaisa,
      discountsReceivedPaisa,
      totalReturnsPaisa,
      netPurchasesPaisa,
      totalPaymentsMadePaisa,
      grossPaymentsReceivedPaisa,
      refundedOutPaisa,
      outstandingBalancePaisa,
      overdueOrderCount,
      totalLateFeesDuePaisa,
      totalLateFeesPaidPaisa,
      totalLateFeesWaivedPaisa,
      totalPayableWithLateFeePaisa: outstandingBalancePaisa + totalLateFeesDuePaisa,
      averageOrderValuePaisa,
      lastPurchaseDate,
      lastPaymentDate,
    },
    orders: enrichedOrders,
    returns: enrichedReturns,
    payments: enrichedPayments,
    refunds: visibleRefunds,
    notes: visibleNotes,
  };
}

export async function addCustomerNote(
  actor: CustomerActor,
  customerId: number,
  input: {
    noteType: string;
    note: string;
    isPrivate?: boolean;
    relatedProductId?: number | null;
  },
  ipAddress?: string | null
) {
  const wantsPrivate = Boolean(input.isPrivate) || input.noteType === 'private_owner';
  if (wantsPrivate && actor.role !== 'owner') {
    return {
      ok: false as const,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Only the Shop Owner can add private owner-only customer notes',
    };
  }

  const db = getRuntimeDb();
  const { customerNotes, customers, products } = getRuntimeTables();
  const custRows = await db
    .select({ id: customers.id, shopId: customers.shopId, name: customers.name })
    .from(customers)
    .where(eq(customers.id, customerId))
    .limit(1);

  if (custRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Customer not found' };
  }

  if (actor.role === 'seller' && (!actor.shopId || actor.shopId <= 0)) {
    return {
      ok: false as const,
      status: 403,
      code: 'SHOP_NOT_ASSIGNED',
      error: 'No active shop is assigned to this shopkeeper account.',
    };
  }

  if (actor.shopId && custRows[0].shopId !== actor.shopId) {
    if (actor.role === 'seller') {
      await writeAuditLog({
        shopId: actor.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'customer',
        entityId: customerId,
        newValues: { recordShopId: custRows[0].shopId, actorShopId: actor.shopId },
        ipAddress: ipAddress || null,
      }).catch(() => {});
    }
    return {
      ok: false as const,
      status: 403,
      code: 'CROSS_SHOP_ACCESS_DENIED',
      error: 'Access denied: Customer belongs to another shop.',
    };
  }

  if (input.relatedProductId) {
    const prodRows = await db
      .select({ id: products.id, shopId: products.shopId })
      .from(products)
      .where(eq(products.id, input.relatedProductId))
      .limit(1);
    if (prodRows.length === 0) {
      return {
        ok: false as const,
        status: 404,
        code: 'PRODUCT_NOT_FOUND',
        error: 'Linked product not found',
      };
    }
    if (prodRows[0].shopId !== custRows[0].shopId) {
      return {
        ok: false as const,
        status: 400,
        code: 'CROSS_SHOP_REFERENCE',
        error: 'Linked product belongs to a different shop',
      };
    }
  }

  try {
    return await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, custRows[0].shopId, actor);
      const [created] = await tx
        .insert(customerNotes)
        .values({
          customerId,
          noteType: input.noteType,
          note: input.note.trim(),
          isPrivate: wantsPrivate,
          relatedProductId: input.relatedProductId ?? null,
          createdBy: actor.id,
        })
        .returning();

      await writeAuditLog(
        {
          shopId: custRows[0].shopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'CUSTOMER_NOTE_ADDED',
          entityType: 'customer',
          entityId: customerId,
          newValues: {
            noteId: created.id,
            noteType: created.noteType,
            isPrivate: created.isPrivate,
            relatedProductId: created.relatedProductId,
          },
          ipAddress: ipAddress || null,
        },
        tx
      );

      return { ok: true as const, note: created };
    });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    throw err;
  }
}

export async function mergeCustomers(
  actor: CustomerActor,
  input: {
    sourceCustomerId: number;
    targetCustomerId: number;
    confirmMerge: true;
    reason?: string | null;
  },
  ipAddress?: string | null
) {
  if (actor.role !== 'owner') {
    return {
      ok: false as const,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Only the Shop Owner can merge duplicate customer records',
    };
  }

  if (input.sourceCustomerId === input.targetCustomerId) {
    return {
      ok: false as const,
      status: 400,
      code: 'SAME_CUSTOMER',
      error: 'Source and target customers must be different',
    };
  }

  const { customerNotes, customers, invoices, orders, payments, refunds, returns } =
    getRuntimeTables();
  try {
    return await runInRuntimeTransaction(async (tx) => {
    const lockedRows = await tx
      .select()
      .from(customers)
      .where(inArray(customers.id, [input.sourceCustomerId, input.targetCustomerId]))
      .orderBy(asc(customers.id));

    const source = lockedRows.find((c) => c.id === input.sourceCustomerId);
    const target = lockedRows.find((c) => c.id === input.targetCustomerId);

    if (!source || !target) {
      return {
        ok: false as const,
        status: 404,
        code: 'NOT_FOUND',
        error: 'Source or target customer not found',
      };
    }

    if (source.shopId !== target.shopId) {
      return {
        ok: false as const,
        status: 400,
        code: 'CROSS_SHOP_MERGE_FORBIDDEN',
        error: 'Cannot merge customers belonging to different shops',
      };
    }

    if (actor.shopId && target.shopId !== actor.shopId) {
      return {
        ok: false as const,
        status: 403,
        code: 'CROSS_SHOP_ACCESS_DENIED',
        error: 'Access denied: Customers belong to another shop.',
      };
    }

    await assertShopActiveForWrite(tx, target.shopId, actor);

    if (source.isWalkIn) {
      return {
        ok: false as const,
        status: 400,
        code: 'WALK_IN_PROTECTED',
        error: 'The default Walk-in Customer cannot be merged as a duplicate source',
      };
    }

    if (source.mergedIntoCustomerId) {
      return {
        ok: false as const,
        status: 400,
        code: 'ALREADY_MERGED',
        error: 'This duplicate customer has already been merged',
      };
    }

    if (target.mergedIntoCustomerId) {
      return {
        ok: false as const,
        status: 400,
        code: 'TARGET_MERGED',
        error: 'Target customer was previously merged into another record; choose the active master profile instead',
      };
    }

    const updatedOrders = await tx
      .update(orders)
      .set({ customerId: target.id })
      .where(eq(orders.customerId, source.id))
      .returning({ id: orders.id });

    const updatedInvoices = await tx
      .update(invoices)
      .set({ customerId: target.id })
      .where(eq(invoices.customerId, source.id))
      .returning({ id: invoices.id });

    const updatedReturns = await tx
      .update(returns)
      .set({ customerId: target.id })
      .where(eq(returns.customerId, source.id))
      .returning({ id: returns.id });

    const updatedRefunds = await tx
      .update(refunds)
      .set({ customerId: target.id })
      .where(eq(refunds.customerId, source.id))
      .returning({ id: refunds.id });

    const updatedPayments = await tx
      .update(payments)
      .set({ customerId: target.id })
      .where(eq(payments.customerId, source.id))
      .returning({ id: payments.id });

    const updatedNotes = await tx
      .update(customerNotes)
      .set({ customerId: target.id })
      .where(eq(customerNotes.customerId, source.id))
      .returning({ id: customerNotes.id });

    const now = new Date();
    const combinedStoreCreditPaisa = (target.storeCreditPaisa || 0) + (source.storeCreditPaisa || 0);

    // Clear normalizedPhone on source BEFORE enriching target so unique index cannot conflict
    const mergedNoteLine = `[Merged ${source.customerCode || `#${source.id}`} (${source.name}) on ${getKarachiDateParts(now).ymdDashed}]`;
    const combinedProfileNotes = [target.notes, source.notes, mergedNoteLine]
      .filter((s) => Boolean(s && s.trim()))
      .join(' · ');

    await tx
      .update(customers)
      .set({
        status: 'inactive',
        mergedIntoCustomerId: target.id,
        storeCreditPaisa: 0,
        normalizedPhone: null,
        normalizedAlternatePhone: null,
        normalizedCnic: null,
        updatedAt: now,
      })
      .where(eq(customers.id, source.id));

    const [updatedTarget] = await tx
      .update(customers)
      .set({
        phone: target.phone || source.phone,
        normalizedPhone: target.normalizedPhone || source.normalizedPhone,
        alternatePhone: target.alternatePhone || source.alternatePhone,
        normalizedAlternatePhone:
          target.normalizedAlternatePhone || source.normalizedAlternatePhone,
        cnic: target.cnic || source.cnic,
        normalizedCnic: target.normalizedCnic || source.normalizedCnic,
        email: target.email || source.email,
        address: target.address || source.address,
        city: target.city || source.city,
        notes: combinedProfileNotes || null,
        storeCreditPaisa: combinedStoreCreditPaisa,
        updatedAt: now,
      })
      .where(eq(customers.id, target.id))
      .returning();

    const transferredCounts = {
      orders: updatedOrders.length,
      invoices: updatedInvoices.length,
      returns: updatedReturns.length,
      refunds: updatedRefunds.length,
      payments: updatedPayments.length,
      notes: updatedNotes.length,
    };

    await tx.insert(customerNotes).values({
      customerId: target.id,
      noteType: 'general',
      note: `Merged duplicate customer ${source.customerCode || `#${source.id}`} (${source.name}${source.phone ? `, ${source.phone}` : ''}) into this profile. Transferred ${transferredCounts.orders} order(s), ${transferredCounts.returns} return(s), ${transferredCounts.payments} payment(s).${input.reason ? ` Reason: ${input.reason}` : ''}`,
      isPrivate: true,
      createdBy: actor.id,
      createdAt: now,
    });

    await writeAuditLog(
      {
        shopId: target.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CUSTOMER_MERGED',
        entityType: 'customer',
        entityId: target.id,
        previousValues: {
          sourceCustomer: {
            id: source.id,
            customerCode: source.customerCode,
            name: source.name,
            phone: source.phone,
            storeCreditPaisa: source.storeCreditPaisa,
          },
          targetStoreCreditBeforePaisa: target.storeCreditPaisa,
        },
        newValues: {
          targetCustomerId: target.id,
          targetCustomerCode: target.customerCode,
          sourceCustomerId: source.id,
          sourceCustomerCode: source.customerCode,
          transferredCounts,
          combinedStoreCreditPaisa,
          reason: input.reason || null,
        },
        ipAddress: ipAddress || null,
      },
      tx
    );

    return {
      ok: true as const,
      targetCustomer: updatedTarget,
      sourceCustomerId: source.id,
      transferredCounts,
    };
  });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    throw err;
  }
}

export async function deleteCustomerSafe(
  actor: CustomerActor,
  customerId: number,
  ipAddress?: string | null
) {
  if (actor.role !== 'owner') {
    return { ok: false as const, status: 403, code: 'FORBIDDEN', error: 'Only the owner can delete customers.' };
  }

  const db = getRuntimeDb();
  const { customerNotes, customers, orders, payments, refunds, returns } = getRuntimeTables();

  const [existing] = await db.select().from(customers).where(eq(customers.id, customerId)).limit(1);
  if (!existing) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Customer not found' };
  }

  if (existing.isWalkIn) {
    return {
      ok: false as const,
      status: 400,
      code: 'WALK_IN_PROTECTED',
      error: 'The default Walk-in Customer cannot be deleted',
    };
  }

  const [[linkedOrder], [linkedReturn], [linkedPayment], [linkedRefund], [linkedMerged]] =
    await Promise.all([
      db.select({ id: orders.id }).from(orders).where(eq(orders.customerId, customerId)).limit(1),
      db.select({ id: returns.id }).from(returns).where(eq(returns.customerId, customerId)).limit(1),
      db.select({ id: payments.id }).from(payments).where(eq(payments.customerId, customerId)).limit(1),
      db.select({ id: refunds.id }).from(refunds).where(eq(refunds.customerId, customerId)).limit(1),
      db
        .select({ id: customers.id })
        .from(customers)
        .where(eq(customers.mergedIntoCustomerId, customerId))
        .limit(1),
    ]);

  if (linkedOrder || linkedReturn || linkedPayment || linkedRefund || linkedMerged) {
    return {
      ok: false as const,
      status: 409,
      code: 'CUSTOMER_IN_USE',
      error: 'Cannot delete customer with linked sales, returns, payments, or merged profiles. Deactivate instead.',
    };
  }

  try {
    await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, existing.shopId, actor);
      await tx.delete(customerNotes).where(eq(customerNotes.customerId, customerId));
      await tx.delete(customers).where(eq(customers.id, customerId));
      await writeAuditLog(
        {
          shopId: existing.shopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'CUSTOMER_DELETED',
          entityType: 'customer',
          entityId: customerId,
          previousValues: existing,
          ipAddress: ipAddress || null,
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

export async function getCustomerReportsAndInsights(params: {
  preset: string;
  start?: string;
  end?: string;
  customerId?: number;
  city?: string;
  balanceStatus?: 'all' | 'has_balance' | 'clear';
  status?: 'all' | 'active' | 'inactive';
  inactiveDaysThreshold?: number;
  shopId?: number | null;
  shopIds?: number[] | null;
}) {
  if (params.shopId && params.shopId > 0) {
    await ensureShopDefaults(params.shopId);
  }
  const bounds = getDateRangeBounds(params.preset, params.start, params.end);
  const inactiveDays = Math.max(7, Math.min(365, params.inactiveDaysThreshold || 30));
  const db = getRuntimeDb();
  const { customers, orders, returns, shops } = getRuntimeTables();
  const cityFilter = (params.city || '').trim().toLowerCase();

  const custCond: SQL | undefined =
    params.shopId && params.shopId > 0
      ? eq(customers.shopId, params.shopId)
      : params.shopIds && params.shopIds.length > 0
      ? inArray(customers.shopId, params.shopIds)
      : undefined;

  const orderCond: SQL | undefined =
    params.shopId && params.shopId > 0
      ? eq(orders.shopId, params.shopId)
      : params.shopIds && params.shopIds.length > 0
      ? inArray(orders.shopId, params.shopIds)
      : undefined;

  const returnCond: SQL | undefined =
    params.shopId && params.shopId > 0
      ? eq(returns.shopId, params.shopId)
      : params.shopIds && params.shopIds.length > 0
      ? inArray(returns.shopId, params.shopIds)
      : undefined;

  const [allCustomers, allOrders, allReturns, refundedOutMap] = await Promise.all([
    db
      .select({
        customer: customers,
        shopCode: shops.code,
        shopName: shops.name,
      })
      .from(customers)
      .leftJoin(shops, eq(customers.shopId, shops.id))
      .where(custCond)
      .orderBy(asc(customers.name), asc(customers.id)),
    db
      .select({
        id: orders.id,
        shopId: orders.shopId,
        customerId: orders.customerId,
        grandTotalPaisa: orders.grandTotalPaisa,
        discountPaisa: orders.discountPaisa,
        returnedAmountPaisa: orders.returnedAmountPaisa,
        paidAmountPaisa: orders.paidAmountPaisa,
        orderStatus: orders.orderStatus,
        soldAt: orders.soldAt,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .where(orderCond),
    db
      .select({
        id: returns.id,
        shopId: returns.shopId,
        customerId: returns.customerId,
        totalRefundPaisa: returns.totalRefundPaisa,
        refundedAmountPaisa: returns.refundedAmountPaisa,
        createdAt: returns.createdAt,
      })
      .from(returns)
      .where(returnCond),
    getRefundedOutByOrderMap(undefined, { shopId: params.shopId, shopIds: params.shopIds }),
  ]);

  // Lifetime stats & current balance per customer (exact CoA 1100 reconciliation parity)
  const lifetimeMap = new Map<
    number,
    {
      orderCount: number;
      netPurchasesPaisa: number;
      outstandingBalancePaisa: number;
      lastPurchaseDate: Date | null;
    }
  >();

  // Period stats per customer (within selected date bounds)
  const periodMap = new Map<
    number,
    {
      orderCount: number;
      grossPurchasesPaisa: number;
      discountsReceivedPaisa: number;
      returnsAmountPaisa: number;
      netPurchasesPaisa: number;
      returnCount: number;
      refundedCashPaisa: number;
      lastPurchaseDate: Date | null;
    }
  >();

  const trendMap = new Map<
    string,
    {
      date: string;
      orderCount: number;
      customerIds: Set<number>;
      grossSalesPaisa: number;
      returnsPaisa: number;
      netSalesPaisa: number;
    }
  >();

  for (const o of allOrders) {
    if (o.orderStatus === 'cancelled') continue;
    const purchaseDate = o.soldAt || o.createdAt;
    const refundedOut = refundedOutMap.get(o.id) || 0;
    const netOrderTotal = Math.max(0, o.grandTotalPaisa - o.returnedAmountPaisa);
    const effectivePaid = Math.max(0, o.paidAmountPaisa - refundedOut);
    const outstanding = Math.max(0, netOrderTotal - effectivePaid);

    const life = lifetimeMap.get(o.customerId) || {
      orderCount: 0,
      netPurchasesPaisa: 0,
      outstandingBalancePaisa: 0,
      lastPurchaseDate: null,
    };
    life.orderCount += 1;
    life.netPurchasesPaisa += netOrderTotal;
    life.outstandingBalancePaisa += outstanding;
    if (!life.lastPurchaseDate || purchaseDate > life.lastPurchaseDate) {
      life.lastPurchaseDate = purchaseDate;
    }
    lifetimeMap.set(o.customerId, life);

    if (purchaseDate >= bounds.start && purchaseDate <= bounds.end) {
      const per = periodMap.get(o.customerId) || {
        orderCount: 0,
        grossPurchasesPaisa: 0,
        discountsReceivedPaisa: 0,
        returnsAmountPaisa: 0,
        netPurchasesPaisa: 0,
        returnCount: 0,
        refundedCashPaisa: 0,
        lastPurchaseDate: null,
      };
      per.orderCount += 1;
      per.grossPurchasesPaisa += o.grandTotalPaisa;
      per.discountsReceivedPaisa += o.discountPaisa;
      per.returnsAmountPaisa += o.returnedAmountPaisa;
      per.netPurchasesPaisa += netOrderTotal;
      if (!per.lastPurchaseDate || purchaseDate > per.lastPurchaseDate) {
        per.lastPurchaseDate = purchaseDate;
      }
      periodMap.set(o.customerId, per);

      const ymd = getKarachiDateParts(purchaseDate).ymdDashed;
      const tr = trendMap.get(ymd) || {
        date: ymd,
        orderCount: 0,
        customerIds: new Set<number>(),
        grossSalesPaisa: 0,
        returnsPaisa: 0,
        netSalesPaisa: 0,
      };
      tr.orderCount += 1;
      tr.customerIds.add(o.customerId);
      tr.grossSalesPaisa += o.grandTotalPaisa;
      tr.returnsPaisa += o.returnedAmountPaisa;
      tr.netSalesPaisa += netOrderTotal;
      trendMap.set(ymd, tr);
    }
  }

  for (const r of allReturns) {
    if (r.createdAt >= bounds.start && r.createdAt <= bounds.end) {
      const per = periodMap.get(r.customerId) || {
        orderCount: 0,
        grossPurchasesPaisa: 0,
        discountsReceivedPaisa: 0,
        returnsAmountPaisa: 0,
        netPurchasesPaisa: 0,
        returnCount: 0,
        refundedCashPaisa: 0,
        lastPurchaseDate: null,
      };
      per.returnCount += 1;
      per.refundedCashPaisa += r.refundedAmountPaisa;
      periodMap.set(r.customerId, per);
    }
  }

  const nowMs = Date.now();
  const dormantCutoffMs = nowMs - inactiveDays * 86_400_000;

  const filteredCustomers = allCustomers.filter(({ customer: c }) => {
    if (params.customerId && c.id !== params.customerId) return false;
    if (params.status && params.status !== 'all' && c.status !== params.status) return false;
    if (cityFilter && (c.city || '').trim().toLowerCase() !== cityFilter) return false;
    const lifeBal = lifetimeMap.get(c.id)?.outstandingBalancePaisa || 0;
    if (params.balanceStatus === 'has_balance' && lifeBal <= 0) return false;
    if (params.balanceStatus === 'clear' && lifeBal > 0) return false;
    return true;
  });

  const rows = filteredCustomers.map(({ customer: c, shopCode, shopName }) => {
    const life = lifetimeMap.get(c.id) || {
      orderCount: 0,
      netPurchasesPaisa: 0,
      outstandingBalancePaisa: 0,
      lastPurchaseDate: null,
    };
    const per = periodMap.get(c.id) || {
      orderCount: 0,
      grossPurchasesPaisa: 0,
      discountsReceivedPaisa: 0,
      returnsAmountPaisa: 0,
      netPurchasesPaisa: 0,
      returnCount: 0,
      refundedCashPaisa: 0,
      lastPurchaseDate: null,
    };
    const lastPurchaseDateObj = toNullableDateValue(life.lastPurchaseDate);
    const createdAtDateObj = toDateValue(c.createdAt);
    const daysSinceLastPurchase = lastPurchaseDateObj
      ? Math.max(0, Math.floor((nowMs - lastPurchaseDateObj.getTime()) / 86_400_000))
      : null;

    const isDormant =
      !c.isWalkIn &&
      c.status === 'active' &&
      (lastPurchaseDateObj
        ? lastPurchaseDateObj.getTime() < dormantCutoffMs
        : createdAtDateObj.getTime() < dormantCutoffMs);

    return {
      id: c.id,
      shopId: c.shopId,
      shopCode,
      shopName,
      customerCode: c.customerCode,
      name: c.name,
      phone: c.phone,
      city: c.city,
      status: c.status,
      isWalkIn: c.isWalkIn,
      storeCreditPaisa: c.storeCreditPaisa,
      lifetimeOrderCount: life.orderCount,
      lifetimeNetPurchasesPaisa: life.netPurchasesPaisa,
      outstandingBalancePaisa: life.outstandingBalancePaisa,
      lastPurchaseDate: life.lastPurchaseDate,
      daysSinceLastPurchase,
      isDormant,
      periodOrderCount: per.orderCount,
      periodGrossPurchasesPaisa: per.grossPurchasesPaisa,
      periodDiscountsPaisa: per.discountsReceivedPaisa,
      periodReturnsPaisa: per.returnsAmountPaisa,
      periodNetPurchasesPaisa: per.netPurchasesPaisa,
      periodReturnCount: per.returnCount,
      periodRefundedCashPaisa: per.refundedCashPaisa,
      averageOrderValuePaisa:
        per.orderCount > 0 ? Math.round(per.netPurchasesPaisa / per.orderCount) : 0,
    };
  });

  // Also recompute trend strictly across filtered customer IDs when customer/city/status filters apply
  const filteredIdSet = new Set(filteredCustomers.map(({ customer: c }) => c.id));
  const filteredTrendMap = new Map<
    string,
    {
      date: string;
      orderCount: number;
      customerIds: Set<number>;
      grossSalesPaisa: number;
      returnsPaisa: number;
      netSalesPaisa: number;
    }
  >();
  for (const o of allOrders) {
    if (o.orderStatus === 'cancelled' || !filteredIdSet.has(o.customerId)) continue;
    const d = o.soldAt || o.createdAt;
    if (d < bounds.start || d > bounds.end) continue;
    const ymd = getKarachiDateParts(d).ymdDashed;
    const tr = filteredTrendMap.get(ymd) || {
      date: ymd,
      orderCount: 0,
      customerIds: new Set<number>(),
      grossSalesPaisa: 0,
      returnsPaisa: 0,
      netSalesPaisa: 0,
    };
    tr.orderCount += 1;
    tr.customerIds.add(o.customerId);
    tr.grossSalesPaisa += o.grandTotalPaisa;
    tr.returnsPaisa += o.returnedAmountPaisa;
    tr.netSalesPaisa += Math.max(0, o.grandTotalPaisa - o.returnedAmountPaisa);
    filteredTrendMap.set(ymd, tr);
  }

  const mostFrequentCustomers = [...rows]
    .filter((r) => r.periodOrderCount > 0)
    .sort((a, b) => b.periodOrderCount - a.periodOrderCount || b.periodNetPurchasesPaisa - a.periodNetPurchasesPaisa)
    .slice(0, 15);

  const highestPurchasingCustomers = [...rows]
    .filter((r) => r.periodNetPurchasesPaisa > 0)
    .sort((a, b) => b.periodNetPurchasesPaisa - a.periodNetPurchasesPaisa || b.periodOrderCount - a.periodOrderCount)
    .slice(0, 15);

  const recentlyActiveCustomers = [...rows]
    .filter((r) => r.lastPurchaseDate !== null)
    .sort(
      (a, b) =>
        new Date(b.lastPurchaseDate!).getTime() - new Date(a.lastPurchaseDate!).getTime()
    )
    .slice(0, 15);

  const dormantCustomers = [...rows]
    .filter((r) => r.isDormant)
    .sort((a, b) => (b.daysSinceLastPurchase ?? 9999) - (a.daysSinceLastPurchase ?? 9999))
    .slice(0, 25);

  const customersWithBalances = [...rows]
    .filter((r) => r.outstandingBalancePaisa > 0)
    .sort((a, b) => b.outstandingBalancePaisa - a.outstandingBalancePaisa);

  const frequentReturnsCustomers = [...rows]
    .filter((r) => r.periodReturnCount > 0 || r.periodReturnsPaisa > 0)
    .sort((a, b) => b.periodReturnCount - a.periodReturnCount || b.periodReturnsPaisa - a.periodReturnsPaisa)
    .slice(0, 15);

  const purchaseTrends = Array.from(filteredTrendMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((t) => ({
      date: t.date,
      orderCount: t.orderCount,
      uniqueCustomers: t.customerIds.size,
      grossSalesPaisa: t.grossSalesPaisa,
      returnsPaisa: t.returnsPaisa,
      netSalesPaisa: t.netSalesPaisa,
    }));

  return {
    range: {
      preset: params.preset,
      startYmd: bounds.startYmd,
      endYmd: bounds.endYmd,
      label: bounds.label,
    },
    inactiveDaysThreshold: inactiveDays,
    inactiveRuleDescription: `Active non-walk-in customers with no completed purchase in the last ${inactiveDays} days (or created over ${inactiveDays} days ago with zero orders).`,
    summary: {
      totalCustomers: rows.length,
      activeCustomers: rows.filter((r) => r.status === 'active').length,
      inactiveCustomers: rows.filter((r) => r.status === 'inactive').length,
      dormantCustomersCount: rows.filter((r) => r.isDormant).length,
      customersWithBalanceCount: customersWithBalances.length,
      totalReceivablesPaisa: customersWithBalances.reduce(
        (s, r) => s + r.outstandingBalancePaisa,
        0
      ),
      periodBuyingCustomers: rows.filter((r) => r.periodOrderCount > 0).length,
      repeatCustomersCount: rows.filter((r) => r.lifetimeOrderCount > 1 && !r.isWalkIn).length,
      periodOrdersCount: rows.reduce((s, r) => s + r.periodOrderCount, 0),
      periodGrossSalesPaisa: rows.reduce((s, r) => s + r.periodGrossPurchasesPaisa, 0),
      periodReturnsPaisa: rows.reduce((s, r) => s + r.periodReturnsPaisa, 0),
      periodNetSalesPaisa: rows.reduce((s, r) => s + r.periodNetPurchasesPaisa, 0),
    },
    mostFrequentCustomers,
    highestPurchasingCustomers,
    recentlyActiveCustomers,
    dormantCustomers,
    customersWithBalances,
    frequentReturnsCustomers,
    purchaseTrends,
    customers: rows,
  };
}
