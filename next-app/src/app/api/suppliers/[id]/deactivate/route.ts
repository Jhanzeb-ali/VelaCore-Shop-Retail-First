import type { NextRequest } from 'next/server';
import { setSupplierStatus } from '@velacore/server/services/supplier.service.ts';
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
      permission: 'purchases:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid supplier ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);

    const result = await setSupplierStatus(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
      id,
      'inactive',
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({ success: true, supplier: result.supplier });
  } catch (error) {
    return handleApiError('Next.js POST /api/suppliers/[id]/deactivate error:', error, {
      fallbackMessage: 'Failed to deactivate supplier',
    });
  }
}
