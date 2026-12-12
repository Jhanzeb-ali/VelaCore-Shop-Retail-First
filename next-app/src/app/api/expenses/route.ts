import type { NextRequest } from 'next/server';
import {
  createExpenseSchema,
  listExpensesQuerySchema,
} from '@velacore/server/lib/validations/accounting.ts';
import {
  createExpense,
  listExpenses,
} from '@velacore/server/services/expense.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parseQueryWithSchema,
} from '../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'expenses:manage',
    });
    if (!auth.ok) return auth.response;

    const parsed = parseQueryWithSchema(req, listExpensesQuerySchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Invalid expense query',
    });
    if (!parsed.ok) return parsed.response;

    const data = await listExpenses(parsed.data);
    return jsonOk({ success: true, ...data });
  } catch (error) {
    return handleApiError('Next.js GET /api/expenses error:', error, {
      fallbackMessage: 'Failed to load expenses',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'expenses:manage',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, createExpenseSchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Invalid expense input',
    });
    if (!parsed.ok) return parsed.response;

    const result = await createExpense(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk(
      {
        success: true,
        expense: result.expense,
        payment: 'payment' in result ? result.payment : null,
        deduplicated: result.deduplicated,
      },
      result.status
    );
  } catch (error) {
    return handleApiError('Next.js POST /api/expenses error:', error, {
      fallbackMessage: 'Failed to create expense',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
