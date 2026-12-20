import type { NextRequest } from 'next/server';
import { getInventorySummary } from '@velacore/server/services/inventory.service.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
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
    const data = await getInventorySummary({
      shopId: scope.mode === 'single' ? scope.shopId : null,
      shopIds: scope.mode === 'all' ? scope.shopIds : null,
    });

    if (auth.auth.user.role !== 'owner') {
      const { totalInventoryCostValuePaisa: _hiddenVal, ...safeSummary } = data.summary;
      return jsonOk({
        success: true,
        summary: safeSummary,
        attentionProducts: data.attentionProducts,
        recentMovements: data.recentMovements,
      });
    }

    return jsonOk({ success: true, ...data });
  } catch (error) {
    return handleApiError('Next.js GET /api/inventory/summary error:', error, {
      fallbackMessage: 'Failed to load inventory overview',
    });
  }
}
