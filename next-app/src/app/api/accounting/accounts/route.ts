import type { NextRequest } from 'next/server';
import { createAccountSchema } from '@velacore/server/lib/validations/accounting.ts';
import {
  createChartAccount,
  listChartOfAccounts,
} from '@velacore/server/services/accounting.service.ts';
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

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'accounting:manage',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);
    const accounts = await listChartOfAccounts({
      shopId: scope.shopId,
      shopIds: scope.shopIds,
    });
    return jsonOk({ success: true, accounts });
  } catch (error) {
    return handleApiError('Next.js GET /api/accounting/accounts error:', error, {
      fallbackMessage: 'Failed to load Chart of Accounts',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'accounting:manage',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, createAccountSchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Invalid account input',
    });
    if (!parsed.ok) return parsed.response;

    const result = await createChartAccount(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk({ success: true, account: result.account }, 201);
  } catch (error) {
    return handleApiError('Next.js POST /api/accounting/accounts error:', error, {
      fallbackMessage: 'Failed to create account',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
