import type { NextRequest } from 'next/server';
import { markAllNotificationsAsRead } from '@velacore/server/services/notification.service.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'notifications:read',
    });
    if (!auth.ok) return auth.response;

    const result = await markAllNotificationsAsRead({
      id: auth.auth.user.id,
      role: auth.auth.user.role,
    });
    return jsonOk({
      success: true,
      ...result,
    });
  } catch (error) {
    return handleApiError('Next.js POST /api/notifications/mark-all-read error:', error, {
      fallbackMessage: 'Failed to mark notifications as read',
    });
  }
}
