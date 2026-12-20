import type { NextRequest } from 'next/server';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { ensureRuntimeSchemaReady, getRuntimeDb, getRuntimeTables } from '@velacore/db/runtime.ts';
import { writeAuditLog } from '@velacore/server/security.ts';
import {
  getBearerToken,
  getSessionCookieToken,
  setSessionCookie,
  verifyCsrfAndOrigin,
} from '../../../../lib/auth/cookies.ts';
import { verifyFirebaseGoogleIdentity } from '../../../../lib/auth/firebase.ts';
import { enforceRateLimit } from '../../../../lib/auth/rate-limit.ts';
import {
  getClientIp,
  getUserAgent,
  handleNextAuthRouteError,
  parseJsonBody,
  safeJsonError,
  safeJsonOk,
} from '../../../../lib/auth/request-meta.ts';
import { createSessionRecord } from '../../../../lib/auth/session.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const googleAuthBodySchema = z.object({
  idToken: z.string().trim().min(10, 'Invalid Firebase ID token').max(8192).optional(),
});

export async function POST(req: NextRequest) {
  try {
    await ensureRuntimeSchemaReady();
    const ipAddress = getClientIp(req);

    // Rate limit Google token verification attempts by IP
    const rate = await enforceRateLimit(
      `google-auth:${ipAddress || 'unknown'}`,
      25,
      60_000,
      'Too many Google sign-in attempts'
    );
    if (!rate.allowed) {
      return rate.response;
    }

    // If caller holds a cookie session during a mutating POST, enforce CSRF/Origin policy
    if (getSessionCookieToken(req) && !verifyCsrfAndOrigin(req)) {
      return safeJsonError(403, 'CSRF_FAILED', 'Invalid request origin or missing CSRF header');
    }

    const bodyRes = await parseJsonBody(req, { allowEmpty: true });
    if (!bodyRes.ok) {
      return bodyRes.response;
    }

    const parsedBody = googleAuthBodySchema.safeParse(bodyRes.data || {});
    if (!parsedBody.success) {
      return safeJsonError(
        400,
        'VALIDATION_ERROR',
        parsedBody.error.issues[0]?.message || 'Invalid authentication payload'
      );
    }

    const idToken = getBearerToken(req) || parsedBody.data.idToken || null;
    if (!idToken) {
      return safeJsonError(401, 'UNAUTHORIZED', 'Firebase ID token is required');
    }

    const verified = await verifyFirebaseGoogleIdentity({
      idToken,
      ipAddress,
      allowDuringPasswordChange: false,
    });

    if (!verified.ok) {
      return safeJsonError(verified.status, verified.code, verified.message);
    }

    const db = getRuntimeDb();
    const { users } = getRuntimeTables();
    await db
      .update(users)
      .set({ lastLoginAt: new Date(), updatedAt: new Date() })
      .where(eq(users.id, verified.user.id));

    const session = await createSessionRecord({
      userId: verified.user.id,
      activeShopId: verified.user.role === 'seller' ? verified.user.assignedShopId : null,
      userAgent: getUserAgent(req),
      ipAddress,
    });

    await writeAuditLog({
      shopId: verified.user.assignedShopId ?? null,
      userId: verified.user.id,
      userRole: verified.user.role,
      action: 'LOGIN',
      entityType: 'user',
      entityId: verified.user.id,
      newValues: { method: 'google', assignedShopId: verified.user.assignedShopId ?? null },
      ipAddress,
    });

    const res = safeJsonOk({
      success: true,
      data: {
        user: verified.user,
        expiresAt: session.expiresAt.toISOString(),
      },
      user: verified.user,
      expiresAt: session.expiresAt.toISOString(),
      message: 'Google Sign-In verified',
    });
    setSessionCookie(req, res, session.rawToken, session.expiresAt);
    return res;
  } catch (error) {
    return handleNextAuthRouteError(
      'Next.js Google auth error:',
      error,
      'INTERNAL_ERROR',
      'Failed to complete Google sign-in'
    );
  }
}
