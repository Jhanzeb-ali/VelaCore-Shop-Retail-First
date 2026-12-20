import type { NextRequest } from 'next/server';
import { updateDraftExpenseSchema } from '@velacore/server/lib/validations/accounting.ts';
import {
  deleteDraftExpenseSafe,
  getExpenseDetail,
  updateDraftExpense,
} from '@velacore/server/services/expense.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parsePositiveIntId,
  parseRawJson,
  requireOwnerActionReauth,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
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

    const result = await getExpenseDetail(id, {
      actor: { id: auth.auth.user.id, role: auth.auth.user.role, shopId },
      shopId,
      ipAddress: getClientIp(req),
    });
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk({ success: true, ...result });
  } catch (error) {
    return handleApiError('Next.js GET /api/expenses/[id] error:', error, {
      fallbackMessage: 'Failed to load expense detail',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}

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
      return apiError(400, 'VALIDATION_ERROR', 'Invalid expense ID', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const shopId = scope.mode === 'single' ? scope.shopId : null;

    const parsed = await parseJsonWithSchema(req, updateDraftExpenseSchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Invalid expense update',
    });
    if (!parsed.ok) return parsed.response;

    const result = await updateDraftExpense(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId },
      id,
      { ...parsed.data, shopId },
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk({ success: true, expense: result.expense });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/expenses/[id] error:', error, {
      fallbackMessage: 'Failed to update draft expense',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'records:delete',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid expense ID', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const rawRes = await parseRawJson(req, { allowEmpty: true });
    if (!rawRes.ok) return rawRes.response;

    const reauth = await requireOwnerActionReauth(req, auth.auth, {
      actionType: 'delete',
      entityType: 'expense',
      entityId: id,
      body: (rawRes.data && typeof rawRes.data === 'object' ? rawRes.data : null) as Record<
        string,
        unknown
      > | null,
    });
    if (!reauth.ok) return reauth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);
    const shopId = scope.mode === 'single' ? scope.shopId : null;

    const result = await deleteDraftExpenseSafe(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId },
      id,
      getClientIp(req),
      shopId
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk({
      success: true,
      deletedId: result.deletedId,
      message: `Draft expense ${result.expenseNumber} deleted successfully`,
    });
  } catch (error) {
    return handleApiError('Next.js DELETE /api/expenses/[id] error:', error, {
      fallbackMessage: 'Failed to delete draft expense',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
