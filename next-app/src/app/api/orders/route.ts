import type { NextRequest } from 'next/server';
import { listOrdersQuerySchema } from '@velacore/server/lib/validations/sales.ts';
import { listOrders } from '@velacore/server/services/sales.service.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
  parseQueryWithSchema,
  resolveRouteShopScope,
  toShopScopedActor,
} from '../../../lib/api/index.ts';
import { handleCheckoutPost } from '../../../lib/api/handlers/checkout.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, { checkCsrf: false });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = parseQueryWithSchema(req, listOrdersQuerySchema, {
      style: 'orders',
      fallbackMessage: 'Invalid order filters',
    });
    if (!parsed.ok) return parsed.response;

    const actor = toShopScopedActor(auth.auth);
    const result = await listOrders(
      {
        id: actor.id,
        role: actor.role,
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
      orders: result.orders,
      summary: result.summary,
      pagination: result.pagination,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/orders error:', error, {
      style: 'orders',
      fallbackMessage: 'Failed to load orders',
    });
  }
}

export async function POST(req: NextRequest) {
  return handleCheckoutPost(req);
}
