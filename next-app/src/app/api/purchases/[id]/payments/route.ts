import type { NextRequest } from 'next/server';
import { recordPurchasePaymentSchema } from '@velacore/server/lib/validations/inventory.ts';
import {
  listPurchasePayments,
  recordPurchasePayment,
} from '@velacore/server/services/purchase.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parsePositiveIntId,
  resolveRouteShopScope,
  toShopScopedActor,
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
      permission: 'purchases:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid purchase ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const paymentList = await listPurchasePayments(
      id,
      scope.mode === 'single' ? scope.shopId : null,
      toShopScopedActor(auth.auth)
    );
    if (!paymentList) {
      return apiError(404, 'NOT_FOUND', 'Purchase not found');
    }

    return jsonOk({ success: true, payments: paymentList });
  } catch (error) {
    return handleApiError('Next.js GET /api/purchases/[id]/payments error:', error, {
      fallbackMessage: 'Failed to load purchase payments',
    });
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'purchases:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid purchase ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = await parseJsonWithSchema(req, recordPurchasePaymentSchema, {
      fallbackMessage: 'Invalid payment payload',
    });
    if (!parsed.ok) return parsed.response;

    const result = await recordPurchasePayment(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
      id,
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk(
      {
        success: true,
        payment: result.payment,
        purchase: result.purchase,
        deduplicated: result.deduplicated,
      },
      result.status
    );
  } catch (error) {
    return handleApiError('Next.js POST /api/purchases/[id]/payments error:', error, {
      fallbackMessage: 'Failed to record purchase payment',
    });
  }
}
