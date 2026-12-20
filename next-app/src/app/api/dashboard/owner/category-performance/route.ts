import type { NextRequest } from 'next/server';
import { baseAnalyticsQuerySchema } from '@velacore/server/lib/validations/analytics.ts';
import { getOwnerCategoryPerformance } from '@velacore/server/services/analytics.service.ts';
import {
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
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
    });
    if (!auth.ok) return auth.response;

    const parsed = parseQueryWithSchema(req, baseAnalyticsQuerySchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Invalid query parameters',
    });
    if (!parsed.ok) return parsed.response;

    const scope = await resolveRouteShopScope(req, auth.auth);
    const result = await getOwnerCategoryPerformance({
      ...parsed.data,
      shopId: scope.shopId,
      shopIds: scope.shopIds,
    });
    return jsonOk(result as unknown as Record<string, unknown>);
  } catch (error) {
    return handleApiError('Next.js GET /api/dashboard/owner/category-performance error:', error, {
      fallbackMessage: 'Failed to load category performance analytics',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
