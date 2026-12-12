import type { NextRequest } from 'next/server';
import {
  deleteAssetIfUnreferenced,
  isValidStorageKey,
} from '@velacore/server/services/image.service.ts';
import {
  apiError,
  authenticateRequest,
  handleApiError,
  jsonOk,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ storageKey: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'products:manage',
    });
    if (!auth.ok) return auth.response;

    const { storageKey } = await params;
    const key = String(storageKey || '');
    if (!isValidStorageKey(key)) {
      return apiError(400, 'INVALID_IMAGE_KEY', 'Invalid image key');
    }

    const deleted = await deleteAssetIfUnreferenced(key);
    return jsonOk({ success: true, deleted });
  } catch (error) {
    return handleApiError('Next.js DELETE /api/products/images/[storageKey] error:', error, {
      fallbackMessage: 'Failed to clean up image',
    });
  }
}
