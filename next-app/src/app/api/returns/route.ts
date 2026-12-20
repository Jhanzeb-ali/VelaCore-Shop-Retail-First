import type { NextRequest } from 'next/server';
import {
  createReturnSchema,
  listReturnsQuerySchema,
} from '@velacore/server/lib/validations/returns.ts';
import {
  createReturn,
  listReturns,
} from '@velacore/server/services/return.service.ts';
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
      permission: 'returns:process',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = parseQueryWithSchema(req, listReturnsQuerySchema, {
      style: 'orders',
      fallbackMessage: 'Invalid return filter query',
    });
    if (!parsed.ok) return parsed.response;

    const result = await listReturns(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
      {
        ...parsed.data,
        shopId: scope.mode === 'single' ? scope.shopId : null,
        shopIds: scope.mode === 'all' ? scope.shopIds : null,
      }
    );

    return jsonOk({
      success: true,
      returns: result.returns,
      summary: result.summary,
      pagination: result.pagination,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/returns error:', error, {
      style: 'orders',
      fallbackMessage: 'Failed to load returns',
    });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'returns:process',
    });
    if (!auth.ok) return auth.response;

    const rawRes = await parseRawJson(req);
    if (!rawRes.ok) return rawRes.response;

    const parsed = createReturnSchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid return payload',
        'orders'
      );
    }

    const scope = await resolveRouteShopScope(req, auth.auth, {
      body: (rawRes.data && typeof rawRes.data === 'object' ? rawRes.data : null) as Record<
        string,
        unknown
      > | null,
    });

    const result = await createReturn(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
      {
        ...parsed.data,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'orders');
    }

    return jsonOk(
      {
        success: true,
        returnRecord: result.returnRecord,
        items: result.items,
        refunds: result.refunds,
        deduplicated: result.deduplicated,
      },
      result.status
    );
  } catch (error) {
    return handleApiError('Next.js POST /api/returns error:', error, {
      style: 'orders',
      fallbackMessage: 'Failed to process customer return',
    });
  }
}
