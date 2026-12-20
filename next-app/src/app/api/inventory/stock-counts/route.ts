import type { NextRequest } from 'next/server';
import { createStockCountSchema } from '@velacore/server/lib/validations/inventory.ts';
import {
  createStockCountSession,
  listStockCounts,
} from '@velacore/server/services/stock-count.service.ts';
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
      permission: 'inventory:manage',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const sp = req.nextUrl.searchParams;
    const status = sp.get('status') ?? 'all';
    const rawPage = sp.get('page');
    const rawPageSize = sp.get('pageSize');
    const page = rawPage ? Math.max(1, Number(rawPage) || 1) : 1;
    const pageSize = rawPageSize ? Math.min(100, Math.max(1, Number(rawPageSize) || 30)) : 30;

    const result = await listStockCounts({
      status,
      page,
      pageSize,
      shopId: scope.mode === 'single' ? scope.shopId : null,
      shopIds: scope.mode === 'all' ? scope.shopIds : null,
    });
    return jsonOk({ success: true, ...result });
  } catch (error) {
    return handleApiError('Next.js GET /api/inventory/stock-counts error:', error, {
      fallbackMessage: 'Failed to load stock counts',
    });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'inventory:manage',
    });
    if (!auth.ok) return auth.response;

    const rawRes = await parseRawJson(req, { allowEmpty: true });
    if (!rawRes.ok) return rawRes.response;

    const parsed = createStockCountSchema.safeParse(rawRes.data ?? {});
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid stock count payload'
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
        'Please select a specific active shop before starting a stock count.'
      );
    }

    const result = await createStockCountSession(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId: scope.shopId },
      {
        ...parsed.data,
        shopId: scope.shopId,
        idempotencyKey:
          parsed.data.idempotencyKey || req.headers.get('idempotency-key') || undefined,
      },
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({ success: true, ...result }, result.status);
  } catch (error) {
    return handleApiError('Next.js POST /api/inventory/stock-counts error:', error, {
      fallbackMessage: 'Failed to start stock count session',
    });
  }
}
