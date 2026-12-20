import type { NextRequest } from 'next/server';
import { getRuntimeDb } from '@velacore/db/runtime.ts';
import { hasPermission } from '@velacore/server/lib/auth/permissions.ts';
import { completeDirectUploadSchema } from '@velacore/server/lib/validations/catalog.ts';
import {
  completeDirectR2Upload,
  getUploadPolicyForPurpose,
} from '@velacore/server/services/image.service.ts';
import { assertShopActiveForWrite } from '@velacore/server/services/shop-scope.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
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

    const parsed = completeDirectUploadSchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid upload completion payload'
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
      return apiError(400, 'SHOP_REQUIRED_FOR_WRITE', 'Please select a specific shop to register this upload.');
    }
    await assertShopActiveForWrite(getRuntimeDb(), scope.shopId, auth.auth.user);

    const result = await completeDirectR2Upload({
      actorId: auth.auth.user.id,
      actorRole: auth.auth.user.role,
      shopId: scope.shopId,
      purpose: parsed.data.purpose,
      storageKey: parsed.data.storageKey,
      fileName: parsed.data.fileName,
      declaredMimeType: parsed.data.mimeType,
      expectedSizeBytes: parsed.data.sizeBytes,
      checksumSha256: parsed.data.checksumSha256 ?? null,
      ipAddress: getClientIp(req),
    });

    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk(
      {
        success: true,
        shopId: result.shopId,
        storageKey: result.storageKey,
        fileName: result.fileName,
        url: result.url,
        mimeType: result.mimeType,
        sizeBytes: result.sizeBytes,
        checksumSha256: result.checksumSha256,
        storageBackend: result.storageBackend,
      },
      201
    );
  } catch (error) {
    return handleApiError('Next.js POST /api/uploads/complete error:', error, {
      fallbackMessage: 'Failed to finalize uploaded asset in Cloudflare R2',
    });
  }
}
