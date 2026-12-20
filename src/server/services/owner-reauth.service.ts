import { and, eq, gt, isNull } from 'drizzle-orm';
import { getRuntimeDb, getRuntimeTables, type RuntimeDb } from '../../db/runtime.ts';
import {
  checkRateLimit,
  generateSessionToken,
  hashToken,
  verifyPassword,
  writeAuditLog,
} from '../security.ts';

export type OwnerActionType =
  | 'delete'
  | 'void'
  | 'edit'
  | 'archive'
  | 'shop_manage'
  | 'user_manage'
  | 'security_action';

export const OWNER_CONFIRMATION_TTL_MS = 5 * 60_000; // 5 minutes single-use window

export async function issueOwnerActionConfirmation(params: {
  ownerUserId: number;
  password: string;
  actionType: OwnerActionType;
  entityType: string;
  entityId?: string | number | null;
  shopId?: number | null;
  ipAddress?: string | null;
}): Promise<
  | { ok: true; confirmationToken: string; expiresAt: Date }
  | { ok: false; status: number; code: string; error: string }
> {
  const ip = params.ipAddress || 'unknown';
  const rate = await checkRateLimit(`owner-reauth:${params.ownerUserId}:${ip}`, 10, 5 * 60_000);
  if (!rate.allowed) {
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      error: `Too many confirmation attempts. Try again in ${rate.retryAfterSec}s.`,
    };
  }

  const db = getRuntimeDb();
  const { ownerActionConfirmations, users } = getRuntimeTables();
  const [owner] = await db
    .select()
    .from(users)
    .where(eq(users.id, params.ownerUserId))
    .limit(1);

  if (!owner || owner.role !== 'owner' || !owner.isActive) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Only an active owner account can confirm sensitive operations.',
    };
  }

  if (!owner.passwordHash) {
    return {
      ok: false,
      status: 400,
      code: 'NO_PASSWORD_SET',
      error: 'Owner account password is not configured for password confirmation.',
    };
  }

  const valid = await verifyPassword(params.password, owner.passwordHash);
  if (!valid) {
    await writeAuditLog({
      shopId: params.shopId ?? null,
      userId: owner.id,
      userRole: owner.role,
      action: 'OWNER_REAUTH_FAILED',
      actionResult: 'failed',
      entityType: params.entityType,
      entityId: params.entityId ?? null,
      newValues: { actionType: params.actionType },
      ipAddress: params.ipAddress ?? null,
    });
    return {
      ok: false,
      status: 401,
      code: 'INVALID_OWNER_PASSWORD',
      error: 'Incorrect owner password.',
    };
  }

  const rawToken = generateSessionToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + OWNER_CONFIRMATION_TTL_MS);

  await db.insert(ownerActionConfirmations).values({
    tokenHash,
    ownerUserId: owner.id,
    actionType: params.actionType,
    entityType: params.entityType,
    entityId: params.entityId != null ? String(params.entityId) : null,
    shopId: params.shopId ?? null,
    ipAddress: params.ipAddress ?? null,
    expiresAt,
  });

  await writeAuditLog({
    shopId: params.shopId ?? null,
    userId: owner.id,
    userRole: owner.role,
    action: 'OWNER_ACTION_CONFIRMED',
    actionResult: 'allowed',
    entityType: params.entityType,
    entityId: params.entityId ?? null,
    newValues: { actionType: params.actionType, expiresAt: expiresAt.toISOString() },
    ipAddress: params.ipAddress ?? null,
  });

  return {
    ok: true,
    confirmationToken: rawToken,
    expiresAt,
  };
}

export async function consumeOwnerActionConfirmation(params: {
  token: string | null | undefined;
  ownerUserId: number;
  actionType: OwnerActionType;
  entityType: string;
  entityId?: string | number | null;
  shopId?: number | null;
  ipAddress?: string | null;
  executor?: Pick<RuntimeDb, 'select' | 'update' | 'insert'>;
}): Promise<{ ok: true } | { ok: false; status: number; code: string; error: string }> {
  const cleanToken = params.token?.trim();
  if (!cleanToken) {
    return {
      ok: false,
      status: 403,
      code: 'OWNER_REAUTH_REQUIRED',
      error: 'Owner password confirmation is required for this sensitive operation.',
    };
  }

  const db = params.executor ?? getRuntimeDb();
  const { ownerActionConfirmations } = getRuntimeTables();
  const tokenHash = hashToken(cleanToken);
  const now = new Date();

  const [record] = await db
    .select()
    .from(ownerActionConfirmations)
    .where(
      and(
        eq(ownerActionConfirmations.tokenHash, tokenHash),
        eq(ownerActionConfirmations.ownerUserId, params.ownerUserId),
        isNull(ownerActionConfirmations.usedAt),
        gt(ownerActionConfirmations.expiresAt, now)
      )
    )
    .limit(1);

  if (!record) {
    await writeAuditLog(
      {
        shopId: params.shopId ?? null,
        userId: params.ownerUserId,
        userRole: 'owner',
        action: 'OWNER_REAUTH_TOKEN_REJECTED',
        actionResult: 'denied',
        entityType: params.entityType,
        entityId: params.entityId ?? null,
        newValues: { actionType: params.actionType, reason: 'missing_expired_or_reused' },
        ipAddress: params.ipAddress ?? null,
      },
      params.executor
    ).catch(() => {});

    return {
      ok: false,
      status: 403,
      code: 'OWNER_REAUTH_INVALID_OR_EXPIRED',
      error: 'Owner confirmation token is invalid, expired, or already used. Please re-enter your password.',
    };
  }

  if (
    record.actionType !== params.actionType ||
    record.entityType !== params.entityType ||
    (record.entityId !== null &&
      params.entityId !== undefined &&
      params.entityId !== null &&
      record.entityId !== String(params.entityId)) ||
    (record.shopId !== null &&
      params.shopId !== undefined &&
      params.shopId !== null &&
      record.shopId !== params.shopId)
  ) {
    return {
      ok: false,
      status: 403,
      code: 'OWNER_REAUTH_SCOPE_MISMATCH',
      error: 'Owner confirmation token does not match the target operation.',
    };
  }

  const consumed = await db
    .update(ownerActionConfirmations)
    .set({ usedAt: now })
    .where(
      and(
        eq(ownerActionConfirmations.id, record.id),
        isNull(ownerActionConfirmations.usedAt)
      )
    )
    .returning({ id: ownerActionConfirmations.id });

  if (consumed.length === 0) {
    return {
      ok: false,
      status: 403,
      code: 'OWNER_REAUTH_INVALID_OR_EXPIRED',
      error: 'Owner confirmation token was already used. Please re-enter your password.',
    };
  }

  return { ok: true };
}
