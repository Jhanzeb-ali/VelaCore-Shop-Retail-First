import type { NextRequest } from 'next/server';
import { getInvoiceDetail } from '@velacore/server/services/invoice.service.ts';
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
  { params }: { params: Promise<{ orderId: string }> }
) {
  try {
    const auth = await authenticateRequest(req, { checkCsrf: false });
    if (!auth.ok) return auth.response;

    const { orderId: rawId } = await params;
    const orderId = parsePositiveIntId(rawId);
    if (!orderId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid order ID', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const shopId = scope.mode === 'single' ? scope.shopId : null;

    const detail = await getInvoiceDetail(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId },
      { orderId },
      shopId
    );
    if (!detail.ok) {
      return apiError(detail.status, detail.code ?? 'NOT_FOUND', detail.error, 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    return jsonOk(detail as unknown as Record<string, unknown>);
  } catch (error) {
    return handleApiError('Next.js GET /api/invoices/by-order/[orderId] error:', error, {
      fallbackMessage: 'Failed to load invoice',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
