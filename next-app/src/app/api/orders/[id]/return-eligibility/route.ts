import type { NextRequest } from 'next/server';
import { getOrderReturnEligibility } from '@velacore/server/services/return.service.ts';
import {
  apiError,
  authenticateRequest,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
  resolveRouteShopScope,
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
      permission: 'returns:process',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const orderId = parsePositiveIntId(rawId);
    if (!orderId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid order ID', 'orders');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const shopId = scope.mode === 'single' ? scope.shopId : null;

    const result = await getOrderReturnEligibility(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId },
      orderId,
      shopId
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'orders');
    }

    return jsonOk({
      success: true,
      eligible: result.eligible,
      ineligibleReason: result.ineligibleReason,
      order: result.order,
      items: result.items,
      returns: result.returns,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/orders/[id]/return-eligibility error:', error, {
      style: 'orders',
      fallbackMessage: 'Failed to load order return eligibility',
    });
  }
}
