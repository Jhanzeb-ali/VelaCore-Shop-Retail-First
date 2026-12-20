import type { NextRequest } from 'next/server';
import {
  createCategorySchema,
  listCategoriesQuerySchema,
} from '@velacore/server/lib/validations/catalog.ts';
import {
  createCategory,
  listCategories,
} from '@velacore/server/services/category.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseQueryWithSchema,
  parseRawJson,
  resolveRouteShopScope,
} from '../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'products:read',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = parseQueryWithSchema(req, listCategoriesQuerySchema, {
      fallbackMessage: 'Invalid query',
    });
    if (!parsed.ok) return parsed.response;

    const result = await listCategories({
      q: parsed.data.q,
      status: parsed.data.status,
      role: auth.auth.user.role,
      shopId: scope.mode === 'single' ? scope.shopId : null,
      shopIds: scope.mode === 'all' ? scope.shopIds : null,
    });

    return jsonOk({ success: true, categories: result.categories });
  } catch (error) {
    return handleApiError('Next.js GET /api/categories error:', error, {
      fallbackMessage: 'Failed to fetch categories',
    });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'categories:manage',
    });
    if (!auth.ok) return auth.response;

    const rawRes = await parseRawJson(req);
    if (!rawRes.ok) return rawRes.response;

    const parsed = createCategorySchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid category data'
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

    const result = await createCategory(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId: scope.shopId },
      { ...parsed.data, shopId: scope.shopId },
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({ success: true, category: result.category }, 201);
  } catch (error) {
    return handleApiError('Next.js POST /api/categories error:', error, {
      fallbackMessage: 'Failed to create category',
    });
  }
}
