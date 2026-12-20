import type { NextRequest } from 'next/server';
import { issuePaymentReceiptSchema } from '@velacore/server/lib/validations/invoices.ts';
import { issuePaymentReceiptForPayment } from '@velacore/server/services/invoice.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req);
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = await parseJsonWithSchema(req, issuePaymentReceiptSchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Valid payment ID required',
    });
    if (!parsed.ok) return parsed.response;

    const result = await issuePaymentReceiptForPayment(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
      parsed.data.paymentId,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk(
      {
        success: true,
        receipt: result.receipt,
        deduplicated: result.deduplicated,
      },
      result.status
    );
  } catch (error) {
    return handleApiError('Next.js POST /api/payment-receipts/issue error:', error, {
      fallbackMessage: 'Failed to issue payment receipt',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
