import type { NextRequest } from 'next/server';
import { getCustomerProfile } from '@velacore/server/services/customer.service.ts';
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
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'customers:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid customer ID', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const scope = await resolveRouteShopScope(req, auth.auth);

    const profile = await getCustomerProfile(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
        ipAddress: auth.auth.ipAddress ?? null,
      },
      id
    );
    if (!profile) {
      return apiError(404, 'NOT_FOUND', 'Customer not found', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const timeline = [
      ...profile.orders.map((o) => ({
        type: 'order' as const,
        id: `order-${o.id}`,
        timestamp: o.soldAt || o.createdAt,
        title: `${o.invoiceNumber} (${o.orderNumber})`,
        amountPaisa: o.grandTotalPaisa,
        status: o.orderStatus,
        detail: `${o.items.length} item(s) · ${o.paymentStatus}`,
      })),
      ...profile.returns.map((r) => ({
        type: 'return' as const,
        id: `return-${r.id}`,
        timestamp: r.createdAt,
        title: `Return ${r.returnNumber}`,
        amountPaisa: r.totalRefundPaisa,
        status: r.refundStatus,
        detail: `${r.invoiceNumber} · ${r.reason}`,
      })),
      ...profile.payments.map((p) => ({
        type: 'payment' as const,
        id: `payment-${p.id}`,
        timestamp: p.receivedAt,
        title: `Payment ${p.paymentNumber}`,
        amountPaisa: p.amountPaisa,
        status: p.transactionType,
        detail: `${p.paymentMethod}${p.invoiceNumber ? ` · ${p.invoiceNumber}` : ''}`,
      })),
      ...profile.notes.map((n) => ({
        type: 'note' as const,
        id: `note-${n.id}`,
        timestamp: n.createdAt,
        title: `CRM Note (${n.noteType})`,
        amountPaisa: null,
        status: n.isPrivate ? 'private_owner' : 'shared',
        detail: n.note,
      })),
    ].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    return jsonOk({ success: true, activity: timeline, notes: profile.notes });
  } catch (error) {
    return handleApiError('Next.js GET /api/customers/[id]/activity error:', error, {
      fallbackMessage: 'Failed to load customer activity',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
