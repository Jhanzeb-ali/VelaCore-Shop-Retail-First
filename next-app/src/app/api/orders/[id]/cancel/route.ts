import type { NextRequest } from 'next/server';
import { cancelOrderSchema } from '@velacore/server/lib/validations/sales.ts';
import { cancelOrder } from '@velacore/server/services/sales.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
  parseRawJson,
  requireOwnerActionReauth,
  resolveRouteShopScope,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'orders:cancel',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const orderId = parsePositiveIntId(rawId);
    if (!orderId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid order ID', 'orders');
    }

    const rawRes = await parseRawJson(req);
    if (!rawRes.ok) return rawRes.response;

    const parsed = cancelOrderSchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Cancellation reason required',
        'orders'
      );
    }

    const reauth = await requireOwnerActionReauth(req, auth.auth, {
      actionType: 'void',
      entityType: 'order',
      entityId: orderId,
      body: (rawRes.data && typeof rawRes.data === 'object' ? rawRes.data : null) as Record<
        string,
        unknown
      > | null,
    });
    if (!reauth.ok) return reauth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);
    const shopId = scope.mode === 'single' ? scope.shopId : null;

    const result = await cancelOrder(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId },
      orderId,
      parsed.data.reason,
      getClientIp(req),
      shopId
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'orders');
    }

    return jsonOk({
      success: true,
      order: result.order,
      message: 'Order cancelled and sold stock restored to inventory',
    });
  } catch (error) {
    return handleApiError('Next.js POST /api/orders/[id]/cancel error:', error, {
      style: 'orders',
      fallbackMessage: 'Failed to cancel order',
    });
  }
}
