import type { NextRequest, NextResponse } from 'next/server';
import { verifyCronRequestSecret } from '@velacore/server/services/automation.service.ts';
import {
  getClientIp,
  getUserAgent,
  requireAuth,
  requireOwner,
  requirePermission,
  resolveAuthFromRequest,
  type AuthContext,
  type Permission,
} from '../auth/index.ts';
import { apiError } from './responses.ts';

export { getClientIp, getUserAgent, resolveAuthFromRequest, type AuthContext, type Permission };

export async function authenticateRequest(
  req: NextRequest,
  options?: {
    checkCsrf?: boolean;
    ownerOnly?: boolean;
    permission?: Permission;
    allowFirebaseBearer?: boolean;
  }
): Promise<{ ok: true; auth: AuthContext } | { ok: false; response: NextResponse }> {
  const isReadOnly = req.method === 'GET' || req.method === 'HEAD';
  const checkCsrf = options?.checkCsrf ?? !isReadOnly;

  const authRes = await requireAuth(req, {
    checkCsrf,
    allowFirebaseBearer: options?.allowFirebaseBearer,
  });
  if (!authRes.ok) {
    return authRes;
  }

  if (options?.ownerOnly) {
    const ownerErr = requireOwner(authRes.auth);
    if (ownerErr) {
      return { ok: false, response: ownerErr };
    }
  }

  if (options?.permission) {
    const permErr = requirePermission(authRes.auth, options.permission);
    if (permErr) {
      return { ok: false, response: permErr };
    }
  }

  return authRes;
}

export function authenticateCronSecret(
  req: NextRequest
): { ok: true } | { ok: false; response: NextResponse } {
  const check = verifyCronRequestSecret({
    authorization: req.headers.get('authorization') ?? undefined,
    xCronSecret: req.headers.get('x-cron-secret') ?? undefined,
  });
  if (!check.ok) {
    return {
      ok: false,
      response: apiError(check.status, check.code, check.error, 'structured'),
    };
  }
  return { ok: true };
}
