import type { NextRequest } from 'next/server';
import { getProductPriceHistory } from '@velacore/server/services/product.service.ts';
import {
  apiError,
  authenticateRequest,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
  resolveRouteShopScope,
  toShopScopedActor,
} from '../../../../../lib/api/index.ts';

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
      permission: 'products:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid product ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const result = await getProductPriceHistory(
      id,
      scope.mode === 'single' ? scope.shopId : null,
      toShopScopedActor(auth.auth)
    );
    if (!result) {
      return apiError(404, 'NOT_FOUND', 'Product not found');
    }

    return jsonOk({ success: true, ...result });
  } catch (error) {
    return handleApiError('Next.js GET /api/products/[id]/price-history error:', error, {
      fallbackMessage: 'Failed to load product price history',
    });
  }
}
