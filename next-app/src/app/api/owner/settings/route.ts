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
      permission: 'settings:manage',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);
    const targetShopId = scope.mode === 'single' ? scope.shopId : null;

    const hub = await getOwnerSettingsHub(targetShopId);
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

    const rawRes = await parseRawJson(req, { allowEmpty: true });
    if (!rawRes.ok) return rawRes.response;

    const parsed = updateOwnerSettingsSchema.safeParse(rawRes.data ?? {});
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid system settings update'
      );
    }

    const scope = await resolveRouteShopScope(req, auth.auth, {
      body: (rawRes.data && typeof rawRes.data === 'object' ? rawRes.data : null) as Record<
        string,
        unknown
      > | null,
    });
    const targetShopId = parsed.data.shopId ?? (scope.mode === 'single' ? scope.shopId : null);

    const result = await updateOwnerSettings(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data,
      getClientIp(req),
      targetShopId
    );

    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({
      success: true,
      shopId: result.shopId,
      settings: result.settings,
      platformSettings: result.platformSettings,
      shopSettings: result.shopSettings,
    });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/owner/settings error:', error, {
      fallbackMessage: 'Failed to update system settings',
    });
  }
}
