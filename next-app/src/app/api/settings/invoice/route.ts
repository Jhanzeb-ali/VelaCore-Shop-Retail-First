import type { NextRequest } from 'next/server';
import { updateInvoiceSettingsSchema } from '@velacore/server/lib/validations/invoices.ts';
import {
  getInvoiceSettings,
  updateInvoiceSettings,
} from '@velacore/server/services/invoice.service.ts';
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
      permission: 'settings:shop_receipt',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);
    if (scope.mode !== 'single') {
      return jsonOk({ shopId: null, scopeMode: 'all', settings: null });
    }

    const settings = await getInvoiceSettings(scope.shopId);
    return jsonOk({ shopId: scope.shopId, scopeMode: 'single', settings });
  } catch (error) {
    return handleApiError('Next.js GET /api/settings/invoice error:', error, {
      fallbackMessage: 'Failed to load invoice settings',
      style: 'legacy',
      omitCodeInLegacy: true,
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

    const rawRes = await parseRawJson(req, { style: 'legacy', omitCodeInLegacy: true });
    if (!rawRes.ok) return rawRes.response;

    const parsed = updateInvoiceSettingsSchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid invoice settings',
        'legacy',
        { omitCodeInLegacy: true }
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
        'Please select a specific shop to update invoice settings.',
        'legacy',
        { omitCodeInLegacy: true }
      );
    }

    const result = await updateInvoiceSettings(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId: scope.shopId },
      parsed.data,
      getClientIp(req),
      scope.shopId
    );
    if (!result.ok) {
      return apiError(result.status, 'code' in result && result.code ? result.code : 'BAD_REQUEST', result.error, 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    return jsonOk({ settings: result.settings });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/settings/invoice error:', error, {
      fallbackMessage: 'Failed to update invoice settings',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
