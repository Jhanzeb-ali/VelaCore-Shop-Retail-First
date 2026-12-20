import type { NextRequest } from 'next/server';
import { markNotificationReadSchema } from '@velacore/server/lib/validations/notifications.ts';
import { markNotificationAsRead } from '@velacore/server/services/notification.service.ts';
import {
  apiError,
  authenticateRequest,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parsePositiveIntId,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'notifications:read',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid notification ID');
    }

    const parsed = await parseJsonWithSchema(req, markNotificationReadSchema, {
      allowEmpty: true,
      fallbackMessage: 'Invalid payload',
    });
    if (!parsed.ok) return parsed.response;

    const result = await markNotificationAsRead(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        assignedShopId: auth.auth.user.assignedShopId ?? null,
      },
      id,
      parsed.data.isRead
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({
      success: true,
      notification: result.notification,
      unreadCount: result.unreadCount,
    });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/notifications/[id]/read error:', error, {
      fallbackMessage: 'Failed to update notification read status',
    });
  }
}
