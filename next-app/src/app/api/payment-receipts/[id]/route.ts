import type { NextRequest } from 'next/server';
import { getPaymentReceiptDetail } from '@velacore/server/services/invoice.service.ts';
import {
  apiError,
  authenticateRequest,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
} from '../../../../lib/api/index.ts';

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
    const receiptId = parsePositiveIntId(rawId);
    if (!receiptId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid payment receipt ID', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const detail = await getPaymentReceiptDetail(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      receiptId
    );
    if (!detail.ok) {
      return apiError(detail.status, 'NOT_FOUND', detail.error, 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    return jsonOk(detail as unknown as Record<string, unknown>);
  } catch (error) {
    return handleApiError('Next.js GET /api/payment-receipts/[id] error:', error, {
      fallbackMessage: 'Failed to load payment receipt',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
