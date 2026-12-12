import type { NextRequest } from 'next/server';
import { updateProductSchema } from '@velacore/server/lib/validations/catalog.ts';
import {
  getProductDetail,
  updateProduct,
} from '@velacore/server/services/product.service.ts';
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
      permission: 'products:read',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid product ID');
    }

    const detail = await getProductDetail(id, auth.auth.user.role);
    if (!detail) {
      return apiError(404, 'NOT_FOUND', 'Product not found');
    }

    return jsonOk({ success: true, ...detail });
  } catch (error) {
    return handleApiError('Next.js GET /api/products/[id] error:', error, {
      fallbackMessage: 'Failed to load product details',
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
      permission: 'products:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid product ID');
    }

    const parsed = await parseJsonWithSchema(req, updateProductSchema, {
      fallbackMessage: 'Invalid product update',
    });
    if (!parsed.ok) return parsed.response;

    const result = await updateProduct(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      id,
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({ success: true, product: result.product });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/products/[id] error:', error, {
      fallbackMessage: 'Failed to update product',
    });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'products:manage',
    });
    if (!auth.ok) return auth.response;

    return apiError(
      405,
      'ARCHIVE_ONLY',
      'Permanent deletion of products is disabled to preserve historical invoices and inventory records. Archive the product instead.'
    );
  } catch (error) {
    return handleApiError('Next.js DELETE /api/products/[id] error:', error, {
      fallbackMessage: 'Failed to delete product',
    });
  }
}
