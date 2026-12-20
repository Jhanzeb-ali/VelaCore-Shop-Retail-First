import type { NextRequest } from 'next/server';
import { getSupplierById } from '@velacore/server/services/supplier.service.ts';
import {
  apiError,
  authenticateRequest,
  handleApiError,
  jsonOk,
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
      return apiError(400, 'VALIDATION_ERROR', 'Invalid supplier ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const detail = await getSupplierById(
      id,
      scope.mode === 'single' ? scope.shopId : null,
      toShopScopedActor(auth.auth)
    );
    if (!detail) {
      return apiError(404, 'NOT_FOUND', 'Supplier not found');
    }

    const activity = [
      ...detail.purchases.map((p) => ({
        type: 'purchase' as const,
        id: `purchase-${p.id}`,
        timestamp: p.purchaseDate,
        title: `Purchase ${p.purchaseNumber}`,
        amountPaisa: p.totalAmountPaisa,
        status: p.purchaseStatus,
        detail: `${p.items.length} item(s) · ${p.paymentStatus}`,
      })),
      ...detail.payments.map((pay) => ({
        type: 'payment' as const,
        id: `payment-${pay.id}`,
        timestamp: pay.paidAt,
        title: `Payment ${pay.paymentNumber}`,
        amountPaisa: pay.amountPaisa,
        status: pay.entryType,
        detail: `${pay.paymentMethod} · ${pay.purchaseNumber}`,
      })),
      ...detail.notes.map((n) => ({
        type: 'note' as const,
        id: `note-${n.id}`,
        timestamp: n.createdAt,
        title: `Supplier Note (${n.noteType})`,
        amountPaisa: null,
        status: 'note',
        detail: n.note,
      })),
    ].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    return jsonOk({ success: true, activity, notes: detail.notes });
  } catch (error) {
    return handleApiError('Next.js GET /api/suppliers/[id]/activity error:', error, {
      fallbackMessage: 'Failed to load supplier activity',
    });
  }
}
