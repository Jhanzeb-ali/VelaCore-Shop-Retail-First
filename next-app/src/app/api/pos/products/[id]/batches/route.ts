import type { NextRequest } from 'next/server';
import { getActiveSaleableBatchesForProduct } from '@velacore/server/services/batch.service.ts';
import {
  apiError,
  authenticateRequest,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
  resolveRouteShopScope,
  toShopScopedActor,
} from '../../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'pos:sell',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const productId = parsePositiveIntId(rawId);
    if (!productId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid product ID', 'orders');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const batches = await getActiveSaleableBatchesForProduct(
      productId,
      auth.auth.user.role,
      scope.mode === 'single' ? scope.shopId : null,
      toShopScopedActor(auth.auth)
    );
    return jsonOk({ success: true, batches });
  } catch (error) {
    return handleApiError('Next.js GET /api/pos/products/[id]/batches error:', error, {
      style: 'orders',
      fallbackMessage: 'Failed to load product batches',
    });
  }
}
