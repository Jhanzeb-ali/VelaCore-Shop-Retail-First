import type { NextRequest } from 'next/server';
import { lookupReturnOrdersQuerySchema } from '@velacore/server/lib/validations/returns.ts';
import { lookupEligibleOrders } from '@velacore/server/services/return.service.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
  parseQueryWithSchema,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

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

    const parsed = parseQueryWithSchema(req, lookupReturnOrdersQuerySchema, {
      style: 'orders',
      fallbackMessage: 'Enter an invoice number, order ID, customer name, or phone number',
    });
    if (!parsed.ok) return parsed.response;

    const matchedOrders = await lookupEligibleOrders(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
      parsed.data.q,
      {
        shopId: scope.mode === 'single' ? scope.shopId : null,
        shopIds: scope.mode === 'all' ? scope.shopIds : null,
      }
    );
    return jsonOk({ success: true, orders: matchedOrders });
  } catch (error) {
    return handleApiError('Next.js GET /api/returns/lookup error:', error, {
      style: 'orders',
      fallbackMessage: 'Failed to look up order for return',
    });
  }
}
