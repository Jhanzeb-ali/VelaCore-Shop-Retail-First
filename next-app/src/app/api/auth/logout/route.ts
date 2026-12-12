import type { NextRequest } from 'next/server';
import {
  clearSessionCookie,
  getBearerToken,
  getSessionCookieToken,
  verifyCsrfAndOrigin,
} from '../../../../lib/auth/cookies.ts';
import {
  getClientIp,
  handleNextAuthRouteError,
  safeJsonError,
  safeJsonOk,
} from '../../../../lib/auth/request-meta.ts';
import {
  hashSessionToken,
  logoutSingleSession,
  lookupActiveSessionByToken,
} from '../../../../lib/auth/session.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const cookieToken = getSessionCookieToken(req);
    const bearerToken = getBearerToken(req);

    if (cookieToken && !verifyCsrfAndOrigin(req)) {
      return safeJsonError(403, 'CSRF_FAILED', 'Invalid request origin or missing CSRF header');
    }

    const rawToken = cookieToken || bearerToken;
    if (rawToken) {
      const session = await lookupActiveSessionByToken(rawToken);
      const tokenHash = hashSessionToken(rawToken);
      await logoutSingleSession(
        session?.userId,
        session?.role,
        tokenHash,
        getClientIp(req)
      );
    }

    const res = safeJsonOk({
      success: true,
      data: { loggedOut: true },
      ok: true,
      message: 'Signed out successfully',
    });
    clearSessionCookie(req, res);
    return res;
  } catch (error) {
    const errRes = handleNextAuthRouteError(
      'Next.js logout error:',
      error,
      'INTERNAL_ERROR',
      'Failed to log out'
    );
    clearSessionCookie(req, errRes);
    return errRes;
  }
}
