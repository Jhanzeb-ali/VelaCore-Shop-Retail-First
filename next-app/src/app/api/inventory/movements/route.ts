import type { NextRequest } from 'next/server';
import { listMovementsQuerySchema } from '@velacore/server/lib/validations/inventory.ts';
import { listInventoryMovements } from '@velacore/server/services/inventory.service.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
  parseQueryWithSchema,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'inventory:manage',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = parseQueryWithSchema(req, listMovementsQuerySchema, {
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
    return handleApiError('Next.js GET /api/inventory/movements error:', error, {
      fallbackMessage: 'Failed to load inventory movements',
    });
  }
}
