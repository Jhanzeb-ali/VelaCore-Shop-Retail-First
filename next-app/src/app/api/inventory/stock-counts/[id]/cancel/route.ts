import type { NextRequest } from 'next/server';
import { cancelStockCountSchema } from '@velacore/server/lib/validations/inventory.ts';
import { cancelStockCount } from '@velacore/server/services/stock-count.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parsePositiveIntId,
  resolveRouteShopScope,
} from '../../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'inventory:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const countId = parsePositiveIntId(rawId);
    if (!countId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid stock count ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = await parseJsonWithSchema(req, cancelStockCountSchema, {
      allowEmpty: true,
      fallbackMessage: 'Cancellation reason required',
    });
    if (!parsed.ok) return parsed.response;

    const result = await cancelStockCount(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
      countId,
      parsed.data.reason,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({ success: true, ...result });
  } catch (error) {
    return handleApiError('Next.js POST /api/inventory/stock-counts/[id]/cancel error:', error, {
      fallbackMessage: 'Failed to cancel stock count',
    });
  }
}
