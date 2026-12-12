import type { NextRequest } from 'next/server';
import { setProductStatus } from '@velacore/server/services/product.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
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

    const result = await setProductStatus(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      id,
      'archived',
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({ success: true, product: result.product });
  } catch (error) {
    return handleApiError('Next.js POST /api/products/[id]/archive error:', error, {
      fallbackMessage: 'Failed to archive product',
    });
  }
}
