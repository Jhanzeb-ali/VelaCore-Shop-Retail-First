import type { NextRequest } from 'next/server';
import { getOrderDetail } from '@velacore/server/services/sales.service.ts';
import {
  apiError,
  authenticateRequest,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, { checkCsrf: false });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid order ID', 'orders');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const shopId = scope.mode === 'single' ? scope.shopId : null;

    const result = await getOrderDetail(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId },
      id,
      shopId
    );
    if (!result.ok) {
      return apiError(result.status, result.code ?? 'ORDER_ERROR', result.error, 'orders');
    }

    return jsonOk({
      success: true,
      order: result.order,
      invoice: result.invoice,
      receipts: result.receipts,
      items: result.items,
      returns: result.returns,
      payments: result.payments,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/orders/[id] error:', error, {
      style: 'orders',
      fallbackMessage: 'Failed to load order details',
    });
  }
}
