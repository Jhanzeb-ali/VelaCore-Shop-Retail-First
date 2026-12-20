import type { NextRequest, NextResponse } from 'next/server';
import {
  hasPermission,
  type Permission,
  type UserRole,
} from '@velacore/server/lib/auth/permissions.ts';
import { getClientIp, getUserAgent, safeJsonError } from './request-meta.ts';
import { resolveAuthFromRequest } from './session.ts';

export { hasPermission, type Permission, type UserRole };

export interface AuthenticatedUser {
  id: number;
  uid: string | null;
  username: string;
  email: string | null;
  fullName: string;
  phone: string | null;
  role: 'owner' | 'seller';
  assignedShopId: number | null;
  assignedShopCode: string | null;
  assignedShopName: string | null;
  assignedShopStatus: string | null;
  status: 'active' | 'inactive';
  isActive: boolean;
  mustChangePassword: boolean;
}

export interface AuthContext {
  user: AuthenticatedUser;
  sessionTokenHash?: string;
  sessionExpiresAt?: Date;
  usingCookie: boolean;
  ipAddress: string | null;
  userAgent: string | null;
}

export async function requireAuth(
  req: NextRequest,
  options: { checkCsrf?: boolean; allowFirebaseBearer?: boolean } = {}
): Promise<{ ok: true; auth: AuthContext } | { ok: false; response: NextResponse }> {
  const res = await resolveAuthFromRequest(req, options);
  if (!res.authenticated) {
    return { ok: false, response: res.response };
  }

  return {
    ok: true,
    auth: {
      user: res.user,
      sessionTokenHash: res.sessionTokenHash,
      sessionExpiresAt: res.sessionExpiresAt,
      usingCookie: res.usingCookie,
      ipAddress: getClientIp(req),
      userAgent: getUserAgent(req),
    },
  };
}

export function requireOwner(auth: AuthContext | null | undefined): NextResponse | null {
  if (!auth?.user) {
    return safeJsonError(401, 'UNAUTHORIZED', 'Authentication required');
  }
  if (auth.user.role !== 'owner') {
    return safeJsonError(403, 'FORBIDDEN', 'Forbidden: Owner authorization required');
  }
  return null;
}

export function requireSeller(auth: AuthContext | null | undefined): NextResponse | null {
  if (!auth?.user) {
    return safeJsonError(401, 'UNAUTHORIZED', 'Authentication required');
  }
  if (auth.user.role !== 'seller') {
    return safeJsonError(403, 'FORBIDDEN', 'Forbidden: Seller role required');
  }
  return null;
}

export function requirePermission(
  auth: AuthContext | null | undefined,
  permission: Permission
): NextResponse | null {
  if (!auth?.user) {
    return safeJsonError(401, 'UNAUTHORIZED', 'Authentication required');
  }
  if (!hasPermission(auth.user.role, permission)) {
    return safeJsonError(
      403,
      'FORBIDDEN',
      'Forbidden: Your account role does not permit this operation'
    );
  }
  return null;
}
