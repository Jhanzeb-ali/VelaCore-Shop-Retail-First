import type { NextRequest } from 'next/server';
import { updateDraftExpenseSchema } from '@velacore/server/lib/validations/accounting.ts';
import {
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

    const result = await getExpenseDetail(id);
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

    const parsed = await parseJsonWithSchema(req, updateDraftExpenseSchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Invalid expense update',
    });
    if (!parsed.ok) return parsed.response;

    const result = await updateDraftExpense(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      id,
      parsed.data,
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

export async function DELETE(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'expenses:manage',
    });
    if (!auth.ok) return auth.response;

    return apiError(
      405,
      'IMMUTABLE_FINANCIAL_RECORD',
      'Financial records cannot be deleted. Reverse posted expenses with a reason instead.',
      'legacy'
    );
  } catch (error) {
    return handleApiError('Next.js DELETE /api/expenses/[id] error:', error, {
      fallbackMessage: 'Failed to validate expense request',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
