import crypto from 'node:crypto';
import { and, desc, eq, gt, isNull, ne } from 'drizzle-orm';
import {
  getRuntimeDb,
  getRuntimeTables,
  type RuntimeDb,
} from '../../../db/runtime.ts';

export const SESSION_DURATION_MS = 1000 * 60 * 60 * 12; // 12 hours default
const ACTIVITY_TOUCH_INTERVAL_MS = 1000 * 60 * 5; // 5 minutes

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

type DbExecutor = Pick<RuntimeDb, 'insert' | 'update'> & Partial<Pick<RuntimeDb, 'select'>>;

export async function createSessionRecord(
  params: {
    userId: number;
    userAgent?: string | null;
    ipAddress?: string | null;
    ttlMinutes?: number;
  },
  executor?: DbExecutor
): Promise<{ rawToken: string; tokenHash: string; expiresAt: Date }> {
  const db = executor ?? getRuntimeDb();
  const { sessions, shopSettings } = getRuntimeTables();
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const now = new Date();

  let effectiveTtlMinutes = params.ttlMinutes;
  if (effectiveTtlMinutes === undefined) {
    const reader: RuntimeDb =
      typeof db.select === 'function' ? (db as RuntimeDb) : getRuntimeDb();
    const [settingsRow] = await reader
      .select({ sessionTimeoutMinutes: shopSettings.sessionTimeoutMinutes })
      .from(shopSettings)
      .limit(1);
    effectiveTtlMinutes = settingsRow?.sessionTimeoutMinutes ?? 720;
  }

  const clampedMinutes =
    effectiveTtlMinutes && Number.isFinite(effectiveTtlMinutes)
      ? Math.min(1440, Math.max(30, Math.round(effectiveTtlMinutes)))
      : 720;
  const expiresAt = new Date(now.getTime() + clampedMinutes * 60_000);

  await db.insert(sessions).values({
    tokenHash,
    userId: params.userId,
    userAgent: params.userAgent ? params.userAgent.slice(0, 300) : null,
    ipAddress: params.ipAddress ? params.ipAddress.slice(0, 64) : null,
    expiresAt,
    lastActivityAt: now,
  });

  return { rawToken, tokenHash, expiresAt };
}

export async function lookupActiveSessionByToken(rawToken: string) {
  const db = getRuntimeDb();
  const { sessions, users } = getRuntimeTables();
  const tokenHash = hashSessionToken(rawToken);
  const now = new Date();

  const rows = await db
    .select({
      sessionId: sessions.id,
      sessionExpiresAt: sessions.expiresAt,
      sessionLastActivityAt: sessions.lastActivityAt,
      userId: users.id,
      uid: users.uid,
      username: users.username,
      email: users.email,
      fullName: users.fullName,
      phone: users.phone,
      role: users.role,
      isActive: users.isActive,
      mustChangePassword: users.mustChangePassword,
      lastLoginAt: users.lastLoginAt,
      createdAt: users.createdAt,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(
      and(
        eq(sessions.tokenHash, tokenHash),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, now)
      )
    )
    .limit(1);

  if (rows.length === 0) return null;

  const row = rows[0];
  if (now.getTime() - row.sessionLastActivityAt.getTime() > ACTIVITY_TOUCH_INTERVAL_MS) {
    await db
      .update(sessions)
      .set({ lastActivityAt: now })
      .where(eq(sessions.id, row.sessionId))
      .catch(() => {});
  }

  return { ...row, tokenHash };
}

export async function revokeSessionByHash(tokenHash: string): Promise<void> {
  const db = getRuntimeDb();
  const { sessions } = getRuntimeTables();
  await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.tokenHash, tokenHash), isNull(sessions.revokedAt)));
}

export async function revokeSessionById(sessionId: number) {
  const db = getRuntimeDb();
  const { sessions } = getRuntimeTables();
  const [revoked] = await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)))
    .returning({
      id: sessions.id,
      userId: sessions.userId,
      revokedAt: sessions.revokedAt,
    });
  return revoked || null;
}

export async function revokeAllUserSessions(
  userId: number,
  executor?: DbExecutor
): Promise<void> {
  const db = executor ?? getRuntimeDb();
  const { sessions } = getRuntimeTables();
  await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
}

export async function revokeOtherUserSessions(
  userId: number,
  keepTokenHash: string | undefined,
  executor?: DbExecutor
): Promise<void> {
  const db = executor ?? getRuntimeDb();
  const { sessions } = getRuntimeTables();
  if (!keepTokenHash) {
    await revokeAllUserSessions(userId, db);
    return;
  }
  await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(sessions.userId, userId),
        ne(sessions.tokenHash, keepTokenHash),
        isNull(sessions.revokedAt)
      )
    );
}

export async function revokeAllOtherActiveSessionsShopWide(keepTokenHash?: string) {
  const db = getRuntimeDb();
  const { sessions } = getRuntimeTables();
  const conds = [isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())];
  if (keepTokenHash) {
    conds.push(ne(sessions.tokenHash, keepTokenHash));
  }
  const rows = await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(...conds))
    .returning({ id: sessions.id, userId: sessions.userId });
  return rows.length;
}

export async function listActiveSessionsForSecurity(currentTokenHash?: string) {
  const db = getRuntimeDb();
  const { sessions, users } = getRuntimeTables();
  const now = new Date();
  const rows = await db
    .select({
      id: sessions.id,
      tokenHash: sessions.tokenHash,
      userId: sessions.userId,
      username: users.username,
      fullName: users.fullName,
      role: users.role,
      isActiveUser: users.isActive,
      userLastLoginAt: users.lastLoginAt,
      userAgent: sessions.userAgent,
      ipAddress: sessions.ipAddress,
      lastActivityAt: sessions.lastActivityAt,
      expiresAt: sessions.expiresAt,
      createdAt: sessions.createdAt,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(isNull(sessions.revokedAt), gt(sessions.expiresAt, now)))
    .orderBy(desc(sessions.lastActivityAt), desc(sessions.id))
    .limit(100);

  return rows.map(({ tokenHash, ...rest }) => ({
    ...rest,
    isCurrent: Boolean(currentTokenHash && tokenHash === currentTokenHash),
  }));
}
