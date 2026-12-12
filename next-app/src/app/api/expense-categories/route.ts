import type { NextRequest } from 'next/server';
import { createExpenseCategorySchema } from '@velacore/server/lib/validations/accounting.ts';
import {
  createExpenseCategory,
  listExpenseCategories,
} from '@velacore/server/services/expense.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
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

    const includeArchived = req.nextUrl.searchParams.get('includeArchived') === 'true';
    const categories = await listExpenseCategories(includeArchived);
    return jsonOk({ success: true, categories });
  } catch (error) {
    return handleApiError('Next.js GET /api/expense-categories error:', error, {
      fallbackMessage: 'Failed to load expense categories',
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

    const parsed = await parseJsonWithSchema(req, createExpenseCategorySchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Invalid category data',
    });
    if (!parsed.ok) return parsed.response;

    const result = await createExpenseCategory(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk({ success: true, category: result.category }, 201);
  } catch (error) {
    return handleApiError('Next.js POST /api/expense-categories error:', error, {
      fallbackMessage: 'Failed to create expense category',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
