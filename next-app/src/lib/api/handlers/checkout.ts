import type { NextRequest } from 'next/server';
import { checkoutSchema } from '@velacore/server/lib/validations/sales.ts';
import { processCheckout } from '@velacore/server/services/sales.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseRawJson,
  resolveRouteShopScope,
} from '../index.ts';

export async function handleCheckoutPost(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, { permission: 'pos:sell' });
    if (!auth.ok) return auth.response;

    const rawRes = await parseRawJson(req, { style: 'orders' });
    if (!rawRes.ok) return rawRes.response;

    const parsed = checkoutSchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid sale request',
        'orders'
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
        'Please select a specific active shop before completing a sale.',
        'orders'
      );
    }

    const result = await processCheckout(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId: scope.shopId },
      { ...parsed.data, shopId: scope.shopId },
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'orders');
    }

    return jsonOk(
      {
        success: true,
        order: result.order,
        invoice: result.invoice,
        items: result.items,
        payments: result.payments,
        deduplicated: result.deduplicated,
      },
      result.status
    );
  } catch (error) {
    return handleApiError('Next.js POS checkout error:', error, {
      style: 'orders',
      fallbackMessage: 'Failed to complete sale',
    });
  }
}
