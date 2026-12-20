import type { NextRequest } from 'next/server';
import { getCustomerReceivablesReport } from '@velacore/server/services/accounting.service.ts';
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
      ownerOnly: true,
      permission: 'accounting:manage',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);
    const data = await getCustomerReceivablesReport({
      shopId: scope.shopId,
      shopIds: scope.shopIds,
    });
    return jsonOk({ success: true, ...data });
  } catch (error) {
    return handleApiError('Next.js GET /api/accounting/receivables error:', error, {
      fallbackMessage: 'Failed to load customer receivables',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
