import type { NextRequest } from 'next/server';
import { clearSessionCookie } from '../../../../lib/auth/cookies.ts';
import { requireAuth } from '../../../../lib/auth/guards.ts';
import {
  handleNextAuthRouteError,
  safeJsonOk,
} from '../../../../lib/auth/request-meta.ts';
import { logoutAllUserSessions } from '../../../../lib/auth/session.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const authRes = await requireAuth(req, { checkCsrf: true });
    if (!authRes.ok) {
      return authRes.response;
    }

    await logoutAllUserSessions(
      authRes.auth.user.id,
      authRes.auth.user.role,
      authRes.auth.ipAddress
    );

    const res = safeJsonOk({
      success: true,
      data: { loggedOutAll: true },
      message: 'All active sessions revoked',
    });
    clearSessionCookie(req, res);
    return res;
  } catch (error) {
    return handleNextAuthRouteError(
      'Next.js logout-all error:',
      error,
      'INTERNAL_ERROR',
      'Failed to revoke all sessions'
    );
  }
}
