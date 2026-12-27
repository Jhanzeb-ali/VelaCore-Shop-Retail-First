import { and, eq, isNull, sql } from 'drizzle-orm';
import { getRuntimeDb, getRuntimeTables } from '@velacore/db/runtime.ts';
import { adminAuth } from '@velacore/server/firebase-admin.ts';
import { writeAuditLog } from '@velacore/server/security.ts';
import { sanitizePublicUser } from '@velacore/server/services/auth.service.ts';
import type { AuthenticatedUser } from './guards.ts';

export type FirebaseVerificationResult =
  | { ok: true; user: AuthenticatedUser }
  | {
      ok: false;
      status: 401 | 403;
      code:
        | 'FIREBASE_TOKEN_EXPIRED'
        | 'FIREBASE_TOKEN_REVOKED'
        | 'INVALID_FIREBASE_TOKEN'
        | 'EMAIL_NOT_VERIFIED'
        | 'EMAIL_MISMATCH'
        | 'FORBIDDEN'
        | 'ACCOUNT_INACTIVE'
        | 'SHOP_NOT_ASSIGNED'
        | 'ASSIGNED_SHOP_INACTIVE'
        | 'PASSWORD_CHANGE_REQUIRED';
      message: string;
    };

function classifyFirebaseTokenError(err: unknown): {
  code: 'FIREBASE_TOKEN_EXPIRED' | 'FIREBASE_TOKEN_REVOKED' | 'INVALID_FIREBASE_TOKEN';
  message: string;
} {
  const rawCode =
    err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : '';
  const rawMsg =
    err instanceof Error ? err.message.toLowerCase() : '';

  if (rawCode === 'auth/id-token-expired' || rawMsg.includes('expired')) {
    return {
      code: 'FIREBASE_TOKEN_EXPIRED',
      message: 'Firebase ID token has expired. Please sign in again.',
    };
  }
  if (rawCode === 'auth/id-token-revoked' || rawMsg.includes('revoked')) {
    return {
      code: 'FIREBASE_TOKEN_REVOKED',
      message: 'Firebase session has been revoked. Please sign in again.',
    };
  }
  return {
    code: 'INVALID_FIREBASE_TOKEN',
    message: 'Invalid Firebase authentication token',
  };
}

export async function verifyFirebaseGoogleIdentity(params: {
  idToken: string;
  ipAddress?: string | null;
  allowDuringPasswordChange?: boolean;
}): Promise<FirebaseVerificationResult> {
  let decoded: {
    uid: string;
    email?: string;
    email_verified?: boolean;
  };

  try {
    decoded = await adminAuth.verifyIdToken(params.idToken);
  } catch (err) {
    const classified = classifyFirebaseTokenError(err);
    return {
      ok: false,
      status: 401,
      code: classified.code,
      message: classified.message,
    };
  }

  if (!decoded?.uid || typeof decoded.uid !== 'string') {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_FIREBASE_TOKEN',
      message: 'Invalid Firebase authentication token',
    };
  }

  const normalizedEmail = decoded.email ? decoded.email.trim().toLowerCase() : '';

  const db = getRuntimeDb();
  const { users } = getRuntimeTables();

  const existingByUid = await db
    .select()
    .from(users)
    .where(eq(users.uid, decoded.uid))
    .limit(1);

  let matchedUser = existingByUid[0];

  if (matchedUser && normalizedEmail && matchedUser.email) {
    if (matchedUser.email.trim().toLowerCase() !== normalizedEmail) {
      await writeAuditLog({
        userId: matchedUser.id,
        userRole: matchedUser.role,
        action: 'GOOGLE_SIGNIN_EMAIL_MISMATCH',
        actionResult: 'denied',
        entityType: 'user',
        entityId: matchedUser.id,
        newValues: { uid: decoded.uid, attemptedEmail: normalizedEmail },
        ipAddress: params.ipAddress ?? null,
      }).catch(() => {});
      return {
        ok: false,
        status: 403,
        code: 'EMAIL_MISMATCH',
        message: 'This Google email does not match the registered email for this account.',
      };
    }
  }

  if (!matchedUser && normalizedEmail && decoded.email_verified === true) {
    const existingByEmail = await db
      .select()
      .from(users)
      .where(eq(sql`lower(${users.email})`, normalizedEmail))
      .limit(2);

    if (existingByEmail.length === 1 && !existingByEmail[0].uid) {
      const [updated] = await db
        .update(users)
        .set({ uid: decoded.uid, updatedAt: new Date() })
        .where(and(eq(users.id, existingByEmail[0].id), isNull(users.uid)))
        .returning();
      if (updated) {
        matchedUser = updated;
      }
    } else if (existingByEmail.length === 1 && existingByEmail[0].uid && existingByEmail[0].uid !== decoded.uid) {
      await writeAuditLog({
        userId: existingByEmail[0].id,
        userRole: existingByEmail[0].role,
        action: 'GOOGLE_SIGNIN_UID_CONFLICT',
        actionResult: 'denied',
        entityType: 'user',
        entityId: existingByEmail[0].id,
        newValues: { email: normalizedEmail },
        ipAddress: params.ipAddress ?? null,
      }).catch(() => {});
    }
  }

  if (!matchedUser) {
    await writeAuditLog({
      userId: null,
      userRole: 'anonymous',
      action: 'GOOGLE_SIGNIN_DENIED',
      actionResult: 'denied',
      entityType: 'user',
      entityId: decoded.uid,
      newValues: {
        email: normalizedEmail || null,
        emailVerified: Boolean(decoded.email_verified),
      },
      ipAddress: params.ipAddress ?? null,
    }).catch((err) => {
      console.error('Audit log write failed for GOOGLE_SIGNIN_DENIED:', err);
    });

    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message:
        'Access denied. Complete initial Owner setup with your bootstrap secret, or ask the shop owner for an account.',
    };
  }

  // Require verified email for Google Sign-In identity linking/usage
  if (decoded.email && decoded.email_verified !== true) {
    return {
      ok: false,
      status: 403,
      code: 'EMAIL_NOT_VERIFIED',
      message: 'A verified Google email address is required to sign in.',
    };
  }

  if (!matchedUser.isActive || matchedUser.archivedAt) {
    return {
      ok: false,
      status: 403,
      code: 'ACCOUNT_INACTIVE',
      message: 'Account has been deactivated. Contact the shop owner.',
    };
  }

  let assignedShopCode: string | null = null;
  let assignedShopName: string | null = null;
  let assignedShopStatus: string | null = null;

  if (matchedUser.role !== 'owner') {
    if (!matchedUser.assignedShopId) {
      return {
        ok: false,
        status: 403,
        code: 'SHOP_NOT_ASSIGNED',
        message: 'No shop is assigned to this shopkeeper account. Contact the owner.',
      };
    }
    const { shops } = getRuntimeTables();
    const [shopRow] = await db
      .select({
        code: shops.code,
        name: shops.name,
        status: shops.status,
      })
      .from(shops)
      .where(eq(shops.id, matchedUser.assignedShopId))
      .limit(1);

    if (!shopRow) {
      return {
        ok: false,
        status: 403,
        code: 'SHOP_NOT_ASSIGNED',
        message: 'Assigned shop was not found. Contact the owner.',
      };
    }
    if (shopRow.status !== 'active') {
      return {
        ok: false,
        status: 403,
        code: 'ASSIGNED_SHOP_INACTIVE',
        message: `Your assigned shop (${shopRow.name}) is currently ${shopRow.status}. Contact the owner.`,
      };
    }
    assignedShopCode = shopRow.code;
    assignedShopName = shopRow.name;
    assignedShopStatus = shopRow.status;
  }

  const publicUser = sanitizePublicUser({
    ...matchedUser,
    assignedShopCode,
    assignedShopName,
    assignedShopStatus,
  });
  const authUser: AuthenticatedUser = {
    ...publicUser,
    uid: matchedUser.uid,
    status: publicUser.isActive ? 'active' : 'inactive',
  };

  if (authUser.mustChangePassword && !params.allowDuringPasswordChange) {
    return {
      ok: false,
      status: 403,
      code: 'PASSWORD_CHANGE_REQUIRED',
      message: 'You must change your temporary password before accessing shop operations.',
    };
  }

  return {
    ok: true,
    user: authUser,
  };
}
