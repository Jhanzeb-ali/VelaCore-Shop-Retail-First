import type { NextRequest, NextResponse } from 'next/server';
import { ensureRuntimeSchemaReady } from '@velacore/db/runtime.ts';
import {
  createSessionRecord,
  generateSessionToken,
  hashSessionToken,
  listActiveSessionsForSecurity,
  lookupActiveSessionByToken,
  revokeAllOtherActiveSessionsShopWide,
  revokeAllUserSessions,
  revokeOtherUserSessions,
  revokeSessionByHash,
  revokeSessionById,
  SESSION_DURATION_MS,
} from '@velacore/server/lib/auth/session.ts';
import {
  logoutAllUserSessions,
  logoutSingleSession,
  sanitizePublicUser,
} from '@velacore/server/services/auth.service.ts';
import {
  clearSessionCookie,
  getBearerToken,
  getSessionCookieToken,
  verifyCsrfAndOrigin,
} from './cookies.ts';
import { verifyFirebaseGoogleIdentity } from './firebase.ts';
import type { AuthenticatedUser } from './guards.ts';
import { getClientIp, safeJsonError } from './request-meta.ts';

export {
  createSessionRecord,
  generateSessionToken,
  hashSessionToken,
  listActiveSessionsForSecurity,
  lookupActiveSessionByToken,
  logoutAllUserSessions,
  logoutSingleSession,
  revokeAllOtherActiveSessionsShopWide,
  revokeAllUserSessions,
  revokeOtherUserSessions,
  revokeSessionByHash,
  revokeSessionById,
  SESSION_DURATION_MS,
};

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isAllowedDuringPasswordChange(req: NextRequest): boolean {
  const pathname = req.nextUrl.pathname;
  if (pathname === '/api/auth/me') return true;
  if (pathname === '/api/auth/change-password') return true;
  if (pathname === '/api/auth/logout') return true;
  if (pathname === '/api/auth/logout-all') return true;
  if (pathname === '/api/settings' && req.method === 'GET') return true;
  return false;
}

export type AuthResolutionResult =
  | {
      authenticated: true;
      user: AuthenticatedUser;
      sessionTokenHash?: string;
      sessionExpiresAt?: Date;
      usingCookie: boolean;
    }
  | {
      authenticated: false;
      response: NextResponse;
    };

export async function resolveAuthFromRequest(
  req: NextRequest,
  options: { checkCsrf?: boolean; allowFirebaseBearer?: boolean } = {}
): Promise<AuthResolutionResult> {
  await ensureRuntimeSchemaReady();
  const cookieToken = getSessionCookieToken(req);
  const bearerToken = getBearerToken(req);

  if (!cookieToken && !bearerToken) {
    return {
      authenticated: false,
      response: safeJsonError(401, 'UNAUTHORIZED', 'Authentication required'),
    };
  }

  const primaryToken = cookieToken || bearerToken!;
  const usingCookie = Boolean(cookieToken && primaryToken === cookieToken);

  if (
    options.checkCsrf !== false &&
    usingCookie &&
    MUTATING_METHODS.has(req.method.toUpperCase())
  ) {
    if (!verifyCsrfAndOrigin(req)) {
      return {
        authenticated: false,
        response: safeJsonError(403, 'CSRF_FAILED', 'Invalid request origin or missing CSRF header'),
      };
    }
  }

  const sessionRow = await lookupActiveSessionByToken(primaryToken);
  if (sessionRow) {
    if (!sessionRow.isActive) {
      await revokeSessionByHash(sessionRow.tokenHash);
      const res = safeJsonError(
        403,
        'ACCOUNT_INACTIVE',
        'Account has been deactivated. Contact the shop owner.'
      );
      if (usingCookie) clearSessionCookie(req, res);
      return { authenticated: false, response: res };
    }

    if (sessionRow.role !== 'owner') {
      if (!sessionRow.assignedShopId || !sessionRow.assignedShopCode) {
        await revokeSessionByHash(sessionRow.tokenHash);
        const res = safeJsonError(
          403,
          'SHOP_NOT_ASSIGNED',
          'No shop is assigned to this shopkeeper account. Contact the owner.'
        );
        if (usingCookie) clearSessionCookie(req, res);
        return { authenticated: false, response: res };
      }
      if (sessionRow.assignedShopStatus !== 'active') {
        await revokeSessionByHash(sessionRow.tokenHash);
        const res = safeJsonError(
          403,
          'ASSIGNED_SHOP_INACTIVE',
          `Your assigned shop (${sessionRow.assignedShopName}) is currently ${sessionRow.assignedShopStatus}. Contact the owner.`
        );
        if (usingCookie) clearSessionCookie(req, res);
        return { authenticated: false, response: res };
      }
    }

    const publicUser = sanitizePublicUser({ ...sessionRow, id: sessionRow.userId });
    const authUser: AuthenticatedUser = {
      ...publicUser,
      uid: sessionRow.uid,
      status: publicUser.isActive ? 'active' : 'inactive',
    };

    if (authUser.mustChangePassword && !isAllowedDuringPasswordChange(req)) {
      return {
        authenticated: false,
        response: safeJsonError(
          403,
          'PASSWORD_CHANGE_REQUIRED',
          'You must change your temporary password before accessing shop operations.'
        ),
      };
    }

    return {
      authenticated: true,
      user: authUser,
      sessionTokenHash: sessionRow.tokenHash,
      sessionExpiresAt: sessionRow.sessionExpiresAt,
      usingCookie,
    };
  }

  // Fallback to Firebase ID token verification when a Bearer token is presented
  if (bearerToken && options.allowFirebaseBearer !== false) {
    const fbRes = await verifyFirebaseGoogleIdentity({
      idToken: bearerToken,
      ipAddress: getClientIp(req),
      allowDuringPasswordChange: isAllowedDuringPasswordChange(req),
    });

    if (fbRes.ok) {
      return {
        authenticated: true,
        user: fbRes.user,
        usingCookie: false,
      };
    }

    if (fbRes.status === 403) {
      return {
        authenticated: false,
        response: safeJsonError(403, fbRes.code, fbRes.message),
      };
    }
  }

  const expiredRes = safeJsonError(
    401,
    'SESSION_EXPIRED',
    'Unauthorized: Session expired or invalid'
  );
  if (usingCookie) {
    clearSessionCookie(req, expiredRes);
  }
  return { authenticated: false, response: expiredRes };
}
