import type { NextRequest } from 'next/server';
import { sanitizeBatchForRole } from '@velacore/server/services/batch.service.ts';
import { getProductInventoryDetail } from '@velacore/server/services/inventory.service.ts';
import {
  apiError,
  authenticateRequest,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
  resolveRouteShopScope,
  toShopScopedActor,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ productId: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'products:read',
    });
    if (!auth.ok) return auth.response;

    const { productId: rawId } = await params;
    const productId = parsePositiveIntId(rawId);
    if (!productId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid product ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const detail = await getProductInventoryDetail(
      productId,
      auth.auth.user.role,
      scope.mode === 'single' ? scope.shopId : null,
      toShopScopedActor(auth.auth)
    );
    if (!detail) {
      return apiError(404, 'NOT_FOUND', 'Product inventory not found');
    }

    if (auth.auth.user.role !== 'owner') {
      const {
        purchasePricePaisa: _hiddenCost,
        weightedAverageCostPaisa: _hiddenWac,
        inventoryValuePaisa: _hiddenVal,
        ...safeInventory
      } = detail.inventory;

      return jsonOk({
        success: true,
        inventory: safeInventory,
        movements: detail.movements.map(
          ({ unitCostSnapshotPaisa: _u, totalCostPaisa: _t, ...rest }) => rest
        ),
        batches: detail.batches.map((b) => sanitizeBatchForRole(b, auth.auth.user.role)),
      });
    }

    return jsonOk({ success: true, ...detail });
  } catch (error) {
    return handleApiError('Next.js GET /api/inventory/[productId] error:', error, {
      fallbackMessage: 'Failed to load product inventory details',
    });
  }
}
