import type { NextRequest } from 'next/server';
import {
  createProductSchema,
  listProductsQuerySchema,
} from '@velacore/server/lib/validations/catalog.ts';
import {
  createProduct,
  listProducts,
} from '@velacore/server/services/product.service.ts';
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
    });
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({
      success: true,
      products: result.products,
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
      ownerOnly: true,
      permission: 'products:manage',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, createProductSchema, {
      fallbackMessage: 'Invalid product data',
    });
    if (!parsed.ok) return parsed.response;

    const result = await createProduct(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({ success: true, product: result.product }, 201);
  } catch (error) {
    return handleApiError('Next.js POST /api/products error:', error, {
      fallbackMessage: 'Failed to create product',
    });
  }
}
