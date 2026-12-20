import type { NextRequest } from 'next/server';
import {
  createPurchaseSchema,
  listPurchasesQuerySchema,
} from '@velacore/server/lib/validations/inventory.ts';
import {
  createPurchase,
  listPurchases,
} from '@velacore/server/services/purchase.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseQueryWithSchema,
  parseRawJson,
  resolveRouteShopScope,
} from '../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'purchases:manage',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = parseQueryWithSchema(req, listPurchasesQuerySchema, {
      fallbackMessage: 'Invalid query',
    });
    if (!parsed.ok) return parsed.response;

    const result = await listPurchases({
      ...parsed.data,
      shopId: scope.mode === 'single' ? scope.shopId : null,
      shopIds: scope.mode === 'all' ? scope.shopIds : null,
    });
    return jsonOk({
      success: true,
      purchases: result.purchases,
      pagination: result.pagination,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/purchases error:', error, {
      fallbackMessage: 'Failed to load stock purchases',
    });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'purchases:manage',
    });
    if (!auth.ok) return auth.response;

    const rawRes = await parseRawJson(req);
    if (!rawRes.ok) return rawRes.response;

    const parsed = createPurchaseSchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid stock purchase'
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
      return apiError(400, 'SHOP_REQUIRED_FOR_WRITE', 'Please select an active shop first.');
    }

    const result = await createPurchase(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId: scope.shopId },
      { ...parsed.data, shopId: scope.shopId },
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk(
      {
        success: true,
        purchase: result.purchase,
        deduplicated: result.deduplicated,
      },
      result.status
    );
  } catch (error) {
    return handleApiError('Next.js POST /api/purchases error:', error, {
      fallbackMessage: 'Failed to create stock purchase',
    });
  }
}
