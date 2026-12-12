import type { NextRequest } from 'next/server';
import { getProductInventoryDetail } from '@velacore/server/services/inventory.service.ts';
import {
  apiError,
  authenticateRequest,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ productId: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'products:read',
    });
    if (!auth.ok) return auth.response;

    const { productId: rawId } = await params;
    const productId = parsePositiveIntId(rawId);
    if (!productId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid product ID');
    }

    const detail = await getProductInventoryDetail(productId, auth.auth.user.role);
    if (!detail) {
      return apiError(404, 'NOT_FOUND', 'Product inventory not found');
    }

    return jsonOk({ success: true, ...detail });
  } catch (error) {
    return handleApiError('Next.js GET /api/inventory/[productId] error:', error, {
      fallbackMessage: 'Failed to load product inventory details',
    });
  }
}
