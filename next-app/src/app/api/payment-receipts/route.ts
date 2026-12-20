import type { NextRequest } from 'next/server';
import { listPaymentReceiptsQuerySchema } from '@velacore/server/lib/validations/invoices.ts';
import { listPaymentReceipts } from '@velacore/server/services/invoice.service.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
  parseQueryWithSchema,
  resolveRouteShopScope,
} from '../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, { checkCsrf: false });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = parseQueryWithSchema(req, listPaymentReceiptsQuerySchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Invalid receipt query',
    });
    if (!parsed.ok) return parsed.response;

    const result = await listPaymentReceipts(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
      {
        ...parsed.data,
        shopId: scope.mode === 'single' ? scope.shopId : null,
        shopIds: scope.mode === 'all' ? scope.shopIds : null,
      }
    );
    return jsonOk(result as unknown as Record<string, unknown>);
  } catch (error) {
    return handleApiError('Next.js GET /api/payment-receipts error:', error, {
      fallbackMessage: 'Failed to load payment receipts',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
