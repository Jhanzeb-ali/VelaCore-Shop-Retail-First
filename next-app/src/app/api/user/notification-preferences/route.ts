import type { NextRequest } from 'next/server';
import { updateUserNotificationPreferencesSchema } from '@velacore/server/lib/validations/notifications.ts';
import {
  getUserNotificationPreferences,
  updateUserNotificationPreferences,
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
      permission: 'notifications:preferences',
    });
    if (!auth.ok) return auth.response;

    const preferences = await getUserNotificationPreferences(
      auth.auth.user.id,
      auth.auth.user.role
    );
    return jsonOk({
      success: true,
      preferences,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/user/notification-preferences error:', error, {
      fallbackMessage: 'Failed to load notification preferences',
    });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'notifications:preferences',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, updateUserNotificationPreferencesSchema, {
      allowEmpty: true,
      fallbackMessage: 'Invalid preferences update',
    });
    if (!parsed.ok) return parsed.response;

    const preferences = await updateUserNotificationPreferences(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data,
      getClientIp(req)
    );
    return jsonOk({
      success: true,
      preferences,
    });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/user/notification-preferences error:', error, {
      fallbackMessage: 'Failed to update notification preferences',
    });
  }
}
