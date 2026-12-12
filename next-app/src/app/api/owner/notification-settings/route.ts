import type { NextRequest } from 'next/server';
import { updateShopNotificationSettingsSchema } from '@velacore/server/lib/validations/notifications.ts';
import {
  getShopNotificationSettings,
  updateShopNotificationSettings,
} from '@velacore/server/services/notification.service.ts';
import {
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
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

    const result = await getShopNotificationSettings();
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

    const parsed = await parseJsonWithSchema(req, updateShopNotificationSettingsSchema, {
      allowEmpty: true,
      fallbackMessage: 'Invalid notification settings payload',
    });
    if (!parsed.ok) return parsed.response;

    const result = await updateShopNotificationSettings(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data,
      getClientIp(req)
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
