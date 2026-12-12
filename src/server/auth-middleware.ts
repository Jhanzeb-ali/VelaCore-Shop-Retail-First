import type { Request, Response, NextFunction } from 'express';
import { eq } from 'drizzle-orm';
import { getRuntimeDb, getRuntimeTables } from '../db/runtime.ts';
import { TursoConfigError } from '../db/turso.ts';
import { adminAuth } from './firebase-admin.ts';
import { writeAuditLog } from './security.ts';
import {
  clearSessionCookie,
  getSessionCookieToken,
  verifyCsrfAndOrigin,
} from './lib/auth/cookies.ts';
import { lookupActiveSessionByToken, revokeSessionByHash } from './lib/auth/session.ts';
import { sanitizePublicUser } from './services/auth.service.ts';

export interface AuthenticatedUser {
  id: number;
  uid: string | null;
  username: string;
  email: string | null;
  fullName: string;
  phone: string | null;
  role: 'owner' | 'seller';
  status: 'active' | 'inactive';
  isActive: boolean;
  mustChangePassword: boolean;
}

export interface AuthRequest extends Request {
  authUser?: AuthenticatedUser;
  sessionTokenHash?: string;
  sessionExpiresAt?: Date;
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isAllowedDuringPasswordChange(req: Request): boolean {
  const fullPath = `${req.baseUrl}${req.path}`;
  if (fullPath === '/api/auth/me') return true;
  if (fullPath === '/api/auth/change-password') return true;
  if (fullPath === '/api/auth/logout') return true;
  if (fullPath === '/api/auth/logout-all') return true;
  if (fullPath === '/api/settings' && req.method === 'GET') return true;
  return false;
}

export type AuthResolutionResult =
  | { authenticated: true; user: AuthenticatedUser; sessionTokenHash?: string; sessionExpiresAt?: Date }
  | { authenticated: false; status: 401 | 403; code: string; message: string };

export async function resolveAuthFromRequest(
  req: Request,
  res: Response,
  options: { checkCsrf?: boolean } = {}
): Promise<AuthResolutionResult> {
  const cookieToken = getSessionCookieToken(req);
  const authHeader = req.headers.authorization;
  const bearerToken =
    authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : null;

  if (!cookieToken && !bearerToken) {
    return {
      authenticated: false,
      status: 401,
      code: 'UNAUTHORIZED',
      message: 'Authentication required',
    };
  }

  // 1. Prefer HttpOnly session cookie (or bearer session token if explicitly passed)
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
        status: 403,
        code: 'CSRF_FAILED',
        message: 'Invalid request origin or missing CSRF header',
      };
    }
  }

  const sessionRow = await lookupActiveSessionByToken(primaryToken);
  if (sessionRow) {
    if (!sessionRow.isActive) {
      await revokeSessionByHash(sessionRow.tokenHash);
      if (usingCookie) clearSessionCookie(req, res);
      return {
        authenticated: false,
        status: 403,
        code: 'ACCOUNT_INACTIVE',
        message: 'Account has been deactivated. Contact the shop owner.',
      };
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
        status: 403,
        code: 'PASSWORD_CHANGE_REQUIRED',
        message: 'You must change your temporary password before accessing shop operations.',
      };
    }

    return {
      authenticated: true,
      user: authUser,
      sessionTokenHash: sessionRow.tokenHash,
      sessionExpiresAt: sessionRow.sessionExpiresAt,
    };
  }

  // 2. If only bearer token was provided, verify Firebase ID token (for Google Sign-In exchange)
  if (bearerToken) {
    try {
      const db = getRuntimeDb();
      const { users } = getRuntimeTables();
      const decoded = await adminAuth.verifyIdToken(bearerToken);
      const existingByUid = await db
        .select()
        .from(users)
        .where(eq(users.uid, decoded.uid))
        .limit(1);

      let matchedUser = existingByUid[0];

      if (!matchedUser && decoded.email && decoded.email_verified === true) {
        const existingByEmail = await db
          .select()
          .from(users)
          .where(eq(users.email, decoded.email.toLowerCase()))
          .limit(1);
        if (existingByEmail.length > 0) {
          const [updated] = await db
            .update(users)
            .set({ uid: decoded.uid, updatedAt: new Date() })
            .where(eq(users.id, existingByEmail[0].id))
            .returning();
          matchedUser = updated;
        }
      }

      if (!matchedUser) {
        await writeAuditLog({
          userId: null,
          userRole: 'anonymous',
          action: 'GOOGLE_SIGNIN_DENIED',
          entityType: 'user',
          entityId: decoded.uid,
          newValues: {
            email: decoded.email ? decoded.email.toLowerCase() : null,
            emailVerified: Boolean(decoded.email_verified),
          },
          ipAddress: req.ip,
        }).catch((err) => {
          console.error('Audit log write failed for GOOGLE_SIGNIN_DENIED:', err);
        });

        return {
          authenticated: false,
          status: 403,
          code: 'FORBIDDEN',
          message:
            'Access denied. Complete initial Owner setup with your bootstrap secret, or ask the shop owner for an account.',
        };
      }

      if (!matchedUser.isActive) {
        return {
          authenticated: false,
          status: 403,
          code: 'ACCOUNT_INACTIVE',
          message: 'Account has been deactivated. Contact the shop owner.',
        };
      }

      const publicUser = sanitizePublicUser(matchedUser);
      const authUser: AuthenticatedUser = {
        ...publicUser,
        uid: matchedUser.uid,
        status: publicUser.isActive ? 'active' : 'inactive',
      };

      if (authUser.mustChangePassword && !isAllowedDuringPasswordChange(req)) {
        return {
          authenticated: false,
          status: 403,
          code: 'PASSWORD_CHANGE_REQUIRED',
          message: 'You must change your temporary password before accessing shop operations.',
        };
      }

      return {
        authenticated: true,
        user: authUser,
      };
    } catch {
      // fall through to 401
    }
  }

  if (usingCookie) {
    clearSessionCookie(req, res);
  }

  return {
    authenticated: false,
    status: 401,
    code: 'SESSION_EXPIRED',
    message: 'Unauthorized: Session expired or invalid',
  };
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authRes = await resolveAuthFromRequest(req, res, { checkCsrf: true });
    if (!authRes.authenticated) {
      res.status(authRes.status).json({
        success: false,
        error: { code: authRes.code, message: authRes.message },
      });
      return;
    }

    req.authUser = authRes.user;
    req.sessionTokenHash = authRes.sessionTokenHash;
    req.sessionExpiresAt = authRes.sessionExpiresAt;
    next();
  } catch (error) {
    if (error instanceof TursoConfigError) {
      res.status(error.statusCode).json({
        success: false,
        error: { code: error.code, message: error.message },
      });
      return;
    }
    console.error('Authentication middleware error:', error);
    res.status(500).json({
      success: false,
      error: { code: 'AUTH_ERROR', message: 'Authentication verification failed' },
    });
  }
};

export const requireOwner = (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): void => {
  if (!req.authUser) {
    res.status(401).json({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
    });
    return;
  }
  if (req.authUser.role !== 'owner') {
    res.status(403).json({
      success: false,
      error: { code: 'FORBIDDEN', message: 'Forbidden: Owner authorization required' },
    });
    return;
  }
  next();
};
