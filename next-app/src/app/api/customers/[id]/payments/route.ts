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

    return jsonOk({ success: true, payments: profile.payments, refunds: profile.refunds });
  } catch (error) {
    return handleApiError('Next.js GET /api/customers/[id]/payments error:', error, {
      fallbackMessage: 'Failed to load customer payments',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
