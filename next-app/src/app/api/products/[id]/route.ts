import type { NextRequest } from 'next/server';
import { updateProductSchema } from '@velacore/server/lib/validations/catalog.ts';
import {
  deleteProductSafe,
  getProductDetail,
  sanitizeProductForRole,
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
  parseRawJson,
  requireOwnerActionReauth,
  resolveRouteShopScope,
  toShopScopedActor,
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

    const scope = await resolveRouteShopScope(req, auth.auth);
    const detail = await getProductDetail(
      id,
      auth.auth.user.role,
      scope.mode === 'single' ? scope.shopId : null,
      toShopScopedActor(auth.auth)
    );
    if (!detail) {
      return apiError(404, 'NOT_FOUND', 'Product not found');
    }

    const isOwner = auth.auth.user.role === 'owner';

    return jsonOk({
      success: true,
      product: detail.product,
      priceHistory: isOwner ? detail.priceHistory : [],
      stockHistory: detail.stockHistory,
      batches: detail.batches,
      editHistory: detail.editHistory,
    });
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
      permission: 'products:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid product ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = await parseJsonWithSchema(req, updateProductSchema, {
      fallbackMessage: 'Invalid product update',
    });
    if (!parsed.ok) return parsed.response;

    const result = await updateProduct(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
      id,
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    const product =
      auth.auth.user.role === 'owner'
        ? result.product
        : sanitizeProductForRole(result.product, auth.auth.user.role);

    return jsonOk({ success: true, product });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/products/[id] error:', error, {
      fallbackMessage: 'Failed to update product',
    });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'records:delete',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid product ID');
    }

    const rawRes = await parseRawJson(req, { allowEmpty: true });
    if (!rawRes.ok) return rawRes.response;

    const reauth = await requireOwnerActionReauth(req, auth.auth, {
      actionType: 'delete',
      entityType: 'product',
      entityId: id,
      body: (rawRes.data && typeof rawRes.data === 'object' ? rawRes.data : null) as Record<
        string,
        unknown
      > | null,
    });
    if (!reauth.ok) return reauth.response;

    const res = await deleteProductSafe(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      id,
      getClientIp(req)
    );
    if (!res.ok) {
      return apiError(res.status, res.code, res.error);
    }

    return jsonOk({ success: true, message: 'Product deleted successfully' });
  } catch (error) {
    return handleApiError('Next.js DELETE /api/products/[id] error:', error, {
      fallbackMessage: 'Failed to delete product',
    });
  }
}
