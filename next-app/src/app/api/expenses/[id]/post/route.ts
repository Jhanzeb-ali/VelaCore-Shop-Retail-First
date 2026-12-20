import type { NextRequest } from 'next/server';
import { postDraftExpenseSchema } from '@velacore/server/lib/validations/accounting.ts';
import { postDraftExpense } from '@velacore/server/services/expense.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parsePositiveIntId,
  resolveRouteShopScope,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'expenses:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid expense ID', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const shopId = scope.mode === 'single' ? scope.shopId : null;

    const parsed = await parseJsonWithSchema(req, postDraftExpenseSchema, {
      allowEmpty: true,
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Invalid post request',
    });
    if (!parsed.ok) return parsed.response;

    const result = await postDraftExpense(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId },
      id,
      { ...parsed.data, shopId },
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk({ success: true, expense: result.expense, payment: result.payment });
  } catch (error) {
    return handleApiError('Next.js POST /api/expenses/[id]/post error:', error, {
      fallbackMessage: 'Failed to post expense',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
