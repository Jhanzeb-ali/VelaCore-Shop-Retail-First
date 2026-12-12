import type { NextRequest } from 'next/server';
import { revokeAllOtherActiveSessionsShopWide } from '@velacore/server/lib/auth/session.ts';
import { writeAuditLog } from '@velacore/server/security.ts';
import {
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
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

    const revokedCount = await revokeAllOtherActiveSessionsShopWide(auth.auth.sessionTokenHash);

    await writeAuditLog({
      userId: auth.auth.user.id,
      userRole: auth.auth.user.role,
      action: 'LOGOUT_ALL',
      entityType: 'session',
      entityId: 'shop_wide_others',
      newValues: { revokedCount },
      ipAddress: getClientIp(req),
    });

    return jsonOk({
      success: true,
      revokedCount,
    });
  } catch (error) {
    return handleApiError('Next.js POST /api/owner/security/logout-all error:', error, {
      fallbackMessage: 'Failed to revoke active sessions',
    });
  }
}
