import type { NextRequest } from 'next/server';
import { customerReportsQuerySchema } from '@velacore/server/lib/validations/sales.ts';
import { getCustomerReportsAndInsights } from '@velacore/server/services/customer.service.ts';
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
      ownerOnly: true,
      permission: 'reports:sales',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = parseQueryWithSchema(req, customerReportsQuerySchema, {
      fallbackMessage: 'Invalid report filters',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
    if (!parsed.ok) return parsed.response;

    const report = await getCustomerReportsAndInsights({
      ...parsed.data,
      shopId: scope.mode === 'single' ? scope.shopId : null,
      shopIds: scope.mode === 'all' ? scope.shopIds : null,
    });
    return jsonOk({ success: true, ...report });
  } catch (error) {
    return handleApiError('Next.js GET /api/customers/reports error:', error, {
      fallbackMessage: 'Failed to generate customer reports',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
