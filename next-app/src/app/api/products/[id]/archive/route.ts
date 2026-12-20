import type { NextRequest } from 'next/server';
import { setProductStatus, sanitizeProductForRole } from '@velacore/server/services/product.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
  resolveRouteShopScope,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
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

    const result = await setProductStatus(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
      id,
      'archived',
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
    return handleApiError('Next.js POST /api/products/[id]/archive error:', error, {
      fallbackMessage: 'Failed to archive product',
    });
  }
}
