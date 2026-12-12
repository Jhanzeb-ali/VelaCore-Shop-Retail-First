import type { NextRequest } from 'next/server';
import { requireAuth } from '../../../../lib/auth/guards.ts';
import {
  handleNextAuthRouteError,
  safeJsonOk,
} from '../../../../lib/auth/request-meta.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const authRes = await requireAuth(req, { checkCsrf: false });
    if (!authRes.ok) {
      return authRes.response;
    }

    return safeJsonOk({
      success: true,
      data: {
        user: authRes.auth.user,
        expiresAt: authRes.auth.sessionExpiresAt
          ? authRes.auth.sessionExpiresAt.toISOString()
          : null,
      },
      user: authRes.auth.user,
    });
  } catch (error) {
    return handleNextAuthRouteError(
      'Next.js /api/auth/me error:',
      error,
      'AUTH_ERROR',
      'Authentication verification failed'
    );
  }
}
