import type { NextRequest } from 'next/server';
import { damagedExpiredSchema } from '@velacore/server/lib/validations/inventory.ts';
import { recordInventoryAdjustment } from '@velacore/server/services/inventory.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'inventory:manage',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth, {
      requireSingleShopForWrite: true,
    });
    if (scope.mode !== 'single') {
      return apiError(
        400,
        'SHOP_REQUIRED_FOR_WRITE',
        'Please select a specific active shop before recording damaged stock.'
      );
    }

    const parsed = await parseJsonWithSchema(req, damagedExpiredSchema, {
      fallbackMessage: 'Invalid damaged stock data',
    });
    if (!parsed.ok) return parsed.response;

    const result = await recordInventoryAdjustment(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.shopId,
      },
      { ...parsed.data, adjustmentType: 'damaged' },
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    const safeMovement =
      auth.auth.user.role === 'owner'
        ? result.movement
        : (() => {
            const { unitCostSnapshotPaisa: _u, totalCostPaisa: _t, ...rest } = result.movement as unknown as Record<string, unknown>;
            void _u;
            void _t;
            return rest;
          })();

    return jsonOk(
      {
        success: true,
        movement: safeMovement,
        newQty: result.newQty,
        deduplicated: result.deduplicated,
      },
      result.status
    );
  } catch (error) {
    return handleApiError('Next.js POST /api/inventory/damaged error:', error, {
      fallbackMessage: 'Failed to record damaged stock',
    });
  }
}
