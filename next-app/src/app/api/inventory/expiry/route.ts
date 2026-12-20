import type { NextRequest } from 'next/server';
import { listExpiryQuerySchema } from '@velacore/server/lib/validations/inventory.ts';
import {
  getExpirySummaryAndList,
  sanitizeBatchForRole,
} from '@velacore/server/services/batch.service.ts';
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

    const parsed = parseQueryWithSchema(req, listExpiryQuerySchema, {
      fallbackMessage: 'Invalid expiry query',
    });
    if (!parsed.ok) return parsed.response;

    const result = await getExpirySummaryAndList({
      ...parsed.data,
      role: auth.auth.user.role,
      shopId: scope.mode === 'single' ? scope.shopId : null,
      shopIds: scope.mode === 'all' ? scope.shopIds : null,
    });

    if (auth.auth.user.role !== 'owner') {
      const {
        expiredCostPaisa: _ec,
        within7DaysCostPaisa: _w7c,
        within30DaysCostPaisa: _w30c,
        ...safeSummary
      } = result.summary as Record<string, unknown>;
      void _ec;
      void _w7c;
      void _w30c;
      return jsonOk({
        success: true,
        todayYmd: result.todayYmd,
        summary: safeSummary,
        items: Array.isArray((result as { items?: unknown[] }).items)
          ? (result as { items: Array<Record<string, unknown>> }).items.map((item) =>
              sanitizeBatchForRole(item, auth.auth.user.role)
            )
          : undefined,
        pagination: result.pagination,
      });
    }

    return jsonOk({ success: true, ...result });
  } catch (error) {
    return handleApiError('Next.js GET /api/inventory/expiry error:', error, {
      fallbackMessage: 'Failed to load expiry data',
    });
  }
}
