import type { NextRequest } from 'next/server';
import { getReportFilterOptions } from '@velacore/server/services/report.service.ts';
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
      permission: 'reports:sales',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);
    const options = await getReportFilterOptions({
      shopId: scope.shopId,
      shopIds: scope.shopIds,
    });

    if (auth.auth.user.role === 'seller') {
      return jsonOk({
        success: true,
        ...options,
        shops: scope.shopId
          ? options.shops.filter((s) => s.id === scope.shopId)
          : [],
        sellers: options.sellers.filter((s) => s.id === auth.auth.user.id),
      });
    }

    return jsonOk({ success: true, ...options });
  } catch (error) {
    return handleApiError('Next.js GET /api/reports/options error:', error, {
      fallbackMessage: 'Failed to load report filter options',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
