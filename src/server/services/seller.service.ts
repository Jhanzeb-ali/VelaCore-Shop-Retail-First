import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { isUniqueConstraintError } from '../../db/dialect.ts';
import { getRuntimeDb, getRuntimeTables, runInRuntimeTransaction } from '../../db/runtime.ts';
import { writeAuditLog } from '../security.ts';
import { hashPassword, validatePasswordStrength } from '../lib/auth/password.ts';
import { revokeAllUserSessions } from '../lib/auth/session.ts';
import { triggerSecurityEventNotificationSafe } from './notification-triggers.service.ts';

export async function listSellersWithStats(searchQuery?: string) {
  const db = getRuntimeDb();
  const { orders, returns, users } = getRuntimeTables();
  const allUsers = await db
    .select({
      id: users.id,
      username: users.username,
      email: users.email,
      fullName: users.fullName,
      phone: users.phone,
      role: users.role,
      isActive: users.isActive,
      mustChangePassword: users.mustChangePassword,
      passwordUpdatedAt: users.passwordUpdatedAt,
      lastLoginAt: users.lastLoginAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(desc(users.createdAt));

  const q = searchQuery?.trim().toLowerCase() || '';
  const filteredUsers = q
    ? allUsers.filter((u) => {
        const hay = `${u.fullName} ${u.username} ${u.email || ''} ${u.phone || ''}`.toLowerCase();
        return hay.includes(q);
      })
    : allUsers;

  const [allOrders, allReturns] = await Promise.all([
    db
      .select({
        sellerId: orders.sellerId,
        grandTotalPaisa: orders.grandTotalPaisa,
      })
      .from(orders),
    db
      .select({
        sellerId: returns.sellerId,
        totalRefundPaisa: returns.totalRefundPaisa,
        flaggedForReview: returns.flaggedForReview,
      })
      .from(returns),
  ]);

  return filteredUsers.map((u) => {
    const sOrders = allOrders.filter((o) => o.sellerId === u.id);
    const sReturns = allReturns.filter((r) => r.sellerId === u.id);
    const grossSalesPaisa = sOrders.reduce((s, o) => s + o.grandTotalPaisa, 0);
    const returnsPaisa = sReturns.reduce((s, r) => s + r.totalRefundPaisa, 0);
    return {
      ...u,
      status: u.isActive ? 'active' : 'inactive',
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
  const { orders, returns, sessions, users } = getRuntimeTables();
  const rows = await db
    .select({
      id: users.id,
      username: users.username,
      email: users.email,
      fullName: users.fullName,
      phone: users.phone,
      role: users.role,
      isActive: users.isActive,
      mustChangePassword: users.mustChangePassword,
      passwordUpdatedAt: users.passwordUpdatedAt,
      lastLoginAt: users.lastLoginAt,
      createdAt: users.createdAt,
      updatedAt: users.updatedAt,
    })
    .from(users)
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
    status: user.isActive ? 'active' : 'inactive',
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
  },
  ipAddress?: string | null
) {
  const pwError = validatePasswordStrength(input.password, input.username);
  if (pwError) {
    return { ok: false as const, status: 400, code: 'WEAK_PASSWORD', error: pwError };
  }

  const passwordHash = await hashPassword(input.password);
  const { users } = getRuntimeTables();

  try {
    const created = await runInRuntimeTransaction(async (tx) => {
      const [row] = await tx
        .insert(users)
        .values({
          username: input.username,
          email: input.email || null,
          fullName: input.fullName,
          phone: input.phone || null,
          role: 'seller', // Never allow creating owner accounts via seller management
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
          isActive: users.isActive,
          mustChangePassword: users.mustChangePassword,
          createdAt: users.createdAt,
        });

      await writeAuditLog(
        {
          userId: actor.id,
          userRole: actor.role,
          action: 'SELLER_CREATED',
          entityType: 'user',
          entityId: row.id,
          newValues: { username: row.username, fullName: row.fullName, role: 'seller' },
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

    return { ok: true as const, seller: { ...created, status: 'active' } };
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
    phone?: string | null;
    isActive?: boolean;
    newPassword?: string;
  },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { users } = getRuntimeTables();
  const existingRows = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
  if (existingRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Account not found' };
  }

  const existing = existingRows[0];
  if (existing.role === 'owner' && input.isActive === false) {
    return {
      ok: false as const,
      status: 400,
      code: 'CANNOT_DEACTIVATE_OWNER',
      error: 'Cannot deactivate the primary owner account',
    };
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

  const nextHash = input.newPassword ? await hashPassword(input.newPassword) : existing.passwordHash;
  const shouldRevokeSessions = input.isActive === false || Boolean(input.newPassword);

  const updated = await runInRuntimeTransaction(async (tx) => {
    const [row] = await tx
      .update(users)
      .set({
        fullName: input.fullName ?? existing.fullName,
        phone: input.phone !== undefined ? input.phone : existing.phone,
        isActive: input.isActive ?? existing.isActive,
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
        isActive: users.isActive,
        mustChangePassword: users.mustChangePassword,
        lastLoginAt: users.lastLoginAt,
        createdAt: users.createdAt,
      });

    if (shouldRevokeSessions) {
      await revokeAllUserSessions(targetId, tx);
    }

    await writeAuditLog(
      {
        userId: actor.id,
        userRole: actor.role,
        action:
          input.isActive === false
            ? 'SELLER_DEACTIVATED'
            : input.isActive === true && !existing.isActive
            ? 'SELLER_REACTIVATED'
            : input.newPassword
            ? 'SELLER_PASSWORD_RESET'
            : 'SELLER_UPDATED',
        entityType: 'user',
        entityId: targetId,
        previousValues: { fullName: existing.fullName, isActive: existing.isActive },
        newValues: {
          fullName: row.fullName,
          isActive: row.isActive,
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

  return { ok: true as const, seller: { ...updated, status: updated.isActive ? 'active' : 'inactive' } };
}
