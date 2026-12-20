import type { NextRequest } from 'next/server';
import { baseAnalyticsQuerySchema } from '@velacore/server/lib/validations/analytics.ts';
import { getOwnerSellerDetailAnalytics } from '@velacore/server/services/analytics.service.ts';
import {
  apiError,
  authenticateRequest,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
  parseQueryWithSchema,
  resolveRouteShopScope,
} from '../../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ sellerId: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
    });
    if (!auth.ok) return auth.response;

    const { sellerId: rawSellerId } = await params;
    const sellerId = parsePositiveIntId(rawSellerId);
    if (!sellerId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid seller ID', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const parsed = parseQueryWithSchema(req, baseAnalyticsQuerySchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Invalid query parameters',
    });
    if (!parsed.ok) return parsed.response;

    const scope = await resolveRouteShopScope(req, auth.auth);
    const result = await getOwnerSellerDetailAnalytics(sellerId, {
      ...parsed.data,
      shopId: scope.shopId,
      shopIds: scope.shopIds,
    });
    if (!result) {
      return apiError(404, 'NOT_FOUND', 'Seller account not found', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    return jsonOk(result as unknown as Record<string, unknown>);
  } catch (error) {
    return handleApiError('Next.js GET /api/dashboard/owner/seller-performance/[sellerId] error:', error, {
      fallbackMessage: 'Failed to load individual seller analytics',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
