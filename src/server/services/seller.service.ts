import { and, asc, desc, eq, gt, isNull, ne, or, sql } from 'drizzle-orm';
import { isUniqueConstraintError } from '../../db/dialect.ts';
import { getRuntimeDb, getRuntimeTables, runInRuntimeTransaction } from '../../db/runtime.ts';
import { writeAuditLog } from '../security.ts';
import { hashPassword, validatePasswordStrength } from '../lib/auth/password.ts';
import { revokeAllUserSessions } from '../lib/auth/session.ts';
import { triggerSecurityEventNotificationSafe } from './notification-triggers.service.ts';

export async function listSellersWithStats(
  searchOrOptions?:
    | string
    | { searchQuery?: string; shopId?: number | null; includeArchived?: boolean }
) {
  const opts =
    typeof searchOrOptions === 'string'
      ? { searchQuery: searchOrOptions }
      : searchOrOptions || {};

  const db = getRuntimeDb();
  const { orders, returns, shops, users } = getRuntimeTables();
  const allUsers = await db
    .select({
      id: users.id,
      username: users.username,
      email: users.email,
      fullName: users.fullName,
      phone: users.phone,
      role: users.role,
      assignedShopId: users.assignedShopId,
      assignedShopCode: shops.code,
      assignedShopName: shops.name,
      assignedShopStatus: shops.status,
      isActive: users.isActive,
      mustChangePassword: users.mustChangePassword,
      passwordUpdatedAt: users.passwordUpdatedAt,
      lastLoginAt: users.lastLoginAt,
      archivedAt: users.archivedAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .leftJoin(shops, eq(users.assignedShopId, shops.id))
    .orderBy(desc(users.createdAt));

  const q = opts.searchQuery?.trim().toLowerCase() || '';
  const filteredUsers = allUsers.filter((u) => {
    if (!opts.includeArchived && u.archivedAt) return false;
    if (opts.shopId && opts.shopId > 0) {
      if (u.role === 'owner') return false;
      if (u.assignedShopId !== opts.shopId) return false;
    }
    if (q) {
      const hay = `${u.fullName} ${u.username} ${u.email || ''} ${u.phone || ''} ${u.assignedShopName || ''} ${u.assignedShopCode || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const [allOrders, allReturns] = await Promise.all([
    db
      .select({
        sellerId: orders.sellerId,
        shopId: orders.shopId,
        grandTotalPaisa: orders.grandTotalPaisa,
      })
      .from(orders)
      .where(opts.shopId ? eq(orders.shopId, opts.shopId) : undefined),
    db
      .select({
        sellerId: returns.sellerId,
        shopId: returns.shopId,
        totalRefundPaisa: returns.totalRefundPaisa,
        flaggedForReview: returns.flaggedForReview,
      })
      .from(returns)
      .where(opts.shopId ? eq(returns.shopId, opts.shopId) : undefined),
  ]);

  return filteredUsers.map((u) => {
    const sOrders = allOrders.filter((o) => o.sellerId === u.id);
    const sReturns = allReturns.filter((r) => r.sellerId === u.id);
    const grossSalesPaisa = sOrders.reduce((s, o) => s + o.grandTotalPaisa, 0);
    const returnsPaisa = sReturns.reduce((s, r) => s + r.totalRefundPaisa, 0);
    return {
      ...u,
      status: u.archivedAt ? 'archived' : u.isActive ? 'active' : 'inactive',
      orderCount: sOrders.length,
      returnCount: sReturns.length,
      flaggedReturnsCount: sReturns.filter((r) => r.flaggedForReview).length,
      grossSalesPaisa,
      returnsPaisa,
      netSalesPaisa: grossSalesPaisa - returnsPaisa,
    };
  });
}

export async function getSellerDetail(id: number) {
  const db = getRuntimeDb();
  const { orders, returns, sessions, shops, users } = getRuntimeTables();
  const rows = await db
    .select({
      id: users.id,
      username: users.username,
      email: users.email,
      fullName: users.fullName,
      phone: users.phone,
      role: users.role,
      assignedShopId: users.assignedShopId,
      assignedShopCode: shops.code,
      assignedShopName: shops.name,
      assignedShopStatus: shops.status,
      isActive: users.isActive,
      mustChangePassword: users.mustChangePassword,
      passwordUpdatedAt: users.passwordUpdatedAt,
      lastLoginAt: users.lastLoginAt,
      archivedAt: users.archivedAt,
      createdAt: users.createdAt,
      updatedAt: users.updatedAt,
    })
    .from(users)
    .leftJoin(shops, eq(users.assignedShopId, shops.id))
    .where(eq(users.id, id))
    .limit(1);

  if (rows.length === 0) return null;
  const user = rows[0];

  const now = new Date();
  const [userOrders, userReturns, activeSessions] = await Promise.all([
    db
      .select({ grandTotalPaisa: orders.grandTotalPaisa })
      .from(orders)
      .where(eq(orders.sellerId, id)),
    db
      .select({ totalRefundPaisa: returns.totalRefundPaisa })
      .from(returns)
      .where(eq(returns.sellerId, id)),
    db
      .select({ id: sessions.id, lastActivityAt: sessions.lastActivityAt, expiresAt: sessions.expiresAt })
      .from(sessions)
      .where(
        and(eq(sessions.userId, id), isNull(sessions.revokedAt), gt(sessions.expiresAt, now))
      ),
  ]);

  const grossSalesPaisa = userOrders.reduce((s, o) => s + o.grandTotalPaisa, 0);
  const returnsPaisa = userReturns.reduce((s, r) => s + r.totalRefundPaisa, 0);

  return {
    ...user,
    status: user.archivedAt ? 'archived' : user.isActive ? 'active' : 'inactive',
    activeSessionCount: activeSessions.length,
    orderCount: userOrders.length,
    returnCount: userReturns.length,
    grossSalesPaisa,
    returnsPaisa,
    netSalesPaisa: grossSalesPaisa - returnsPaisa,
  };
}

export async function createSellerAccount(
  actor: { id: number; role: string },
  input: {
    fullName: string;
    username: string;
    email?: string | null;
    phone?: string | null;
    password: string;
    assignedShopId?: number | null;
  },
  ipAddress?: string | null
) {
  const pwError = validatePasswordStrength(input.password, input.username);
  if (pwError) {
    return { ok: false as const, status: 400, code: 'WEAK_PASSWORD', error: pwError };
  }

  const db = getRuntimeDb();
  const { shops, users } = getRuntimeTables();

  let targetShopId = input.assignedShopId ?? null;
  if (!targetShopId) {
    const activeShops = await db
      .select({ id: shops.id })
      .from(shops)
      .where(eq(shops.status, 'active'))
      .orderBy(desc(shops.isPrimary), asc(shops.id))
      .limit(2);

    if (activeShops.length === 1) {
      targetShopId = activeShops[0].id;
    } else {
      return {
        ok: false as const,
        status: 400,
        code: 'SHOP_REQUIRED_FOR_WRITE',
        error:
          activeShops.length === 0
            ? 'No active shop exists. Create or activate a shop before creating a shopkeeper.'
            : 'Multiple active shops exist. Please specify assignedShopId for this shopkeeper.',
      };
    }
  }

  const [shopRow] = await db.select().from(shops).where(eq(shops.id, targetShopId)).limit(1);
  if (!shopRow) {
    return { ok: false as const, status: 404, code: 'SHOP_NOT_FOUND', error: 'Assigned shop not found.' };
  }
  if (shopRow.status !== 'active') {
    return {
      ok: false as const,
      status: 400,
      code: 'SHOP_NOT_ACTIVE',
      error: `Cannot assign shopkeeper to ${shopRow.status} shop (${shopRow.name}).`,
    };
  }

  const normalizedUsername = input.username.trim().toLowerCase();
  const normalizedEmail = input.email ? input.email.trim().toLowerCase() || null : null;

  const conflictRows = await db
    .select({ id: users.id, username: users.username, email: users.email })
    .from(users)
    .where(
      normalizedEmail
        ? or(
            eq(sql`lower(${users.username})`, normalizedUsername),
            eq(sql`lower(${users.email})`, normalizedUsername),
            eq(sql`lower(${users.username})`, normalizedEmail),
            eq(sql`lower(${users.email})`, normalizedEmail)
          )
        : or(
            eq(sql`lower(${users.username})`, normalizedUsername),
            eq(sql`lower(${users.email})`, normalizedUsername)
          )
    )
    .limit(1);

  if (conflictRows.length > 0) {
    return {
      ok: false as const,
      status: 409,
      code: 'DUPLICATE_ACCOUNT',
      error: 'Username or email is already in use by another account.',
    };
  }

  const passwordHash = await hashPassword(input.password);

  try {
    const created = await runInRuntimeTransaction(async (tx) => {
      const [row] = await tx
        .insert(users)
        .values({
          username: normalizedUsername,
          email: normalizedEmail,
          fullName: input.fullName.trim(),
          phone: input.phone ? input.phone.trim() || null : null,
          role: 'seller', // Never allow creating owner accounts via seller management
          assignedShopId: shopRow.id,
          passwordHash,
          mustChangePassword: true, // Seller must change temporary password on first login
          passwordUpdatedAt: new Date(),
          isActive: true,
        })
        .returning({
          id: users.id,
          username: users.username,
          email: users.email,
          fullName: users.fullName,
          phone: users.phone,
          role: users.role,
          assignedShopId: users.assignedShopId,
          isActive: users.isActive,
          mustChangePassword: users.mustChangePassword,
          createdAt: users.createdAt,
        });

      await writeAuditLog(
        {
          shopId: shopRow.id,
          userId: actor.id,
          userRole: actor.role,
          action: 'SELLER_CREATED',
          entityType: 'user',
          entityId: row.id,
          newValues: {
            username: row.username,
            fullName: row.fullName,
            role: 'seller',
            assignedShopId: shopRow.id,
            assignedShopName: shopRow.name,
          },
          ipAddress,
        },
        tx
      );

      return row;
    });

    await triggerSecurityEventNotificationSafe({
      kind: 'SELLER_CREATED',
      sellerId: created.id,
      sellerUsername: created.username,
      sellerFullName: created.fullName,
      actorId: actor.id,
    });

    return {
      ok: true as const,
      seller: {
        ...created,
        assignedShopCode: shopRow.code,
        assignedShopName: shopRow.name,
        assignedShopStatus: shopRow.status,
        status: 'active',
      },
    };
  } catch (error: unknown) {
    if (isUniqueConstraintError(error)) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_ACCOUNT',
        error: 'Username or email is already in use',
      };
    }
    throw error;
  }
}

export async function updateSellerAccount(
  actor: { id: number; role: string },
  targetId: number,
  input: {
    fullName?: string;
    email?: string | null;
    phone?: string | null;
    isActive?: boolean;
    isArchived?: boolean;
    assignedShopId?: number | null;
    newPassword?: string;
  },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { shops, users } = getRuntimeTables();
  const existingRows = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
  if (existingRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Account not found' };
  }

  const existing = existingRows[0];
  if (existing.role === 'owner' && (input.isActive === false || input.isArchived === true)) {
    return {
      ok: false as const,
      status: 400,
      code: 'CANNOT_DEACTIVATE_OWNER',
      error: 'Cannot deactivate or archive the primary owner account',
    };
  }

  if (existing.role === 'owner' && input.assignedShopId !== undefined && input.assignedShopId !== null) {
    return {
      ok: false as const,
      status: 400,
      code: 'OWNER_NOT_SHOP_SCOPED',
      error: 'Owner account manages all shops and cannot be locked to a single shop.',
    };
  }

  let nextAssignedShopId = existing.assignedShopId;
  let assignedShopChanged = false;
  if (input.assignedShopId !== undefined && input.assignedShopId !== null && existing.role !== 'owner') {
    const [targetShop] = await db
      .select()
      .from(shops)
      .where(eq(shops.id, input.assignedShopId))
      .limit(1);
    if (!targetShop) {
      return { ok: false as const, status: 404, code: 'SHOP_NOT_FOUND', error: 'Target shop not found.' };
    }
    if (targetShop.status !== 'active') {
      return {
        ok: false as const,
        status: 400,
        code: 'SHOP_NOT_ACTIVE',
        error: `Cannot assign shopkeeper to ${targetShop.status} shop (${targetShop.name}).`,
      };
    }
    assignedShopChanged = existing.assignedShopId !== targetShop.id;
    nextAssignedShopId = targetShop.id;
  }

  if (input.newPassword) {
    if (existing.role === 'owner') {
      return {
        ok: false as const,
        status: 400,
        code: 'USE_CHANGE_PASSWORD',
        error: 'Owner password must be changed through Change Password',
      };
    }
    const pwError = validatePasswordStrength(input.newPassword, existing.username);
    if (pwError) {
      return { ok: false as const, status: 400, code: 'WEAK_PASSWORD', error: pwError };
    }
  }

  let nextEmail = existing.email;
  let emailChanged = false;
  if (input.email !== undefined) {
    const normalizedEmail = input.email ? input.email.trim().toLowerCase() || null : null;
    if (normalizedEmail !== (existing.email ? existing.email.trim().toLowerCase() : null)) {
      if (normalizedEmail) {
        const emailConflict = await db
          .select({ id: users.id })
          .from(users)
          .where(
            and(
              ne(users.id, targetId),
              or(
                eq(sql`lower(${users.email})`, normalizedEmail),
                eq(sql`lower(${users.username})`, normalizedEmail)
              )
            )
          )
          .limit(1);
        if (emailConflict.length > 0) {
          return {
            ok: false as const,
            status: 409,
            code: 'DUPLICATE_ACCOUNT',
            error: 'Email is already in use by another account.',
          };
        }
      }
      nextEmail = normalizedEmail;
      emailChanged = true;
    }
  }

  const nextHash = input.newPassword ? await hashPassword(input.newPassword) : existing.passwordHash;
  const nextIsActive =
    input.isArchived === true
      ? false
      : input.isActive !== undefined
      ? input.isActive
      : existing.isActive;
  const nextArchivedAt =
    input.isArchived === true
      ? existing.archivedAt ?? new Date()
      : input.isArchived === false
      ? null
      : existing.archivedAt;
  const shouldRevokeSessions =
    nextIsActive === false || Boolean(input.newPassword) || assignedShopChanged || emailChanged;

  const updated = await runInRuntimeTransaction(async (tx) => {
    const [row] = await tx
      .update(users)
      .set({
        fullName: input.fullName ? input.fullName.trim() : existing.fullName,
        email: nextEmail,
        uid: emailChanged ? null : existing.uid,
        phone: input.phone !== undefined ? (input.phone ? input.phone.trim() || null : null) : existing.phone,
        assignedShopId: nextAssignedShopId,
        isActive: nextIsActive,
        archivedAt: nextArchivedAt,
        passwordHash: nextHash,
        mustChangePassword: input.newPassword ? true : existing.mustChangePassword,
        passwordUpdatedAt: input.newPassword ? new Date() : existing.passwordUpdatedAt,
        updatedAt: new Date(),
      })
      .where(eq(users.id, targetId))
      .returning({
        id: users.id,
        username: users.username,
        email: users.email,
        fullName: users.fullName,
        phone: users.phone,
        role: users.role,
        assignedShopId: users.assignedShopId,
        isActive: users.isActive,
        mustChangePassword: users.mustChangePassword,
        lastLoginAt: users.lastLoginAt,
        archivedAt: users.archivedAt,
        createdAt: users.createdAt,
      });

    if (shouldRevokeSessions) {
      await revokeAllUserSessions(targetId, tx);
    }

    await writeAuditLog(
      {
        shopId: row.assignedShopId ?? null,
        userId: actor.id,
        userRole: actor.role,
        action:
          input.isArchived === true
            ? 'SELLER_ARCHIVED'
            : input.isActive === false
            ? 'SELLER_DEACTIVATED'
            : input.isActive === true && !existing.isActive
            ? 'SELLER_REACTIVATED'
            : assignedShopChanged
            ? 'SELLER_SHOP_REASSIGNED'
            : input.newPassword
            ? 'SELLER_PASSWORD_RESET'
            : 'SELLER_UPDATED',
        entityType: 'user',
        entityId: targetId,
        previousValues: {
          fullName: existing.fullName,
          isActive: existing.isActive,
          assignedShopId: existing.assignedShopId,
        },
        newValues: {
          fullName: row.fullName,
          isActive: row.isActive,
          assignedShopId: row.assignedShopId,
          passwordReset: Boolean(input.newPassword),
          sessionsRevoked: shouldRevokeSessions,
        },
        ipAddress,
      },
      tx
    );

    return row;
  });

  if (input.isActive === false) {
    await triggerSecurityEventNotificationSafe({
      kind: 'SELLER_DEACTIVATED',
      sellerId: updated.id,
      sellerUsername: updated.username,
      sellerFullName: updated.fullName,
      actorId: actor.id,
    });
  } else if (input.isActive === true && !existing.isActive) {
    await triggerSecurityEventNotificationSafe({
      kind: 'SELLER_REACTIVATED',
      sellerId: updated.id,
      sellerUsername: updated.username,
      sellerFullName: updated.fullName,
      actorId: actor.id,
    });
  } else if (input.newPassword) {
    await triggerSecurityEventNotificationSafe({
      kind: 'SELLER_PASSWORD_RESET',
      sellerId: updated.id,
      sellerUsername: updated.username,
      sellerFullName: updated.fullName,
      actorId: actor.id,
    });
  }

  let assignedShopCode: string | null = null;
  let assignedShopName: string | null = null;
  let assignedShopStatus: string | null = null;
  if (updated.assignedShopId) {
    const [s] = await db
      .select({ code: shops.code, name: shops.name, status: shops.status })
      .from(shops)
      .where(eq(shops.id, updated.assignedShopId))
      .limit(1);
    assignedShopCode = s?.code ?? null;
    assignedShopName = s?.name ?? null;
    assignedShopStatus = s?.status ?? null;
  }

  return {
    ok: true as const,
    seller: {
      ...updated,
      assignedShopCode,
      assignedShopName,
      assignedShopStatus,
      status: updated.archivedAt ? 'archived' : updated.isActive ? 'active' : 'inactive',
    },
  };
}
