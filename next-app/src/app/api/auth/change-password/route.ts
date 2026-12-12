import type { NextRequest } from 'next/server';
import { changePasswordSchema } from '@velacore/server/lib/validations/auth.ts';
import { changeUserPassword } from '@velacore/server/services/auth.service.ts';
import { requireAuth } from '../../../../lib/auth/guards.ts';
import {
  handleNextAuthRouteError,
  parseJsonBody,
  safeJsonError,
  safeJsonOk,
} from '../../../../lib/auth/request-meta.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const authRes = await requireAuth(req, { checkCsrf: true });
    if (!authRes.ok) {
      return authRes.response;
    }

    const bodyRes = await parseJsonBody(req);
    if (!bodyRes.ok) {
      return bodyRes.response;
    }

    const parsed = changePasswordSchema.safeParse(bodyRes.data);
    if (!parsed.success) {
      return safeJsonError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid password payload'
      );
    }

    const result = await changeUserPassword({
      userId: authRes.auth.user.id,
      userRole: authRes.auth.user.role,
      username: authRes.auth.user.username,
      currentPassword: parsed.data.currentPassword,
      newPassword: parsed.data.newPassword,
      currentTokenHash: authRes.auth.sessionTokenHash,
      ipAddress: authRes.auth.ipAddress,
    });

    if (!result.ok) {
      return safeJsonError(result.status, result.code, result.error);
    }

    return safeJsonOk({
      success: true,
      data: { passwordChanged: true, otherSessionsRevoked: true },
      message: 'Password updated and other active sessions revoked',
    });
  } catch (error) {
    return handleNextAuthRouteError(
      'Next.js change password error:',
      error,
      'INTERNAL_ERROR',
      'Failed to update password'
    );
  }
}
