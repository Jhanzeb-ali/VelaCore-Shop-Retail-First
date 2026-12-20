import type { NextRequest } from 'next/server';
import { reverseExpenseSchema } from '@velacore/server/lib/validations/accounting.ts';
import { reverseExpense } from '@velacore/server/services/expense.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
  parseRawJson,
  requireOwnerActionReauth,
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
      ownerOnly: true,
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

    const rawRes = await parseRawJson(req);
    if (!rawRes.ok) return rawRes.response;

    const parsed = reverseExpenseSchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Reversal reason required',
        'legacy',
        { omitCodeInLegacy: true }
      );
    }

    const reauth = await requireOwnerActionReauth(req, auth.auth, {
      actionType: 'void',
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

    const result = await reverseExpense(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId },
      id,
      parsed.data.reason,
      getClientIp(req),
      shopId
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk({
      success: true,
      expense: result.expense,
      reversedPayments: result.reversedPayments,
    });
  } catch (error) {
    return handleApiError('Next.js POST /api/expenses/[id]/reverse error:', error, {
      fallbackMessage: 'Failed to reverse expense',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
