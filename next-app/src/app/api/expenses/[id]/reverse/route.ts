import type { NextRequest } from 'next/server';
import { reverseExpenseSchema } from '@velacore/server/lib/validations/accounting.ts';
import { reverseExpense } from '@velacore/server/services/expense.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parsePositiveIntId,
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

    const parsed = await parseJsonWithSchema(req, reverseExpenseSchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Reversal reason required',
    });
    if (!parsed.ok) return parsed.response;

    const result = await reverseExpense(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      id,
      parsed.data.reason,
      getClientIp(req)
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
