import type { NextRequest } from 'next/server';
import { updateShopNotificationSettingsSchema } from '@velacore/server/lib/validations/notifications.ts';
import {
  getShopNotificationSettings,
  updateShopNotificationSettings,
} from '@velacore/server/services/notification.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseRawJson,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'notifications:manage_business',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);
    const primaryShop =
      scope.mode === 'single'
        ? scope.shop
        : (scope.shops.find((s) => s.isPrimary) ?? scope.shops[0] ?? null);

    if (!primaryShop) {
      return apiError(
        404,
        'SHOP_NOT_FOUND',
        'No active or non-archived shop found to load notification settings.'
      );
    }

    const result = await getShopNotificationSettings(primaryShop.id);
    return jsonOk({
      success: true,
      ...result,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/owner/notification-settings error:', error, {
      fallbackMessage: 'Failed to load shop notification settings',
    });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'notifications:manage_business',
    });
    if (!auth.ok) return auth.response;

    const rawRes = await parseRawJson(req, { allowEmpty: true });
    if (!rawRes.ok) return rawRes.response;

    const parsed = updateShopNotificationSettingsSchema.safeParse(rawRes.data ?? {});
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid notification settings payload'
      );
    }

    const scope = await resolveRouteShopScope(req, auth.auth, {
      body: (rawRes.data && typeof rawRes.data === 'object' ? rawRes.data : null) as Record<
        string,
        unknown
      > | null,
      requireSingleShopForWrite: true,
    });
    if (scope.mode !== 'single') {
      return apiError(
        400,
        'SHOP_REQUIRED_FOR_WRITE',
        'Please select a specific active shop before updating notification settings.'
      );
    }

    const result = await updateShopNotificationSettings(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data,
      getClientIp(req),
      scope.shopId
    );
    return jsonOk({
      success: true,
      ...result,
    });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/owner/notification-settings error:', error, {
      fallbackMessage: 'Failed to update shop notification settings',
    });
  }
}
