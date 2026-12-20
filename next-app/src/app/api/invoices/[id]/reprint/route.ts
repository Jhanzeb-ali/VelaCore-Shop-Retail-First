import type { NextRequest } from 'next/server';
import { reprintInvoiceSchema } from '@velacore/server/lib/validations/invoices.ts';
import { recordInvoiceReprint } from '@velacore/server/services/invoice.service.ts';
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
    const invoiceId = parsePositiveIntId(rawId);
    if (!invoiceId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid invoice ID', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const shopId = scope.mode === 'single' ? scope.shopId : null;

    const parsed = await parseJsonWithSchema(req, reprintInvoiceSchema, {
      allowEmpty: true,
      fallbackMessage: 'Invalid reprint options',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
    if (!parsed.ok) return parsed.response;

    const result = await recordInvoiceReprint(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId },
      invoiceId,
      parsed.data,
      getClientIp(req) ?? undefined,
      shopId
    );
    if (!result.ok) {
      return apiError(result.status, result.code ?? 'REPRINT_ERROR', result.error, 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    return jsonOk({ success: true, invoice: result.invoice });
  } catch (error) {
    return handleApiError('Next.js POST /api/invoices/[id]/reprint error:', error, {
      fallbackMessage: 'Failed to record invoice reprint',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
