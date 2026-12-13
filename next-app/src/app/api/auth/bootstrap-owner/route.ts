import type { NextRequest } from 'next/server';
import { ensureRuntimeSchemaReady } from '@velacore/db/runtime.ts';
import { bootstrapOwnerSchema } from '@velacore/server/lib/validations/auth.ts';
import { bootstrapOwner } from '@velacore/server/services/auth.service.ts';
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
    const envSecret = process.env.OWNER_BOOTSTRAP_SECRET?.trim() || '';
    if (!envSecret) {
      return safeJsonError(
        503,
        'BOOTSTRAP_SECRET_NOT_CONFIGURED',
        'Owner bootstrap is disabled until OWNER_BOOTSTRAP_SECRET is configured on the server.'
      );
    }

    const bodyRes = await parseJsonBody(req);
    if (!bodyRes.ok) {
      return bodyRes.response;
    }

    const parsed = bootstrapOwnerSchema.safeParse(bodyRes.data);
    if (!parsed.success) {
      return safeJsonError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid input'
      );
    }

    await ensureRuntimeSchemaReady();
    const result = await bootstrapOwner(parsed.data, {
      userAgent: getUserAgent(req),
      ipAddress: getClientIp(req),
    });

    if (!result.ok) {
      return safeJsonError(result.status, result.code, result.error);
    }

    const res = safeJsonOk(
      {
        success: true,
        data: {
          user: result.user,
          expiresAt: result.expiresAt.toISOString(),
        },
        user: result.user,
        expiresAt: result.expiresAt.toISOString(),
        message: 'Owner account initialized successfully',
      },
      201
    );
    setSessionCookie(req, res, result.rawToken, result.expiresAt);
    return res;
  } catch (error) {
    return handleNextAuthRouteError(
      'Next.js bootstrap owner error:',
      error,
      'INTERNAL_ERROR',
      'Failed to configure owner account'
    );
  }
}
