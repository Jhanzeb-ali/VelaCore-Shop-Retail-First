import type { NextRequest } from 'next/server';
import { listMovementsQuerySchema } from '@velacore/server/lib/validations/inventory.ts';
import { listInventoryMovements } from '@velacore/server/services/inventory.service.ts';
import {
  apiError,
  authenticateRequest,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
  parseQueryWithSchema,
  resolveRouteShopScope,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ productId: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'inventory:manage',
    });
    if (!auth.ok) return auth.response;

    const { productId: rawId } = await params;
    const productId = parsePositiveIntId(rawId);
    if (!productId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid product ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = parseQueryWithSchema(req, listMovementsQuerySchema, {
      extra: { productId },
      fallbackMessage: 'Invalid query',
    });
    if (!parsed.ok) return parsed.response;

    const result = await listInventoryMovements({
      ...parsed.data,
      shopId: scope.mode === 'single' ? scope.shopId : null,
      shopIds: scope.mode === 'all' ? scope.shopIds : null,
    });
    const movements =
      auth.auth.user.role === 'owner'
        ? result.movements
        : result.movements.map(
            ({ unitCostSnapshotPaisa: _u, totalCostPaisa: _t, ...rest }) => rest
          );

    return jsonOk({
      success: true,
      movements,
      pagination: result.pagination,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/inventory/[productId]/movements error:', error, {
      fallbackMessage: 'Failed to load product movements',
    });
  }
}
