import type { NextRequest } from 'next/server';
import { getReturnsDashboardSummary } from '@velacore/server/services/return.service.ts';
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
      permission: 'returns:process',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const summary = await getReturnsDashboardSummary(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
      {
        shopId: scope.mode === 'single' ? scope.shopId : null,
        shopIds: scope.mode === 'all' ? scope.shopIds : null,
      }
    );
    return jsonOk({ success: true, summary });
  } catch (error) {
    return handleApiError('Next.js GET /api/returns/summary error:', error, {
      style: 'orders',
      fallbackMessage: 'Failed to load returns dashboard summary',
    });
  }
}
