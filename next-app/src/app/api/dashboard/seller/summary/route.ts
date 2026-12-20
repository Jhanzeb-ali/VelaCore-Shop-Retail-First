import type { NextRequest } from 'next/server';
import { sellerDashboardQuerySchema } from '@velacore/server/lib/validations/analytics.ts';
import { getSellerSummaryAnalytics } from '@velacore/server/services/analytics.service.ts';
import {
  apiError,
  authenticateRequest,
  handleApiError,
  jsonOk,
  parseQueryWithSchema,
  resolveRouteShopScope,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, { checkCsrf: false });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = parseQueryWithSchema(req, sellerDashboardQuerySchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Invalid query parameters',
    });
    if (!parsed.ok) return parsed.response;

    if (
      parsed.data.sellerId &&
      auth.auth.user.role !== 'owner' &&
      parsed.data.sellerId !== auth.auth.user.id
    ) {
      return apiError(403, 'FORBIDDEN', "Shopkeepers cannot access another shopkeeper's dashboard", 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const targetSellerId =
      auth.auth.user.role === 'owner' && parsed.data.sellerId
        ? parsed.data.sellerId
        : auth.auth.user.id;
    const result = await getSellerSummaryAnalytics(targetSellerId, parsed.data, scope.shopId);
    return jsonOk(result as unknown as Record<string, unknown>);
  } catch (error) {
    return handleApiError('Next.js GET /api/dashboard/seller/summary error:', error, {
      fallbackMessage: 'Failed to load seller analytics summary',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
