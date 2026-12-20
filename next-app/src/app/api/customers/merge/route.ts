import type { NextRequest } from 'next/server';
import { mergeCustomersSchema } from '@velacore/server/lib/validations/sales.ts';
import { mergeCustomers } from '@velacore/server/services/customer.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'customers:manage',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = await parseJsonWithSchema(req, mergeCustomersSchema, {
      fallbackMessage: 'Invalid merge request',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
    if (!parsed.ok) return parsed.response;

    const result = await mergeCustomers(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk({ success: true, ...result });
  } catch (error) {
    return handleApiError('Next.js POST /api/customers/merge error:', error, {
      fallbackMessage: 'Failed to merge customer records',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
