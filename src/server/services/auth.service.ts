import crypto from 'node:crypto';
import { asc, desc, eq, ne, or, sql } from 'drizzle-orm';
import {
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
} from '../../db/runtime.ts';
import { ensurePlatformDefaults, ensureShopDefaults } from '../format.ts';
import { writeAuditLog } from '../security.ts';
import { hashPassword, validatePasswordStrength, verifyPassword } from '../lib/auth/password.ts';
import { checkPersistentRateLimit } from '../lib/auth/rate-limit.ts';
import {
  createSessionRecord,
  revokeAllUserSessions,
  revokeOtherUserSessions,
  revokeSessionByHash,
} from '../lib/auth/session.ts';
import { triggerSecurityEventNotificationSafe } from './notification-triggers.service.ts';

function timingSafeSecretEqual(provided: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

export function sanitizePublicUser(u: {
  id: number;
  username: string;
  email: string | null;
  fullName: string;
  phone: string | null;
  role: string;
  assignedShopId?: number | null;
  assignedShopCode?: string | null;
  assignedShopName?: string | null;
  assignedShopStatus?: string | null;
  isActive: boolean;
  mustChangePassword: boolean;
  lastLoginAt?: Date | null;
  createdAt?: Date;
}) {
  const normalizedRole = (u.role === 'owner' ? 'owner' : 'seller') as 'owner' | 'seller';
  const normalizedShopStatus: 'active' | 'inactive' | 'archived' | null =
    normalizedRole === 'owner'
      ? null
      : u.assignedShopStatus === 'active' ||
          u.assignedShopStatus === 'inactive' ||
          u.assignedShopStatus === 'archived'
        ? u.assignedShopStatus
        : null;
  const userStatus: 'active' | 'inactive' = u.isActive ? 'active' : 'inactive';
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    fullName: u.fullName,
    phone: u.phone,
    role: normalizedRole,
    assignedShopId: normalizedRole === 'owner' ? null : (u.assignedShopId ?? null),
    assignedShopCode: normalizedRole === 'owner' ? null : (u.assignedShopCode ?? null),
    assignedShopName: normalizedRole === 'owner' ? null : (u.assignedShopName ?? null),
    assignedShopStatus: normalizedShopStatus,
    status: userStatus,
    isActive: u.isActive,
    mustChangePassword: Boolean(u.mustChangePassword),
    lastLoginAt: u.lastLoginAt ?? null,
    createdAt: u.createdAt ?? null,
  };
}

export async function getBootstrapStatus() {
  await ensurePlatformDefaults();
  const db = getRuntimeDb();
  const { platformSettings, shopSettings, shops, users } = getRuntimeTables();

  const existingAnyShop = await db.select({ id: shops.id }).from(shops).limit(1);
  if (existingAnyShop.length === 0) {
    await ensureShopDefaults(1);
  }

  const [owners, [platformRow], [primaryShop]] = await Promise.all([
    db.select({ id: users.id }).from(users).where(eq(users.role, 'owner')).limit(1),
    db.select().from(platformSettings).limit(1),
    db
      .select({ id: shops.id, name: shops.name })
      .from(shops)
      .where(ne(shops.status, 'archived'))
      .orderBy(desc(shops.isPrimary), asc(shops.id))
      .limit(1),
  ]);

  const settingsRow = primaryShop
    ? (
        await db
          .select({
            shopName: shopSettings.shopName,
            shopLogoUrl: shopSettings.shopLogoUrl,
          })
          .from(shopSettings)
          .where(eq(shopSettings.shopId, primaryShop.id))
          .limit(1)
      )[0] ?? null
    : null;
  const envSecret = process.env.OWNER_BOOTSTRAP_SECRET?.trim() || '';

  return {
    needsOwnerSetup: owners.length === 0,
    requiresBootstrapSecret: envSecret.length > 0,
    shopName: settingsRow?.shopName || primaryShop?.name || 'VelaCore Retail Store',
    appName: platformRow?.appName || 'VelaCore',
    shopLogoUrl: settingsRow?.shopLogoUrl || null,
    loginWelcomeSubtitle: platformRow?.loginWelcomeSubtitle || null,
  };
}

export async function bootstrapOwner(
  input: {
    fullName: string;
    username: string;
    email: string;
    password: string;
    bootstrapSecret?: string;
    shopName?: string;
    contactNumber?: string;
    shopAddress?: string;
  },
  meta: { userAgent?: string | null; ipAddress?: string | null }
) {
  const rate = await checkPersistentRateLimit(
    `bootstrap:${meta.ipAddress || 'unknown'}`,
    10,
    60_000
  );
  if (!rate.allowed) {
    return {
      ok: false as const,
      status: 429,
      code: 'RATE_LIMITED',
      error: `Too many setup attempts. Try again in ${rate.retryAfterSec}s.`,
    };
  }

  const envSecret = process.env.OWNER_BOOTSTRAP_SECRET?.trim() || '';
  if (envSecret.length > 0) {
    if (!input.bootstrapSecret || !timingSafeSecretEqual(input.bootstrapSecret, envSecret)) {
      return {
        ok: false as const,
        status: 403,
        code: 'INVALID_BOOTSTRAP_SECRET',
        error: 'Valid owner bootstrap secret is required',
      };
    }
  }

  const pwError = validatePasswordStrength(input.password, input.username);
  if (pwError) {
    return { ok: false as const, status: 400, code: 'WEAK_PASSWORD', error: pwError };
  }

  await ensureShopDefaults(1);
  const passwordHash = await hashPassword(input.password);

  const { shopSettings, shops, users } = getRuntimeTables();
  const txResult = await runInRuntimeTransaction(async (tx) => {
    const existingOwners = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.role, 'owner'))
      .limit(1);

    if (existingOwners.length > 0) {
      return { conflict: true as const };
    }

    const [owner] = await tx
      .insert(users)
      .values({
        username: input.username.trim().toLowerCase(),
        email: input.email.trim().toLowerCase(),
        fullName: input.fullName.trim(),
        role: 'owner',
        assignedShopId: null,
        passwordHash,
        mustChangePassword: false,
        passwordUpdatedAt: new Date(),
        isActive: true,
        lastLoginAt: new Date(),
      })
      .returning();

    if (input.shopName || input.contactNumber || input.shopAddress) {
      const [primaryShop] = await tx.select().from(shops).where(eq(shops.id, 1)).limit(1);
      if (primaryShop) {
        const nextShopName = input.shopName?.trim() || primaryShop.name;
        await tx
          .update(shops)
          .set({
            name: nextShopName,
            normalizedName: nextShopName.toLowerCase().replace(/\s+/g, ' '),
            phone: input.contactNumber || primaryShop.phone,
            address: input.shopAddress || primaryShop.address,
            createdByUserId: owner.id,
            updatedAt: new Date(),
          })
          .where(eq(shops.id, primaryShop.id));
      }

      const [currentSettings] = await tx
        .select()
        .from(shopSettings)
        .where(eq(shopSettings.shopId, 1))
        .limit(1);
      if (currentSettings) {
        await tx
          .update(shopSettings)
          .set({
            shopName: input.shopName || currentSettings.shopName,
            contactNumber: input.contactNumber || currentSettings.contactNumber,
            shopAddress: input.shopAddress || currentSettings.shopAddress,
            updatedAt: new Date(),
          })
          .where(eq(shopSettings.id, currentSettings.id));
      }
    }

    const session = await createSessionRecord(
      {
        userId: owner.id,
        activeShopId: null,
        userAgent: meta.userAgent,
        ipAddress: meta.ipAddress,
      },
      tx
    );

    await writeAuditLog(
      {
        shopId: null,
        userId: owner.id,
        userRole: 'owner',
        action: 'OWNER_ACCOUNT_CLAIMED',
        entityType: 'user',
        entityId: owner.id,
        newValues: { username: owner.username, email: owner.email },
        ipAddress: meta.ipAddress,
      },
      tx
    );

    return { conflict: false as const, owner, session };
  });

  if (txResult.conflict) {
    return {
      ok: false as const,
      status: 403,
      code: 'BOOTSTRAP_DISABLED',
      error: 'Owner account is already configured.',
    };
  }

  return {
    ok: true as const,
    user: sanitizePublicUser(txResult.owner),
    rawToken: txResult.session.rawToken,
    expiresAt: txResult.session.expiresAt,
  };
}

export async function loginWithPassword(
  identifierRaw: string,
  password: string,
  meta: { userAgent?: string | null; ipAddress?: string | null }
) {
  const ip = meta.ipAddress || 'unknown';
  const identifier = identifierRaw.trim().toLowerCase();

  if (!identifier) {
    return {
      ok: false as const,
      status: 401,
      code: 'INVALID_CREDENTIALS',
      error: 'Invalid username/email or password',
    };
  }

  const [ipRate, accountRate] = await Promise.all([
    checkPersistentRateLimit(`login:ip:${ip}`, 25, 60_000),
    checkPersistentRateLimit(`login:acct:${ip}:${identifier.slice(0, 64)}`, 10, 60_000),
  ]);

  if (!ipRate.allowed || !accountRate.allowed) {
    const waitSec = Math.max(ipRate.retryAfterSec, accountRate.retryAfterSec);
    return {
      ok: false as const,
      status: 429,
      code: 'RATE_LIMITED',
      error: `Too many login attempts. Try again in ${waitSec}s.`,
    };
  }

  const db = getRuntimeDb();
  const { platformSettings, shops, users } = getRuntimeTables();
  const matched = await db
    .select({
      user: users,
      shopCode: shops.code,
      shopName: shops.name,
      shopStatus: shops.status,
    })
    .from(users)
    .leftJoin(shops, eq(users.assignedShopId, shops.id))
    .where(or(eq(sql`lower(${users.username})`, identifier), eq(sql`lower(${users.email})`, identifier)))
    .limit(2);

  if (matched.length > 1) {
    await writeAuditLog({
      userId: null,
      userRole: 'anonymous',
      action: 'AUTH_AMBIGUOUS_IDENTIFIER',
      actionResult: 'denied',
      entityType: 'user',
      entityId: null,
      newValues: { identifier },
      ipAddress: meta.ipAddress,
    }).catch(() => {});
    return {
      ok: false as const,
      status: 401,
      code: 'INVALID_CREDENTIALS',
      error: 'Invalid username/email or password',
    };
  }

  const row = matched[0];
  const user = row?.user;
  if (!user || !user.passwordHash) {
    return {
      ok: false as const,
      status: 401,
      code: 'INVALID_CREDENTIALS',
      error: 'Invalid username/email or password',
    };
  }

  if (!user.isActive || user.archivedAt) {
    return {
      ok: false as const,
      status: 403,
      code: 'ACCOUNT_INACTIVE',
      error: 'This account is deactivated. Please contact the shop owner.',
    };
  }

  if (user.role !== 'owner') {
    if (!user.assignedShopId || !row.shopCode) {
      return {
        ok: false as const,
        status: 403,
        code: 'SHOP_NOT_ASSIGNED',
        error: 'No shop is assigned to this shopkeeper account. Contact the owner.',
      };
    }
    if (row.shopStatus !== 'active') {
      await writeAuditLog({
        shopId: user.assignedShopId,
        userId: user.id,
        userRole: user.role,
        action: 'LOGIN_DENIED_SHOP_INACTIVE',
        actionResult: 'denied',
        entityType: 'shop',
        entityId: user.assignedShopId,
        newValues: { shopStatus: row.shopStatus },
        ipAddress: meta.ipAddress,
      }).catch(() => {});
      return {
        ok: false as const,
        status: 403,
        code: 'ASSIGNED_SHOP_INACTIVE',
        error: `Your assigned shop (${row.shopName}) is currently ${row.shopStatus}. Contact the owner.`,
      };
    }
  }

  if (user.lockedUntil && user.lockedUntil > new Date()) {
    const waitMin = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60_000);
    return {
      ok: false as const,
      status: 423,
      code: 'ACCOUNT_LOCKED',
      error: `Account temporarily locked due to failed attempts. Try again in ${waitMin} minute(s).`,
    };
  }

  const [platformRow] = await db
    .select({
      sessionTimeoutMinutes: platformSettings.sessionTimeoutMinutes,
      maxLoginAttempts: platformSettings.maxLoginAttempts,
    })
    .from(platformSettings)
    .limit(1);

  const rawMaxAttempts = platformRow?.maxLoginAttempts ?? 5;
  const rawTimeout = platformRow?.sessionTimeoutMinutes ?? 720;

  const maxAttemptsLimit = Math.min(10, Math.max(3, rawMaxAttempts));
  const sessionTtlMinutes = Math.min(1440, Math.max(30, rawTimeout));

  const valid = await verifyPassword(password, user.passwordHash);
  if (!valid) {
    const attempts = user.failedLoginAttempts + 1;
    const shouldLock = attempts >= maxAttemptsLimit;
    await db
      .update(users)
      .set({
        failedLoginAttempts: shouldLock ? 0 : attempts,
        lockedUntil: shouldLock ? new Date(Date.now() + 15 * 60_000) : null,
        updatedAt: new Date(),
      })
      .where(eq(users.id, user.id));

    await writeAuditLog({
      shopId: user.assignedShopId ?? null,
      userId: user.id,
      userRole: user.role,
      action: shouldLock ? 'LOGIN_LOCKED' : 'LOGIN_FAILED',
      actionResult: 'failed',
      entityType: 'user',
      entityId: user.id,
      newValues: { attempts, maxAttemptsLimit },
      ipAddress: meta.ipAddress,
    });

    if (shouldLock || attempts >= Math.max(2, maxAttemptsLimit - 2)) {
      await triggerSecurityEventNotificationSafe({
        kind: shouldLock ? 'LOGIN_LOCKED' : 'LOGIN_FAILED_BURST',
        userId: user.id,
        username: user.username,
        userRole: user.role,
        attempts,
        ipAddress: meta.ipAddress,
      });
    }

    return {
      ok: false as const,
      status: 401,
      code: 'INVALID_CREDENTIALS',
      error: 'Invalid username/email or password',
    };
  }

  if (user.assignedShopId && user.assignedShopId > 0) {
    await ensureShopDefaults(user.assignedShopId);
  } else {
    const { platformSettings } = getRuntimeTables();
    const existingPlatform = await db
      .select({ id: platformSettings.id })
      .from(platformSettings)
      .limit(1);
    if (existingPlatform.length === 0) {
      await db.insert(platformSettings).values({ id: 1 }).onConflictDoNothing();
    }
  }

  const session = await runInRuntimeTransaction(async (tx) => {
    await tx
      .update(users)
      .set({
        failedLoginAttempts: 0,
        lockedUntil: null,
        lastLoginAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(users.id, user.id));

    const createdSession = await createSessionRecord(
      {
        userId: user.id,
        activeShopId: user.role === 'seller' ? user.assignedShopId : null,
        userAgent: meta.userAgent,
        ipAddress: meta.ipAddress,
        ttlMinutes: sessionTtlMinutes,
      },
      tx
    );

    await writeAuditLog(
      {
        shopId: user.assignedShopId ?? null,
        userId: user.id,
        userRole: user.role,
        action: 'LOGIN',
        entityType: 'session',
        entityId: user.id,
        newValues: { method: 'password', assignedShopId: user.assignedShopId ?? null },
        ipAddress: meta.ipAddress,
      },
      tx
    );

    return createdSession;
  });

  return {
    ok: true as const,
    user: sanitizePublicUser({
      ...user,
      assignedShopCode: row?.shopCode ?? null,
      assignedShopName: row?.shopName ?? null,
      assignedShopStatus: row?.shopStatus ?? null,
    }),
    rawToken: session.rawToken,
    expiresAt: session.expiresAt,
  };
}

export async function changeUserPassword(params: {
  userId: number;
  userRole: string;
  username: string;
  currentPassword: string;
  newPassword: string;
  currentTokenHash?: string;
  ipAddress?: string | null;
}) {
  const pwError = validatePasswordStrength(params.newPassword, params.username);
  if (pwError) {
    return { ok: false as const, status: 400, code: 'WEAK_PASSWORD', error: pwError };
  }

  if (params.currentPassword === params.newPassword) {
    return {
      ok: false as const,
      status: 400,
      code: 'PASSWORD_UNCHANGED',
      error: 'New password must be different from your current password',
    };
  }

  const db = getRuntimeDb();
  const { users } = getRuntimeTables();
  const rows = await db.select().from(users).where(eq(users.id, params.userId)).limit(1);
  const user = rows[0];
  if (!user || !user.passwordHash) {
    return {
      ok: false as const,
      status: 400,
      code: 'NO_PASSWORD_SET',
      error: 'Password login is not enabled for this Google-only account',
    };
  }

  const matchesCurrent = await verifyPassword(params.currentPassword, user.passwordHash);
  if (!matchesCurrent) {
    return {
      ok: false as const,
      status: 401,
      code: 'INVALID_CURRENT_PASSWORD',
      error: 'Current password is incorrect',
    };
  }

  const newHash = await hashPassword(params.newPassword);

  await runInRuntimeTransaction(async (tx) => {
    await tx
      .update(users)
      .set({
        passwordHash: newHash,
        mustChangePassword: false,
        passwordUpdatedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(users.id, params.userId));

    await revokeOtherUserSessions(params.userId, params.currentTokenHash, tx);

    await writeAuditLog(
      {
        userId: params.userId,
        userRole: params.userRole,
        action: 'PASSWORD_CHANGED',
        entityType: 'user',
        entityId: params.userId,
        newValues: { otherSessionsRevoked: true },
        ipAddress: params.ipAddress,
      },
      tx
    );
  });

  await triggerSecurityEventNotificationSafe({
    kind: 'PASSWORD_CHANGED',
    userId: params.userId,
    username: params.username,
    userRole: params.userRole === 'owner' ? 'owner' : 'seller',
  });

  return { ok: true as const };
}

export async function logoutSingleSession(
  userId: number | undefined,
  userRole: string | undefined,
  sessionTokenHash: string | undefined,
  ipAddress: string | null | undefined
) {
  if (sessionTokenHash) {
    await revokeSessionByHash(sessionTokenHash);
  }
  if (userId && userRole) {
    await writeAuditLog({
      userId,
      userRole,
      action: 'LOGOUT',
      entityType: 'session',
      entityId: userId,
      ipAddress,
    });
  }
}

export async function logoutAllUserSessions(
  userId: number,
  userRole: string,
  ipAddress: string | null | undefined
) {
  await runInRuntimeTransaction(async (tx) => {
    await revokeAllUserSessions(userId, tx);
    await writeAuditLog(
      {
        userId,
        userRole,
        action: 'LOGOUT_ALL_SESSIONS',
        entityType: 'session',
        entityId: userId,
        ipAddress,
      },
      tx
    );
  });
}
