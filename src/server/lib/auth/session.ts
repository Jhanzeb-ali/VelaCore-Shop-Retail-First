import crypto from 'node:crypto';
import { and, desc, eq, gt, isNull, lte, ne } from 'drizzle-orm';
import {
  getRuntimeDb,
  getRuntimeTables,
  type RuntimeDb,
} from '../../../db/runtime.ts';

export const SESSION_DURATION_MS = 1000 * 60 * 60 * 12; // 12 hours default
const ACTIVITY_TOUCH_INTERVAL_MS = 1000 * 60 * 5; // 5 minutes
const ACTIVITY_TOUCH_COALESCE_MS = 10_000;
const MAX_TOUCH_SNAPSHOTS = 2_000;

const inFlightActivityTouches = new Map<string, Promise<void>>();
const recentTouchSnapshots = new Map<
  string,
  { observedLastActivityMs: number; touchedAtMs: number }
>();

export function resetSessionTouchCache() {
  inFlightActivityTouches.clear();
  recentTouchSnapshots.clear();
}

function recordTouchSnapshot(tokenHash: string, observedLastActivityMs: number, touchedAtMs: number) {
  if (recentTouchSnapshots.size >= MAX_TOUCH_SNAPSHOTS) {
    const firstKey = recentTouchSnapshots.keys().next().value;
    if (firstKey !== undefined) {
      recentTouchSnapshots.delete(firstKey);
    }
  }
  recentTouchSnapshots.set(tokenHash, { observedLastActivityMs, touchedAtMs });
}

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
    activeShopId?: number | null;
    userAgent?: string | null;
    ipAddress?: string | null;
    ttlMinutes?: number;
  },
  executor?: DbExecutor
): Promise<{ rawToken: string; tokenHash: string; expiresAt: Date }> {
  const db = executor ?? getRuntimeDb();
  const { platformSettings, sessions } = getRuntimeTables();
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const now = new Date();

  let effectiveTtlMinutes = params.ttlMinutes;
  if (effectiveTtlMinutes === undefined) {
    const reader: RuntimeDb =
      typeof db.select === 'function' ? (db as RuntimeDb) : getRuntimeDb();
    const [platformRow] = await reader
      .select({ sessionTimeoutMinutes: platformSettings.sessionTimeoutMinutes })
      .from(platformSettings)
      .limit(1);
    effectiveTtlMinutes = platformRow?.sessionTimeoutMinutes ?? 720;
  }

  const clampedMinutes =
    effectiveTtlMinutes && Number.isFinite(effectiveTtlMinutes)
      ? Math.min(1440, Math.max(30, Math.round(effectiveTtlMinutes)))
      : 720;
  const expiresAt = new Date(now.getTime() + clampedMinutes * 60_000);

  await db.insert(sessions).values({
    tokenHash,
    userId: params.userId,
    activeShopId: params.activeShopId ?? null,
    userAgent: params.userAgent ? params.userAgent.slice(0, 300) : null,
    ipAddress: params.ipAddress ? params.ipAddress.slice(0, 64) : null,
    expiresAt,
    lastActivityAt: now,
  });

  return { rawToken, tokenHash, expiresAt };
}

export async function lookupActiveSessionByToken(rawToken: string) {
  const db = getRuntimeDb();
  const { sessions, shops, users } = getRuntimeTables();
  const tokenHash = hashSessionToken(rawToken);
  const now = new Date();

  const rows = await db
    .select({
      sessionId: sessions.id,
      sessionExpiresAt: sessions.expiresAt,
      sessionLastActivityAt: sessions.lastActivityAt,
      activeShopId: sessions.activeShopId,
      userId: users.id,
      uid: users.uid,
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
      lastLoginAt: users.lastLoginAt,
      createdAt: users.createdAt,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .leftJoin(shops, eq(users.assignedShopId, shops.id))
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
  const observedLastActivityMs = row.sessionLastActivityAt.getTime();
  const nowMs = now.getTime();

  if (nowMs - observedLastActivityMs > ACTIVITY_TOUCH_INTERVAL_MS) {
    const recent = recentTouchSnapshots.get(tokenHash);
    const recentlyTouchedSameState =
      recent !== undefined &&
      recent.observedLastActivityMs === observedLastActivityMs &&
      nowMs - recent.touchedAtMs < ACTIVITY_TOUCH_COALESCE_MS;

    if (!recentlyTouchedSameState) {
      const existingTouch = inFlightActivityTouches.get(tokenHash);
      if (existingTouch) {
        await existingTouch;
      } else {
        const staleBefore = new Date(nowMs - ACTIVITY_TOUCH_INTERVAL_MS);
        const touchPromise = (async () => {
          await db
            .update(sessions)
            .set({ lastActivityAt: now })
            .where(
              and(
                eq(sessions.id, row.sessionId),
                isNull(sessions.revokedAt),
                gt(sessions.expiresAt, now),
                lte(sessions.lastActivityAt, staleBefore)
              )
            )
            .catch(() => {});
          recordTouchSnapshot(tokenHash, observedLastActivityMs, nowMs);
        })().finally(() => {
          if (inFlightActivityTouches.get(tokenHash) === touchPromise) {
            inFlightActivityTouches.delete(tokenHash);
          }
        });
        inFlightActivityTouches.set(tokenHash, touchPromise);
        await touchPromise;
      }
    }
  }

  return { ...row, tokenHash };
}

export async function revokeSessionByHash(tokenHash: string): Promise<void> {
  inFlightActivityTouches.delete(tokenHash);
  recentTouchSnapshots.delete(tokenHash);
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
  const { sessions, shops, users } = getRuntimeTables();
  const now = new Date();
  const rows = await db
    .select({
      id: sessions.id,
      tokenHash: sessions.tokenHash,
      userId: sessions.userId,
      username: users.username,
      fullName: users.fullName,
      role: users.role,
      assignedShopId: users.assignedShopId,
      assignedShopCode: shops.code,
      assignedShopName: shops.name,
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
    .leftJoin(shops, eq(users.assignedShopId, shops.id))
    .where(and(isNull(sessions.revokedAt), gt(sessions.expiresAt, now)))
    .orderBy(desc(sessions.lastActivityAt), desc(sessions.id))
    .limit(100);

  return rows.map(({ tokenHash, ...rest }) => ({
    ...rest,
    isCurrent: Boolean(currentTokenHash && tokenHash === currentTokenHash),
  }));
}
