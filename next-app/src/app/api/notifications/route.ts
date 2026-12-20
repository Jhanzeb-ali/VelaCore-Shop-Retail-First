import type { NextRequest } from 'next/server';
import { listNotificationsQuerySchema } from '@velacore/server/lib/validations/notifications.ts';
import { listUserNotifications } from '@velacore/server/services/notification.service.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
  parseQueryWithSchema,
  resolveRouteShopScope,
} from '../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'notifications:read',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = parseQueryWithSchema(req, listNotificationsQuerySchema, {
      fallbackMessage: 'Invalid notification query',
    });
    if (!parsed.ok) return parsed.response;

    const result = await listUserNotifications(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        assignedShopId: auth.auth.user.assignedShopId ?? null,
      },
      {
        ...parsed.data,
        shopId: scope.mode === 'single' ? scope.shopId : null,
        shopIds: scope.mode === 'all' ? scope.shopIds : null,
      }
    );
    return jsonOk({
      success: true,
      ...result,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/notifications error:', error, {
      fallbackMessage: 'Failed to load notifications',
    });
  }
}
