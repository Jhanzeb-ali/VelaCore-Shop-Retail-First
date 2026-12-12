import type { NextRequest } from 'next/server';
import { getUnreadNotificationCount } from '@velacore/server/services/notification.service.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'notifications:read',
    });
    if (!auth.ok) return auth.response;

    const unreadCount = await getUnreadNotificationCount({
      id: auth.auth.user.id,
      role: auth.auth.user.role,
    });
    return jsonOk({
      success: true,
      unreadCount,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/notifications/unread-count error:', error, {
      fallbackMessage: 'Failed to load unread notification count',
    });
  }
}
