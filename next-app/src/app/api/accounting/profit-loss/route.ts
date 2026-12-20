import type { NextRequest } from 'next/server';
import { accountingReportQuerySchema } from '@velacore/server/lib/validations/accounting.ts';
import { getFinancialProfitAndLoss } from '@velacore/server/services/accounting.service.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
  parseQueryWithSchema,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'accounting:manage',
    });
    if (!auth.ok) return auth.response;

    const parsed = parseQueryWithSchema(req, accountingReportQuerySchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Invalid report query',
    });
    if (!parsed.ok) return parsed.response;

    const scope = await resolveRouteShopScope(req, auth.auth);
    const data = await getFinancialProfitAndLoss({
      ...parsed.data,
      shopId: scope.shopId,
      shopIds: scope.shopIds,
    });
    return jsonOk({ success: true, ...data });
  } catch (error) {
    return handleApiError('Next.js GET /api/accounting/profit-loss error:', error, {
      fallbackMessage: 'Failed to generate Profit & Loss statement',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
