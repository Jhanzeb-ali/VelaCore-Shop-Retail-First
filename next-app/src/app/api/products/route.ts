import type { NextRequest } from 'next/server';
import {
  createProductSchema,
  listProductsQuerySchema,
} from '@velacore/server/lib/validations/catalog.ts';
import {
  createProduct,
  listProducts,
  sanitizeProductForRole,
} from '@velacore/server/services/product.service.ts';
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

    const parsed = parseQueryWithSchema(req, listProductsQuerySchema, {
      fallbackMessage: 'Invalid product query',
    });
    if (!parsed.ok) return parsed.response;

    const result = await listProducts({
      q: parsed.data.q,
      categoryId: parsed.data.categoryId,
      stock: parsed.data.stock,
      status: parsed.data.status,
      page: parsed.data.page,
      pageSize: parsed.data.pageSize,
      role: auth.auth.user.role,
      shopId: scope.mode === 'single' ? scope.shopId : null,
      shopIds: scope.mode === 'all' ? scope.shopIds : null,
    });

    const products =
      auth.auth.user.role === 'owner'
        ? result.products
        : result.products.map((p) => sanitizeProductForRole(p, auth.auth.user.role));

    return jsonOk({
      success: true,
      products,
      pagination: result.pagination,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/products error:', error, {
      fallbackMessage: 'Failed to load products',
    });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'products:manage',
    });
    if (!auth.ok) return auth.response;

    const rawRes = await parseRawJson(req);
    if (!rawRes.ok) return rawRes.response;

    const parsed = createProductSchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid product data'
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

    const result = await createProduct(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId: scope.shopId },
      { ...parsed.data, shopId: scope.shopId },
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    const product =
      auth.auth.user.role === 'owner'
        ? result.product
        : sanitizeProductForRole(result.product, auth.auth.user.role);

    return jsonOk({ success: true, product }, 201);
  } catch (error) {
    return handleApiError('Next.js POST /api/products error:', error, {
      fallbackMessage: 'Failed to create product',
    });
  }
}
