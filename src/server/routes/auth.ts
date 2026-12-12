import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { getRuntimeDb, getRuntimeTables } from '../../db/runtime.ts';
import { TursoConfigError } from '../../db/turso.ts';
import { requireAuth, type AuthRequest } from '../auth-middleware.ts';
import { writeAuditLog } from '../security.ts';
import {
  clearSessionCookie,
  getSessionCookieToken,
  setSessionCookie,
  verifyCsrfAndOrigin,
} from '../lib/auth/cookies.ts';
import {
  createSessionRecord,
  hashSessionToken,
  lookupActiveSessionByToken,
} from '../lib/auth/session.ts';
import {
  bootstrapOwnerSchema,
  changePasswordSchema,
  loginSchema,
} from '../lib/validations/auth.ts';
import {
  bootstrapOwner,
  changeUserPassword,
  getBootstrapStatus,
  loginWithPassword,
  logoutAllUserSessions,
  logoutSingleSession,
} from '../services/auth.service.ts';

const router = Router();

function handleAuthRouteError(
  res: import('express').Response,
  logLabel: string,
  error: unknown,
  code = 'INTERNAL_ERROR',
  fallbackMessage = 'Authentication request failed'
) {
  if (error instanceof TursoConfigError) {
    res.status(error.statusCode).json({
      success: false,
      error: { code: error.code, message: error.message },
    });
    return;
  }
  console.error(logLabel, error);
  res.status(500).json({
    success: false,
    error: { code, message: fallbackMessage },
  });
}

router.get('/bootstrap-status', async (_req, res) => {
  try {
    const status = await getBootstrapStatus();
    res.json({
      success: true,
      data: status,
      ...status,
    });
  } catch (error) {
    handleAuthRouteError(
      res,
      'Bootstrap status error:',
      error,
      'INTERNAL_ERROR',
      'Unable to check shop setup status'
    );
  }
});

router.post('/bootstrap-owner', async (req, res) => {
  try {
    const parsed = bootstrapOwnerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Invalid input',
        },
      });
      return;
    }

    const result = await bootstrapOwner(parsed.data, {
      userAgent: req.headers['user-agent'] || null,
      ipAddress: req.ip || null,
    });

    if (!result.ok) {
      res.status(result.status).json({
        success: false,
        error: { code: result.code, message: result.error },
      });
      return;
    }

    setSessionCookie(req, res, result.rawToken, result.expiresAt);

    res.status(201).json({
      success: true,
      data: {
        user: result.user,
        expiresAt: result.expiresAt.toISOString(),
      },
      user: result.user,
      expiresAt: result.expiresAt.toISOString(),
      message: 'Owner account initialized successfully',
    });
  } catch (error) {
    handleAuthRouteError(
      res,
      'Bootstrap owner error:',
      error,
      'INTERNAL_ERROR',
      'Failed to configure owner account'
    );
  }
});

router.post('/login', async (req, res) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Invalid credentials',
        },
      });
      return;
    }

    const result = await loginWithPassword(parsed.data.identifier, parsed.data.password, {
      userAgent: req.headers['user-agent'] || null,
      ipAddress: req.ip || null,
    });

    if (!result.ok) {
      res.status(result.status).json({
        success: false,
        error: { code: result.code, message: result.error },
      });
      return;
    }

    setSessionCookie(req, res, result.rawToken, result.expiresAt);

    res.json({
      success: true,
      data: {
        user: result.user,
        expiresAt: result.expiresAt.toISOString(),
      },
      user: result.user,
      expiresAt: result.expiresAt.toISOString(),
      message: 'Signed in successfully',
    });
  } catch (error) {
    handleAuthRouteError(
      res,
      'Login error:',
      error,
      'INTERNAL_ERROR',
      'Login failed. Please try again.'
    );
  }
});

router.post('/google-verify', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (!req.authUser) {
      res.status(401).json({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Unauthorized' },
      });
      return;
    }

    const db = getRuntimeDb();
    const { users } = getRuntimeTables();
    await db
      .update(users)
      .set({ lastLoginAt: new Date(), updatedAt: new Date() })
      .where(eq(users.id, req.authUser.id));

    const session = await createSessionRecord({
      userId: req.authUser.id,
      userAgent: req.headers['user-agent'] || null,
      ipAddress: req.ip || null,
    });
    setSessionCookie(req, res, session.rawToken, session.expiresAt);

    await writeAuditLog({
      userId: req.authUser.id,
      userRole: req.authUser.role,
      action: 'LOGIN',
      entityType: 'user',
      entityId: req.authUser.id,
      newValues: { method: 'google' },
      ipAddress: req.ip,
    });

    res.json({
      success: true,
      data: {
        user: req.authUser,
        expiresAt: session.expiresAt.toISOString(),
      },
      user: req.authUser,
      expiresAt: session.expiresAt.toISOString(),
      message: 'Google Sign-In verified',
    });
  } catch (error) {
    handleAuthRouteError(
      res,
      'Google verify error:',
      error,
      'INTERNAL_ERROR',
      'Failed to complete Google sign-in'
    );
  }
});

router.get('/me', requireAuth, async (req: AuthRequest, res) => {
  res.json({
    success: true,
    data: {
      user: req.authUser,
      expiresAt: req.sessionExpiresAt ? req.sessionExpiresAt.toISOString() : null,
    },
    user: req.authUser,
  });
});

router.post('/change-password', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (!req.authUser) {
      res.status(401).json({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
      });
      return;
    }

    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Invalid password payload',
        },
      });
      return;
    }

    const result = await changeUserPassword({
      userId: req.authUser.id,
      userRole: req.authUser.role,
      username: req.authUser.username,
      currentPassword: parsed.data.currentPassword,
      newPassword: parsed.data.newPassword,
      currentTokenHash: req.sessionTokenHash,
      ipAddress: req.ip || null,
    });

    if (!result.ok) {
      res.status(result.status).json({
        success: false,
        error: { code: result.code, message: result.error },
      });
      return;
    }

    res.json({
      success: true,
      data: { passwordChanged: true, otherSessionsRevoked: true },
      message: 'Password updated and other active sessions revoked',
    });
  } catch (error) {
    handleAuthRouteError(
      res,
      'Change password error:',
      error,
      'INTERNAL_ERROR',
      'Failed to update password'
    );
  }
});

router.post('/logout', async (req: AuthRequest, res) => {
  try {
    const cookieToken = getSessionCookieToken(req);
    const authHeader = req.headers.authorization;
    const bearerToken =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : null;

    if (cookieToken && !verifyCsrfAndOrigin(req)) {
      res.status(403).json({
        success: false,
        error: { code: 'CSRF_FAILED', message: 'Invalid request origin or missing CSRF header' },
      });
      return;
    }

    const rawToken = cookieToken || bearerToken;
    if (rawToken) {
      const session = await lookupActiveSessionByToken(rawToken);
      const tokenHash = hashSessionToken(rawToken);
      await logoutSingleSession(session?.userId, session?.role, tokenHash, req.ip || null);
    }

    clearSessionCookie(req, res);

    res.json({
      success: true,
      data: { loggedOut: true },
      ok: true,
      message: 'Signed out successfully',
    });
  } catch (error) {
    clearSessionCookie(req, res);
    handleAuthRouteError(res, 'Logout error:', error, 'INTERNAL_ERROR', 'Failed to log out');
  }
});

router.post('/logout-all', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (!req.authUser) {
      res.status(401).json({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
      });
      return;
    }

    await logoutAllUserSessions(req.authUser.id, req.authUser.role, req.ip || null);
    clearSessionCookie(req, res);

    res.json({
      success: true,
      data: { loggedOutAll: true },
      message: 'All active sessions revoked',
    });
  } catch (error) {
    handleAuthRouteError(
      res,
      'Logout all error:',
      error,
      'INTERNAL_ERROR',
      'Failed to revoke all sessions'
    );
  }
});

export default router;
