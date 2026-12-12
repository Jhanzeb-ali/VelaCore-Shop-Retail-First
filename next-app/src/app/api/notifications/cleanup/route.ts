import type { NextRequest } from 'next/server';
import { cleanupNotificationsSchema } from '@velacore/server/lib/validations/notifications.ts';
import { cleanupNotifications } from '@velacore/server/services/notification.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'notifications:read',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, cleanupNotificationsSchema, {
      allowEmpty: true,
      fallbackMessage: 'Invalid cleanup payload',
    });
    if (!parsed.ok) return parsed.response;

    if (auth.auth.user.role !== 'owner' && parsed.data.scope === 'global') {
      return apiError(
        403,
        'FORBIDDEN',
        'Forbidden: Only the Shop Owner can clean up shop-wide notifications'
      );
    }

    const result = await cleanupNotifications({
      actor: { id: auth.auth.user.id, role: auth.auth.user.role },
      mode: parsed.data.mode,
      scope: auth.auth.user.role === 'owner' ? parsed.data.scope : 'mine',
      olderThanDays: parsed.data.olderThanDays,
      ipAddress: getClientIp(req),
      triggeredBy: 'manual',
    });

    return jsonOk({
      success: true,
      ...result,
    });
  } catch (error) {
    return handleApiError('Next.js POST /api/notifications/cleanup error:', error, {
      fallbackMessage: 'Failed to clean up notifications',
    });
  }
}
