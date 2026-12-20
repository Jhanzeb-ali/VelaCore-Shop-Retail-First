import type { NextRequest } from 'next/server';
import { getReturnDetail } from '@velacore/server/services/return.service.ts';
import {
  apiError,
  authenticateRequest,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'returns:process',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid return ID', 'orders');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const shopId = scope.mode === 'single' ? scope.shopId : null;

    const result = await getReturnDetail(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId },
      id,
      shopId
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'orders');
    }

    return jsonOk({
      success: true,
      returnRecord: result.returnRecord,
      items: result.items,
      refunds: result.refunds,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/returns/[id] error:', error, {
      style: 'orders',
      fallbackMessage: 'Failed to load return details',
    });
  }
}
