import type { NextRequest } from 'next/server';
import {
  deleteAssetIfUnreferenced,
  isValidStorageKey,
  resolveAuthorizedAssetMetadata,
} from '@velacore/server/services/image.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  resolveRouteShopScope,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ storageKey: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'products:manage',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const { storageKey } = await params;
    const key = String(storageKey || '');
    if (!isValidStorageKey(key)) {
      return apiError(400, 'INVALID_IMAGE_KEY', 'Invalid image key');
    }

    const meta = await resolveAuthorizedAssetMetadata({
      storageKey: key,
      authUser: {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        assignedShopId: auth.auth.user.assignedShopId ?? null,
      },
      shopId: scope.mode === 'single' ? scope.shopId : null,
      ipAddress: getClientIp(req),
    });

    if (!meta.allowed) {
      if (meta.code === 'NOT_FOUND') {
        return jsonOk({ success: true, deleted: false });
      }
      return apiError(meta.status, meta.code, meta.message);
    }

    const deleted = await deleteAssetIfUnreferenced(key);
    return jsonOk({ success: true, deleted });
  } catch (error) {
    return handleApiError('Next.js DELETE /api/products/images/[storageKey] error:', error, {
      fallbackMessage: 'Failed to clean up image',
    });
  }
}
