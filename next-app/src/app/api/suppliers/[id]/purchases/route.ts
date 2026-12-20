import type { NextRequest } from 'next/server';
import { getSupplierById } from '@velacore/server/services/supplier.service.ts';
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
      permission: 'purchases:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid supplier ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const detail = await getSupplierById(
      id,
      scope.mode === 'single' ? scope.shopId : null,
      toShopScopedActor(auth.auth)
    );
    if (!detail) {
      return apiError(404, 'NOT_FOUND', 'Supplier not found');
    }

    return jsonOk({ success: true, purchases: detail.purchases, summary: detail.summary });
  } catch (error) {
    return handleApiError('Next.js GET /api/suppliers/[id]/purchases error:', error, {
      fallbackMessage: 'Failed to load supplier purchases',
    });
  }
}
