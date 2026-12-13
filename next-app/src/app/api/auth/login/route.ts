import type { NextRequest } from 'next/server';
import { ensureRuntimeSchemaReady } from '@velacore/db/runtime.ts';
import { loginSchema } from '@velacore/server/lib/validations/auth.ts';
import { loginWithPassword } from '@velacore/server/services/auth.service.ts';
import { setSessionCookie } from '../../../../lib/auth/cookies.ts';
import {
  getClientIp,
  getUserAgent,
  handleNextAuthRouteError,
  parseJsonBody,
  safeJsonError,
  safeJsonOk,
} from '../../../../lib/auth/request-meta.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const bodyRes = await parseJsonBody(req);
    if (!bodyRes.ok) {
      return bodyRes.response;
    }

    const parsed = loginSchema.safeParse(bodyRes.data);
    if (!parsed.success) {
      return safeJsonError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid credentials'
      );
    }

    await ensureRuntimeSchemaReady();
    const result = await loginWithPassword(parsed.data.identifier, parsed.data.password, {
      userAgent: getUserAgent(req),
      ipAddress: getClientIp(req),
    });

    if (!result.ok) {
      return safeJsonError(result.status, result.code, result.error);
    }

    const res = safeJsonOk({
      success: true,
      data: {
        user: result.user,
        expiresAt: result.expiresAt.toISOString(),
      },
      user: result.user,
      expiresAt: result.expiresAt.toISOString(),
      message: 'Signed in successfully',
    });
    setSessionCookie(req, res, result.rawToken, result.expiresAt);
    return res;
  } catch (error) {
    return handleNextAuthRouteError(
      'Next.js login error:',
      error,
      'INTERNAL_ERROR',
      'Login failed. Please try again.'
    );
  }
}
