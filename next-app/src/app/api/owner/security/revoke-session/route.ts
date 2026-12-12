import type { NextRequest } from 'next/server';
import { revokeSessionById } from '@velacore/server/lib/auth/session.ts';
import { revokeSessionSchema } from '@velacore/server/lib/validations/settings.ts';
import { writeAuditLog } from '@velacore/server/security.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'security:manage',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, revokeSessionSchema, {
      allowEmpty: true,
      fallbackMessage: 'Valid sessionId required',
    });
    if (!parsed.ok) return parsed.response;

    const revoked = await revokeSessionById(parsed.data.sessionId);
    if (!revoked) {
      return apiError(404, 'SESSION_NOT_FOUND', 'Active session not found or already revoked');
    }

    await writeAuditLog({
      userId: auth.auth.user.id,
      userRole: auth.auth.user.role,
      action: 'SESSION_REVOKED',
      entityType: 'session',
      entityId: revoked.id,
      newValues: { targetUserId: revoked.userId },
      ipAddress: getClientIp(req),
    });

    return jsonOk({
      success: true,
      revokedSessionId: revoked.id,
    });
  } catch (error) {
    return handleApiError('Next.js POST /api/owner/security/revoke-session error:', error, {
      fallbackMessage: 'Failed to revoke session',
    });
  }
}
