import crypto from 'node:crypto';
import { eq, or } from 'drizzle-orm';
import {
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
} from '../../db/runtime.ts';
import { ensureShopDefaults } from '../format.ts';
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
  isActive: boolean;
  mustChangePassword: boolean;
  lastLoginAt?: Date | null;
  createdAt?: Date;
}) {
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    fullName: u.fullName,
    phone: u.phone,
    role: (u.role === 'owner' ? 'owner' : 'seller') as 'owner' | 'seller',
    status: u.isActive ? 'active' : 'inactive',
    isActive: u.isActive,
    mustChangePassword: Boolean(u.mustChangePassword),
    lastLoginAt: u.lastLoginAt ?? null,
    createdAt: u.createdAt ?? null,
  };
}

export async function getBootstrapStatus() {
  await ensureShopDefaults();
  const db = getRuntimeDb();
  const { shopSettings, users } = getRuntimeTables();
  const owners = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.role, 'owner'))
    .limit(1);
  const settings = await db.select().from(shopSettings).limit(1);
  const envSecret = process.env.OWNER_BOOTSTRAP_SECRET?.trim() || '';

  return {
    needsOwnerSetup: owners.length === 0,
    requiresBootstrapSecret: envSecret.length > 0,
    shopName: settings[0]?.shopName || 'VelaCore Retail Store',
    appName: settings[0]?.appName || 'VelaCore',
    shopLogoUrl: settings[0]?.shopLogoUrl || null,
    loginWelcomeSubtitle: settings[0]?.loginWelcomeSubtitle || null,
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

  await ensureShopDefaults();
  const passwordHash = await hashPassword(input.password);

  const { shopSettings, users } = getRuntimeTables();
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
        username: input.username,
        email: input.email,
        fullName: input.fullName,
        role: 'owner',
        passwordHash,
        mustChangePassword: false,
        passwordUpdatedAt: new Date(),
        isActive: true,
        lastLoginAt: new Date(),
      })
      .returning();

    if (input.shopName || input.contactNumber || input.shopAddress) {
      const currentSettings = await tx.select().from(shopSettings).limit(1);
      if (currentSettings.length > 0) {
        await tx
          .update(shopSettings)
          .set({
            shopName: input.shopName || currentSettings[0].shopName,
            contactNumber: input.contactNumber || currentSettings[0].contactNumber,
            shopAddress: input.shopAddress || currentSettings[0].shopAddress,
            updatedAt: new Date(),
          })
          .where(eq(shopSettings.id, currentSettings[0].id));
      }
    }

    const session = await createSessionRecord(
      {
        userId: owner.id,
        userAgent: meta.userAgent,
        ipAddress: meta.ipAddress,
      },
      tx
    );

    await writeAuditLog(
      {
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
  const { shopSettings, users } = getRuntimeTables();
  const matched = await db
    .select()
    .from(users)
    .where(or(eq(users.username, identifier), eq(users.email, identifier)))
    .limit(1);

  const user = matched[0];
  if (!user || !user.passwordHash) {
    return {
      ok: false as const,
      status: 401,
      code: 'INVALID_CREDENTIALS',
      error: 'Invalid username/email or password',
    };
  }

  if (!user.isActive) {
    return {
      ok: false as const,
      status: 403,
      code: 'ACCOUNT_INACTIVE',
      error: 'This account is deactivated. Please contact the shop owner.',
    };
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

  const [settingsRow] = await db
    .select({
      sessionTimeoutMinutes: shopSettings.sessionTimeoutMinutes,
      maxLoginAttempts: shopSettings.maxLoginAttempts,
    })
    .from(shopSettings)
    .limit(1);

  const maxAttemptsLimit = Math.min(10, Math.max(3, settingsRow?.maxLoginAttempts ?? 5));
  const sessionTtlMinutes = Math.min(1440, Math.max(30, settingsRow?.sessionTimeoutMinutes ?? 720));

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
      userId: user.id,
      userRole: user.role,
      action: shouldLock ? 'LOGIN_LOCKED' : 'LOGIN_FAILED',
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

  await ensureShopDefaults();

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
        userAgent: meta.userAgent,
        ipAddress: meta.ipAddress,
        ttlMinutes: sessionTtlMinutes,
      },
      tx
    );

    await writeAuditLog(
      {
        userId: user.id,
        userRole: user.role,
        action: 'LOGIN',
        entityType: 'session',
        entityId: user.id,
        newValues: { method: 'password' },
        ipAddress: meta.ipAddress,
      },
      tx
    );

    return createdSession;
  });

  return {
    ok: true as const,
    user: sanitizePublicUser(user),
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
