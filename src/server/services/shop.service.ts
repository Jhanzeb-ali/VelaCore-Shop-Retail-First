import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { isUniqueConstraintError } from '../../db/dialect.ts';
import { getRuntimeDb, getRuntimeTables, runInRuntimeTransaction } from '../../db/runtime.ts';
import { ensureShopDefaults } from '../format.ts';
import { writeAuditLog } from '../security.ts';
import { revokeAllUserSessions } from '../lib/auth/session.ts';
import { ensureShopNotificationDefaults } from './notification.service.ts';

export type ShopStatus = 'active' | 'inactive' | 'archived';

function normalizeShopName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeShopCode(code: string): string {
  return code
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '');
}

export async function listShops(options: {
  includeArchived?: boolean;
  search?: string;
} = {}) {
  const db = getRuntimeDb();
  const { orders, products, returns, shops, users } = getRuntimeTables();

  const [countRow] = await db.select({ cnt: sql<number>`COUNT(*)` }).from(shops);
  if (Number(countRow?.cnt ?? 0) === 0) {
    await ensureShopDefaults(1);
  }

  const shopRows = await db
    .select()
    .from(shops)
    .where(options.includeArchived ? undefined : ne(shops.status, 'archived'))
    .orderBy(asc(shops.id));

  const q = options.search?.trim().toLowerCase() || '';
  const filtered = q
    ? shopRows.filter((s) => {
        const hay = `${s.code} ${s.name} ${s.city || ''} ${s.area || ''} ${s.address || ''} ${s.phone || ''}`.toLowerCase();
        return hay.includes(q);
      })
    : shopRows;

  const [sellerCounts, productCounts, orderStats, returnStats] = await Promise.all([
    db
      .select({
        shopId: users.assignedShopId,
        totalSellers: sql<number>`COUNT(*)`,
        activeSellers: sql<number>`SUM(CASE WHEN ${users.isActive} = 1 THEN 1 ELSE 0 END)`,
      })
      .from(users)
      .where(eq(users.role, 'seller'))
      .groupBy(users.assignedShopId),
    db
      .select({
        shopId: products.shopId,
        totalProducts: sql<number>`COUNT(*)`,
        activeProducts: sql<number>`SUM(CASE WHEN ${products.status} = 'active' THEN 1 ELSE 0 END)`,
      })
      .from(products)
      .groupBy(products.shopId),
    db
      .select({
        shopId: orders.shopId,
        orderCount: sql<number>`COUNT(*)`,
        grossSalesPaisa: sql<number>`COALESCE(SUM(${orders.grandTotalPaisa}), 0)`,
      })
      .from(orders)
      .where(ne(orders.orderStatus, 'cancelled'))
      .groupBy(orders.shopId),
    db
      .select({
        shopId: returns.shopId,
        returnsPaisa: sql<number>`COALESCE(SUM(${returns.totalRefundPaisa}), 0)`,
      })
      .from(returns)
      .groupBy(returns.shopId),
  ]);

  const sellerMap = new Map(sellerCounts.map((r) => [r.shopId, r]));
  const productMap = new Map(productCounts.map((r) => [r.shopId, r]));
  const orderMap = new Map(orderStats.map((r) => [r.shopId, r]));
  const returnMap = new Map(returnStats.map((r) => [r.shopId, r]));

  return filtered.map((shop) => {
    const s = sellerMap.get(shop.id);
    const p = productMap.get(shop.id);
    const o = orderMap.get(shop.id);
    const r = returnMap.get(shop.id);
    const grossSalesPaisa = Number(o?.grossSalesPaisa ?? 0);
    const returnsPaisa = Number(r?.returnsPaisa ?? 0);
    return {
      ...shop,
      sellerCount: Number(s?.totalSellers ?? 0),
      activeSellerCount: Number(s?.activeSellers ?? 0),
      productCount: Number(p?.totalProducts ?? 0),
      activeProductCount: Number(p?.activeProducts ?? 0),
      orderCount: Number(o?.orderCount ?? 0),
      grossSalesPaisa,
      returnsPaisa,
      netSalesPaisa: grossSalesPaisa - returnsPaisa,
    };
  });
}

export async function getShopById(shopId: number) {
  const db = getRuntimeDb();
  const { customers, expenses, products, shopSettings, shops, stockPurchases, users } = getRuntimeTables();

  const [shop] = await db.select().from(shops).where(eq(shops.id, shopId)).limit(1);
  if (!shop) return null;

  const [[settings], assignedUsers, [productCount], [customerCount], [purchaseCount], [expenseCount]] =
    await Promise.all([
      db.select().from(shopSettings).where(eq(shopSettings.shopId, shopId)).limit(1),
      db
        .select({
          id: users.id,
          username: users.username,
          fullName: users.fullName,
          phone: users.phone,
          isActive: users.isActive,
          lastLoginAt: users.lastLoginAt,
        })
        .from(users)
        .where(and(eq(users.role, 'seller'), eq(users.assignedShopId, shopId))),
      db
        .select({ count: sql<number>`COUNT(*)` })
        .from(products)
        .where(eq(products.shopId, shopId)),
      db
        .select({ count: sql<number>`COUNT(*)` })
        .from(customers)
        .where(and(eq(customers.shopId, shopId), eq(customers.isWalkIn, false))),
      db
        .select({ count: sql<number>`COUNT(*)` })
        .from(stockPurchases)
        .where(eq(stockPurchases.shopId, shopId)),
      db
        .select({ count: sql<number>`COUNT(*)` })
        .from(expenses)
        .where(eq(expenses.shopId, shopId)),
    ]);

  return {
    ...shop,
    settings: settings ?? null,
    assignedShopkeepers: assignedUsers,
    counts: {
      products: Number(productCount?.count ?? 0),
      customers: Number(customerCount?.count ?? 0),
      purchases: Number(purchaseCount?.count ?? 0),
      expenses: Number(expenseCount?.count ?? 0),
      shopkeepers: assignedUsers.length,
    },
  };
}

export async function createShop(
  actor: { id: number; role: string },
  input: {
    name: string;
    code?: string | null;
    city?: string | null;
    area?: string | null;
    address: string;
    phone?: string | null;
    email?: string | null;
    notes?: string | null;
  },
  ipAddress?: string | null
) {
  const cleanName = input.name.trim().replace(/\s+/g, ' ');
  if (!cleanName || cleanName.length < 2) {
    return { ok: false as const, status: 400, code: 'INVALID_NAME', error: 'Shop name is required (min 2 characters).' };
  }
  const normalizedName = normalizeShopName(cleanName);
  const { shops } = getRuntimeTables();

  try {
    const created = await runInRuntimeTransaction(async (tx) => {
      const existingAll = await tx.select({ id: shops.id, code: shops.code, normalizedName: shops.normalizedName }).from(shops);
      if (existingAll.some((s) => s.normalizedName === normalizedName)) {
        return { duplicateName: true as const };
      }

      let finalCode = input.code ? normalizeShopCode(input.code) : '';
      if (!finalCode) {
        let nextNum = existingAll.length + 1;
        for (const s of existingAll) {
          const match = /^SHP-(\d+)$/i.exec(s.code);
          if (match) {
            const parsed = parseInt(match[1], 10);
            if (parsed >= nextNum) nextNum = parsed + 1;
          }
        }
        finalCode = `SHP-${String(nextNum).padStart(3, '0')}`;
      }

      const [shopRow] = await tx
        .insert(shops)
        .values({
          code: finalCode,
          name: cleanName,
          normalizedName,
          city: input.city?.trim() || null,
          area: input.area?.trim() || null,
          address: input.address.trim() || `${input.city?.trim() || 'Pakistan'}`,
          phone: input.phone?.trim() || null,
          email: input.email?.trim().toLowerCase() || null,
          status: 'active',
          isPrimary: existingAll.length === 0,
          notes: input.notes?.trim() || null,
          createdByUserId: actor.id,
        })
        .returning();

      await ensureShopDefaults(shopRow.id, tx);
      await ensureShopNotificationDefaults(tx, shopRow.id);

      await writeAuditLog(
        {
          shopId: shopRow.id,
          userId: actor.id,
          userRole: actor.role,
          action: 'SHOP_CREATED',
          entityType: 'shop',
          entityId: shopRow.id,
          newValues: {
            code: shopRow.code,
            name: shopRow.name,
            city: shopRow.city,
            area: shopRow.area,
          },
          ipAddress: ipAddress ?? null,
        },
        tx
      );

      return { duplicateName: false as const, shop: shopRow };
    });

    if (created.duplicateName) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SHOP_NAME',
        error: 'A shop with this name already exists.',
      };
    }

    return { ok: true as const, shop: created.shop };
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SHOP',
        error: 'Shop name or code is already in use.',
      };
    }
    throw error;
  }
}

export async function updateShop(
  actor: { id: number; role: string },
  shopId: number,
  input: {
    name?: string;
    city?: string | null;
    area?: string | null;
    address?: string;
    phone?: string | null;
    email?: string | null;
    notes?: string | null;
  },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { shopSettings, shops } = getRuntimeTables();

  const [existing] = await db.select().from(shops).where(eq(shops.id, shopId)).limit(1);
  if (!existing) {
    return { ok: false as const, status: 404, code: 'SHOP_NOT_FOUND', error: 'Shop not found.' };
  }

  const nextName =
    input.name !== undefined ? input.name.trim().replace(/\s+/g, ' ') : existing.name;
  if (!nextName || nextName.length < 2) {
    return { ok: false as const, status: 400, code: 'INVALID_NAME', error: 'Shop name is required.' };
  }
  const nextNormalized = normalizeShopName(nextName);

  try {
    const updated = await runInRuntimeTransaction(async (tx) => {
      const [dup] = await tx
        .select({ id: shops.id })
        .from(shops)
        .where(and(eq(shops.normalizedName, nextNormalized), ne(shops.id, shopId)))
        .limit(1);
      if (dup) {
        return { duplicateName: true as const };
      }

      const [row] = await tx
        .update(shops)
        .set({
          name: nextName,
          normalizedName: nextNormalized,
          city: input.city !== undefined ? (input.city?.trim() || null) : existing.city,
          area: input.area !== undefined ? (input.area?.trim() || null) : existing.area,
          address: input.address !== undefined ? input.address.trim() : existing.address,
          phone: input.phone !== undefined ? (input.phone?.trim() || null) : existing.phone,
          email: input.email !== undefined ? (input.email?.trim().toLowerCase() || null) : existing.email,
          notes: input.notes !== undefined ? (input.notes?.trim() || null) : existing.notes,
          updatedAt: new Date(),
        })
        .where(eq(shops.id, shopId))
        .returning();

      // Sync basic identity fields to shop_settings for receipts
      await tx
        .update(shopSettings)
        .set({
          shopName: row.name,
          shopAddress: row.address || existing.address,
          ...(row.phone ? { contactNumber: row.phone } : {}),
          ...(input.email !== undefined ? { shopEmail: row.email } : {}),
          updatedAt: new Date(),
        })
        .where(eq(shopSettings.shopId, shopId));

      await writeAuditLog(
        {
          shopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'SHOP_UPDATED',
          entityType: 'shop',
          entityId: shopId,
          previousValues: {
            name: existing.name,
            city: existing.city,
            area: existing.area,
            address: existing.address,
            phone: existing.phone,
          },
          newValues: {
            name: row.name,
            city: row.city,
            area: row.area,
            address: row.address,
            phone: row.phone,
          },
          ipAddress: ipAddress ?? null,
        },
        tx
      );

      return { duplicateName: false as const, shop: row };
    });

    if (updated.duplicateName) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SHOP_NAME',
        error: 'Another shop with this name already exists.',
      };
    }

    return { ok: true as const, shop: updated.shop };
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SHOP_NAME',
        error: 'Another shop with this name already exists.',
      };
    }
    throw error;
  }
}

export async function updateShopStatus(
  actor: { id: number; role: string },
  shopId: number,
  nextStatus: ShopStatus,
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { shops, users } = getRuntimeTables();

  const [existing] = await db.select().from(shops).where(eq(shops.id, shopId)).limit(1);
  if (!existing) {
    return { ok: false as const, status: 404, code: 'SHOP_NOT_FOUND', error: 'Shop not found.' };
  }

  if (existing.status === nextStatus) {
    return { ok: true as const, shop: existing };
  }

  if (nextStatus !== 'active') {
    const otherActive = await db
      .select({ id: shops.id })
      .from(shops)
      .where(and(eq(shops.status, 'active'), ne(shops.id, shopId)))
      .limit(1);
    if (otherActive.length === 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'LAST_ACTIVE_SHOP',
        error: 'At least one active shop must remain open in the system.',
      };
    }
  }

  const updated = await runInRuntimeTransaction(async (tx) => {
    const [row] = await tx
      .update(shops)
      .set({
        status: nextStatus,
        archivedAt: nextStatus === 'archived' ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(eq(shops.id, shopId))
      .returning();

    if (nextStatus !== 'active') {
      const assignedSellers = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.role, 'seller'), eq(users.assignedShopId, shopId)));
      for (const s of assignedSellers) {
        await revokeAllUserSessions(s.id, tx);
      }
    }

    await writeAuditLog(
      {
        shopId,
        userId: actor.id,
        userRole: actor.role,
        action:
          nextStatus === 'active'
            ? 'SHOP_ACTIVATED'
            : nextStatus === 'inactive'
            ? 'SHOP_DEACTIVATED'
            : 'SHOP_ARCHIVED',
        entityType: 'shop',
        entityId: shopId,
        previousValues: { status: existing.status },
        newValues: { status: row.status },
        ipAddress: ipAddress ?? null,
      },
      tx
    );

    return row;
  });

  return { ok: true as const, shop: updated };
}

export async function deleteShopSafe(
  actor: { id: number; role: string },
  shopId: number,
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const {
    auditLogs,
    cashAccountMovements,
    categories,
    customers,
    expenseCategories,
    expenses,
    journalEntries,
    notifications,
    orders,
    ownerActionConfirmations,
    products,
    sessions,
    shopNotificationSettings,
    shopSettings,
    shops,
    stockCounts,
    stockPurchases,
    suppliers,
    uploadedAssets,
    users,
  } = getRuntimeTables();

  const [existing] = await db.select().from(shops).where(eq(shops.id, shopId)).limit(1);
  if (!existing) {
    return { ok: false as const, status: 404, code: 'SHOP_NOT_FOUND', error: 'Shop not found.' };
  }
  if (existing.isPrimary || existing.id === 1) {
    return {
      ok: false as const,
      status: 400,
      code: 'CANNOT_DELETE_PRIMARY_SHOP',
      error: 'The primary shop cannot be deleted.',
    };
  }

  const [
    pCnt,
    cCnt,
    sCnt,
    custCnt,
    oCnt,
    purCnt,
    expCnt,
    jeCnt,
    uCnt,
    scCnt,
    camCnt,
    uaCnt,
    ecCnt,
  ] = await Promise.all([
    db.select({ c: sql<number>`COUNT(*)` }).from(products).where(eq(products.shopId, shopId)),
    db.select({ c: sql<number>`COUNT(*)` }).from(categories).where(eq(categories.shopId, shopId)),
    db.select({ c: sql<number>`COUNT(*)` }).from(suppliers).where(eq(suppliers.shopId, shopId)),
    db
      .select({ c: sql<number>`COUNT(*)` })
      .from(customers)
      .where(and(eq(customers.shopId, shopId), eq(customers.isWalkIn, false))),
    db.select({ c: sql<number>`COUNT(*)` }).from(orders).where(eq(orders.shopId, shopId)),
    db.select({ c: sql<number>`COUNT(*)` }).from(stockPurchases).where(eq(stockPurchases.shopId, shopId)),
    db.select({ c: sql<number>`COUNT(*)` }).from(expenses).where(eq(expenses.shopId, shopId)),
    db.select({ c: sql<number>`COUNT(*)` }).from(journalEntries).where(eq(journalEntries.shopId, shopId)),
    db.select({ c: sql<number>`COUNT(*)` }).from(users).where(eq(users.assignedShopId, shopId)),
    db.select({ c: sql<number>`COUNT(*)` }).from(stockCounts).where(eq(stockCounts.shopId, shopId)),
    db.select({ c: sql<number>`COUNT(*)` }).from(cashAccountMovements).where(eq(cashAccountMovements.shopId, shopId)),
    db.select({ c: sql<number>`COUNT(*)` }).from(uploadedAssets).where(eq(uploadedAssets.shopId, shopId)),
    db.select({ c: sql<number>`COUNT(*)` }).from(expenseCategories).where(eq(expenseCategories.shopId, shopId)),
  ]);

  const totalRefs =
    Number(pCnt[0]?.c ?? 0) +
    Number(cCnt[0]?.c ?? 0) +
    Number(sCnt[0]?.c ?? 0) +
    Number(custCnt[0]?.c ?? 0) +
    Number(oCnt[0]?.c ?? 0) +
    Number(purCnt[0]?.c ?? 0) +
    Number(expCnt[0]?.c ?? 0) +
    Number(jeCnt[0]?.c ?? 0) +
    Number(uCnt[0]?.c ?? 0) +
    Number(scCnt[0]?.c ?? 0) +
    Number(camCnt[0]?.c ?? 0) +
    Number(uaCnt[0]?.c ?? 0) +
    Number(ecCnt[0]?.c ?? 0);

  if (totalRefs > 0) {
    return {
      ok: false as const,
      status: 409,
      code: 'SHOP_HAS_RECORDS',
      error:
        'Cannot delete this shop because it has assigned shopkeepers, products, or transaction history. Archive it instead to safely preserve financial records.',
    };
  }

  await runInRuntimeTransaction(async (tx) => {
    await tx.update(sessions).set({ activeShopId: null }).where(eq(sessions.activeShopId, shopId));
    await tx
      .update(ownerActionConfirmations)
      .set({ shopId: null })
      .where(eq(ownerActionConfirmations.shopId, shopId));
    await tx.update(auditLogs).set({ shopId: null }).where(eq(auditLogs.shopId, shopId));
    await tx.update(notifications).set({ shopId: null }).where(eq(notifications.shopId, shopId));
    await tx.delete(customers).where(and(eq(customers.shopId, shopId), eq(customers.isWalkIn, true)));
    await tx.delete(shopNotificationSettings).where(eq(shopNotificationSettings.shopId, shopId));
    await tx.delete(shopSettings).where(eq(shopSettings.shopId, shopId));
    await tx.delete(shops).where(eq(shops.id, shopId));

    await writeAuditLog(
      {
        shopId: null,
        userId: actor.id,
        userRole: actor.role,
        action: 'SHOP_DELETED',
        entityType: 'shop',
        entityId: shopId,
        previousValues: { code: existing.code, name: existing.name },
        ipAddress: ipAddress ?? null,
      },
      tx
    );
  });

  return { ok: true as const };
}
