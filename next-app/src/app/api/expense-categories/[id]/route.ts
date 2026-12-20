import type { NextRequest } from 'next/server';
import { updateExpenseCategorySchema } from '@velacore/server/lib/validations/accounting.ts';
import { updateExpenseCategory } from '@velacore/server/services/expense.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parsePositiveIntId,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(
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
      return apiError(400, 'VALIDATION_ERROR', 'Invalid category ID', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const shopId = scope.mode === 'single' ? scope.shopId : null;

    const parsed = await parseJsonWithSchema(req, updateExpenseCategorySchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Invalid update data',
    });
    if (!parsed.ok) return parsed.response;

    const result = await updateExpenseCategory(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId },
      id,
      { ...parsed.data, shopId },
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk({ success: true, category: result.category });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/expense-categories/[id] error:', error, {
      fallbackMessage: 'Failed to update expense category',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
