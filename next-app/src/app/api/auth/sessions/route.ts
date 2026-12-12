import type { NextRequest } from 'next/server';
import {
  requireAuth,
  requireOwner,
  requirePermission,
} from '../../../../lib/auth/guards.ts';
import {
  handleNextAuthRouteError,
  safeJsonOk,
} from '../../../../lib/auth/request-meta.ts';
import { listActiveSessionsForSecurity } from '../../../../lib/auth/session.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const authRes = await requireAuth(req, { checkCsrf: false });
    if (!authRes.ok) {
      return authRes.response;
    }

    const ownerDenied = requireOwner(authRes.auth);
    if (ownerDenied) {
      return ownerDenied;
    }

    const permDenied = requirePermission(authRes.auth, 'security:manage');
    if (permDenied) {
      return permDenied;
    }

    const sessions = await listActiveSessionsForSecurity(authRes.auth.sessionTokenHash);
    return safeJsonOk({
      success: true,
      data: { sessions },
      sessions,
    });
  } catch (error) {
    return handleNextAuthRouteError(
      'Next.js /api/auth/sessions error:',
      error,
      'INTERNAL_ERROR',
      'Failed to load active sessions'
    );
  }
}
