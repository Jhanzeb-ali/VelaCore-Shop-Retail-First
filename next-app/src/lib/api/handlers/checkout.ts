import type { NextRequest } from 'next/server';
import { checkoutSchema } from '@velacore/server/lib/validations/sales.ts';
import { processCheckout } from '@velacore/server/services/sales.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
} from '../index.ts';

export async function handleCheckoutPost(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, { permission: 'pos:sell' });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, checkoutSchema, {
      style: 'orders',
      fallbackMessage: 'Invalid sale request',
    });
    if (!parsed.ok) return parsed.response;

    const result = await processCheckout(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data,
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
