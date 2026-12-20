import type { NextRequest } from 'next/server';
import { updateStockCountItemsSchema } from '@velacore/server/lib/validations/inventory.ts';
import {
  getStockCountDetail,
  updateStockCountItems,
} from '@velacore/server/services/stock-count.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parsePositiveIntId,
  resolveRouteShopScope,
  toShopScopedActor,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'inventory:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const countId = parsePositiveIntId(rawId);
    if (!countId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid stock count ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const detail = await getStockCountDetail(
      countId,
      scope.mode === 'single' ? scope.shopId : null,
      toShopScopedActor(auth.auth)
    );
    if (!detail) {
      return apiError(404, 'NOT_FOUND', 'Stock count session not found');
    }

    return jsonOk({ success: true, ...detail });
  } catch (error) {
    return handleApiError('Next.js GET /api/inventory/stock-counts/[id] error:', error, {
      fallbackMessage: 'Failed to load stock count detail',
    });
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'inventory:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const countId = parsePositiveIntId(rawId);
    if (!countId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid stock count ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = await parseJsonWithSchema(req, updateStockCountItemsSchema, {
      allowEmpty: true,
      fallbackMessage: 'Invalid stock count items',
    });
    if (!parsed.ok) return parsed.response;

    const result = await updateStockCountItems(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
      countId,
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({ success: true, ...(result.detail || {}) });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/inventory/stock-counts/[id] error:', error, {
      fallbackMessage: 'Failed to save stock count entries',
    });
  }
}
