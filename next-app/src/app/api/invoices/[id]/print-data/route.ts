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
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, { checkCsrf: false });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const invoiceId = parsePositiveIntId(rawId);
    if (!invoiceId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid invoice ID', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const shopId = scope.mode === 'single' ? scope.shopId : null;

    const detail = await getInvoiceDetail(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId },
      { invoiceId },
      shopId
    );
    if (!detail.ok) {
      return apiError(detail.status, detail.code ?? 'NOT_FOUND', detail.error, 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    return jsonOk({
      invoice: detail.invoice,
      items: detail.items,
      currentPaymentStatement: detail.currentPaymentStatement,
      receipts: detail.receipts,
      supportedPaperSizes: ['58mm', '80mm', 'A4'],
      supportedLayouts: ['classic', 'compact', 'modern'],
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/invoices/[id]/print-data error:', error, {
      fallbackMessage: 'Failed to load invoice print data',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
