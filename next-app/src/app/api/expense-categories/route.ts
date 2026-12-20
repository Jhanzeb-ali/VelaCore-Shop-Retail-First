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
  parseRawJson,
  resolveRouteShopScope,
} from '../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'expenses:manage',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);
    const includeArchived = req.nextUrl.searchParams.get('includeArchived') === 'true';
    const categories = await listExpenseCategories(includeArchived, {
      shopId: scope.mode === 'single' ? scope.shopId : null,
      shopIds: scope.mode === 'all' ? scope.shopIds : null,
    });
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
      permission: 'expenses:manage',
    });
    if (!auth.ok) return auth.response;

    const rawRes = await parseRawJson(req);
    if (!rawRes.ok) return rawRes.response;

    const parsed = createExpenseCategorySchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid category data',
        'legacy',
        { omitCodeInLegacy: true }
      );
    }

    const scope = await resolveRouteShopScope(req, auth.auth, {
      body: (rawRes.data && typeof rawRes.data === 'object' ? rawRes.data : null) as Record<
        string,
        unknown
      > | null,
      requireSingleShopForWrite: true,
    });
    if (scope.mode !== 'single') {
      return apiError(400, 'SHOP_REQUIRED_FOR_WRITE', 'Please select an active shop first.');
    }

    const result = await createExpenseCategory(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId: scope.shopId },
      { ...parsed.data, shopId: scope.shopId },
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
