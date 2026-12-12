import type { NextRequest } from 'next/server';
import { cancelOrderSchema } from '@velacore/server/lib/validations/sales.ts';
import { cancelOrder } from '@velacore/server/services/sales.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parsePositiveIntId,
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

    const parsed = await parseJsonWithSchema(req, cancelOrderSchema, {
      style: 'orders',
      fallbackMessage: 'Cancellation reason required',
    });
    if (!parsed.ok) return parsed.response;

    const result = await cancelOrder(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      orderId,
      parsed.data.reason,
      getClientIp(req)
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
