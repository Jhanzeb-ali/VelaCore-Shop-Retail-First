import type { NextRequest } from 'next/server';
import { addOrderPaymentSchema } from '@velacore/server/lib/validations/sales.ts';
import { recordOrderPayment } from '@velacore/server/services/sales.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parsePositiveIntId,
  resolveRouteShopScope,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req);
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const orderId = parsePositiveIntId(rawId);
    if (!orderId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid order ID', 'orders');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = await parseJsonWithSchema(req, addOrderPaymentSchema, {
      style: 'orders',
      fallbackMessage: 'Invalid payment input',
    });
    if (!parsed.ok) return parsed.response;

    const result = await recordOrderPayment(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
      orderId,
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'orders');
    }

    return jsonOk(
      {
        success: true,
        payment: result.payment,
        receipt: result.receipt,
        paidAmountPaisa: result.paidAmountPaisa,
        paymentStatus: result.paymentStatus,
        udharFeePaidPaisa: result.udharFeePaidPaisa ?? 0,
        udharFeeWaivedPaisa: result.udharFeeWaivedPaisa ?? 0,
        outstandingLateFeePaisa: result.outstandingLateFeePaisa ?? 0,
        lateFeePaidNowPaisa: result.lateFeePaidNowPaisa ?? 0,
        deduplicated: result.deduplicated,
      },
      result.status
    );
  } catch (error) {
    return handleApiError('Next.js POST /api/orders/[id]/payments error:', error, {
      style: 'orders',
      fallbackMessage: 'Failed to record payment',
    });
  }
}
