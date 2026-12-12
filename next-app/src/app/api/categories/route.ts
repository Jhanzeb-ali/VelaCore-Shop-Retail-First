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
  parseJsonWithSchema,
  parseQueryWithSchema,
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

    const parsed = parseQueryWithSchema(req, listCategoriesQuerySchema, {
      fallbackMessage: 'Invalid query',
    });
    if (!parsed.ok) return parsed.response;

    const result = await listCategories({
      q: parsed.data.q,
      status: parsed.data.status,
      role: auth.auth.user.role,
    });
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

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
      ownerOnly: true,
      permission: 'categories:manage',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, createCategorySchema, {
      fallbackMessage: 'Invalid category data',
    });
    if (!parsed.ok) return parsed.response;

    const result = await createCategory(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data,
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
