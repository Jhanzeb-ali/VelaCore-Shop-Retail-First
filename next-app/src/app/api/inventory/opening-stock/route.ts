import type { NextRequest } from 'next/server';
import { openingStockSchema } from '@velacore/server/lib/validations/inventory.ts';
import { recordOpeningStock } from '@velacore/server/services/inventory.service.ts';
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
        'Please select a specific active shop before recording opening stock.'
      );
    }

    const parsed = await parseJsonWithSchema(req, openingStockSchema, {
      fallbackMessage: 'Invalid opening stock data',
    });
    if (!parsed.ok) return parsed.response;

    const result = await recordOpeningStock(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.shopId,
      },
      parsed.data,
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
    const rawBalance = 'balance' in result ? result.balance : undefined;
    const safeBalance =
      auth.auth.user.role === 'owner' || !rawBalance
        ? rawBalance
        : (() => {
            const { weightedAverageCostPaisa: _w, ...rest } = rawBalance as unknown as Record<string, unknown>;
            void _w;
            return rest;
          })();

    return jsonOk(
      {
        success: true,
        movement: safeMovement,
        balance: safeBalance,
        deduplicated: result.deduplicated,
      },
      result.status
    );
  } catch (error) {
    return handleApiError('Next.js POST /api/inventory/opening-stock error:', error, {
      fallbackMessage: 'Failed to record opening stock',
    });
  }
}
