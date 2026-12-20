import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { NOTIFICATION_TYPES, type NotificationType } from '@velacore/shared/catalog.ts';
import { markAllNotificationsAsRead } from '@velacore/server/services/notification.service.ts';
import {
  apiError,
  authenticateRequest,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const markAllBodySchema = z
  .object({
    category: z.union([z.literal('all'), z.enum(NOTIFICATION_TYPES)]).optional(),
    shopId: z.coerce.number().int().positive().optional().nullable(),
  })
  .optional();

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'notifications:read',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, markAllBodySchema, {
      allowEmpty: true,
      fallbackMessage: 'Invalid mark-all-read payload',
    });
    if (!parsed.ok) return parsed.response;

    const bodyData = parsed.data ?? {};
    const scope = await resolveRouteShopScope(req, auth.auth, {
      body: bodyData as Record<string, unknown>,
    });

    const queryCat = req.nextUrl.searchParams.get('category');
    const rawCat = bodyData.category ?? queryCat ?? undefined;
    let category: NotificationType | 'all' | undefined;
    if (rawCat !== undefined) {
      if (
        rawCat !== 'all' &&
        !(NOTIFICATION_TYPES as readonly string[]).includes(rawCat)
      ) {
        return apiError(400, 'VALIDATION_ERROR', 'Invalid notification category');
      }
      category = rawCat as NotificationType | 'all';
    }

    const result = await markAllNotificationsAsRead(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        assignedShopId: auth.auth.user.assignedShopId ?? null,
      },
      {
        category,
        shopId: scope.mode === 'single' ? scope.shopId : null,
        shopIds: scope.mode === 'all' ? scope.shopIds : null,
      }
    );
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
