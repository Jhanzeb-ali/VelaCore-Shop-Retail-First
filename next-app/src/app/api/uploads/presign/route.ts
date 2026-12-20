import type { NextRequest } from 'next/server';
import { getRuntimeDb } from '@velacore/db/runtime.ts';
import { hasPermission } from '@velacore/server/lib/auth/permissions.ts';
import { presignUploadSchema } from '@velacore/server/lib/validations/catalog.ts';
import {
  createDirectR2UploadGrant,
  getUploadPolicyForPurpose,
} from '@velacore/server/services/image.service.ts';
import { assertShopActiveForWrite } from '@velacore/server/services/shop-scope.service.ts';
import {
  apiError,
  authenticateRequest,
  handleApiError,
  jsonOk,
  parseRawJson,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req);
    if (!auth.ok) return auth.response;

    const rawRes = await parseRawJson(req);
    if (!rawRes.ok) return rawRes.response;

    const parsed = presignUploadSchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid presign upload request'
      );
    }

    const policy = getUploadPolicyForPurpose(parsed.data.purpose);
    if (!hasPermission(auth.auth.user.role, policy.permission)) {
      return apiError(
        403,
        'FORBIDDEN',
        'Forbidden: Your account role does not permit this upload operation'
      );
    }

    const scope = await resolveRouteShopScope(req, auth.auth, {
      body: (rawRes.data && typeof rawRes.data === 'object' ? rawRes.data : null) as Record<
        string,
        unknown
      > | null,
      requireSingleShopForWrite: true,
    });
    if (scope.mode !== 'single') {
      return apiError(400, 'SHOP_REQUIRED_FOR_WRITE', 'Please select a specific shop before uploading.');
    }
    await assertShopActiveForWrite(getRuntimeDb(), scope.shopId, auth.auth.user);

    const result = await createDirectR2UploadGrant({
      actorId: auth.auth.user.id,
      shopId: scope.shopId,
      purpose: parsed.data.purpose,
      fileName: parsed.data.fileName,
      declaredMimeType: parsed.data.mimeType,
      sizeBytes: parsed.data.sizeBytes,
    });

    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({
      success: true,
      shopId: result.shopId,
      storageKey: result.storageKey,
      fileName: result.fileName,
      purpose: result.purpose,
      mimeType: result.mimeType,
      sizeBytes: result.sizeBytes,
      maxBytes: result.maxBytes,
      uploadUrl: result.uploadUrl,
      method: result.method,
      requiredHeaders: result.requiredHeaders,
      expectedContentLength: result.expectedContentLength,
      expiresInSeconds: result.expiresInSeconds,
      expiresAt: result.expiresAt,
      completeEndpoint: result.completeEndpoint,
      storageBackend: result.storageBackend,
    });
  } catch (error) {
    return handleApiError('Next.js POST /api/uploads/presign error:', error, {
      fallbackMessage: 'Failed to create direct R2 upload grant',
    });
  }
}
