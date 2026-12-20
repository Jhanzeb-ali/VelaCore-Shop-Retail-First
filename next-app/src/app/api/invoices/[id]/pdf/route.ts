import type { NextRequest } from 'next/server';
import { PAPER_SIZES } from '@velacore/server/lib/validations/invoices.ts';
import { getInvoiceDetail } from '@velacore/server/services/invoice.service.ts';
import {
  generateInvoicePdfBuffer,
  type PdfPaperSize,
} from '@velacore/server/services/pdf.service.ts';
import {
  apiError,
  authenticateRequest,
  binaryResponse,
  handleApiError,
  parsePositiveIntId,
  resolveRouteShopScope,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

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

    const rawSize = req.nextUrl.searchParams.get('paperSize') ?? undefined;
    const requestedSize = PAPER_SIZES.includes(rawSize as PdfPaperSize)
      ? (rawSize as PdfPaperSize)
      : undefined;
    const defaultSize = PAPER_SIZES.includes(detail.invoice.paperSizeSnapshot as PdfPaperSize)
      ? (detail.invoice.paperSizeSnapshot as PdfPaperSize)
      : 'A4';
    const paperSize: PdfPaperSize = requestedSize ?? defaultSize;

    const pdfBuffer = await generateInvoicePdfBuffer(detail, paperSize);
    return binaryResponse(pdfBuffer, 'application/pdf', {
      disposition: 'attachment',
      filename: `VelaCore-Invoice-${detail.invoice.invoiceNumber}-${paperSize}.pdf`,
      cacheControl: 'no-store',
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/invoices/[id]/pdf error:', error, {
      fallbackMessage: 'Failed to generate invoice PDF',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
