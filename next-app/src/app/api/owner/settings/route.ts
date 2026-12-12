import type { NextRequest } from 'next/server';
import { updateOwnerSettingsSchema } from '@velacore/server/lib/validations/settings.ts';
import {
  getOwnerSettingsHub,
  updateOwnerSettings,
} from '@velacore/server/services/settings.service.ts';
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

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'settings:manage',
    });
    if (!auth.ok) return auth.response;

    const hub = await getOwnerSettingsHub();
    return jsonOk({
      success: true,
      ...hub,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/owner/settings error:', error, {
      fallbackMessage: 'Failed to load system settings',
    });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'settings:manage',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, updateOwnerSettingsSchema, {
      allowEmpty: true,
      fallbackMessage: 'Invalid system settings update',
    });
    if (!parsed.ok) return parsed.response;

    const result = await updateOwnerSettings(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data,
      getClientIp(req)
    );

    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({
      success: true,
      settings: result.settings,
    });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/owner/settings error:', error, {
      fallbackMessage: 'Failed to update system settings',
    });
  }
}
