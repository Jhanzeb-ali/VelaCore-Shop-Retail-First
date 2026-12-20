import type { NextRequest } from 'next/server';
import { getRuntimeDb } from '@velacore/db/runtime.ts';
import { uploadImageSchema } from '@velacore/server/lib/validations/catalog.ts';
import { storeValidatedProductImage } from '@velacore/server/services/image.service.ts';
import { assertShopActiveForWrite } from '@velacore/server/services/shop-scope.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseRawJson,
  resolveRouteShopScope,
  type Permission,
} from '../index.ts';

export async function handleImageUploadPost(
  req: NextRequest,
  options: { purpose: 'product' | 'logo'; permission: Permission }
) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: options.purpose === 'logo',
      permission: options.permission,
    });
    if (!auth.ok) return auth.response;

    const rawRes = await parseRawJson(req);
    if (!rawRes.ok) return rawRes.response;

    const parsed = uploadImageSchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid image payload'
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

    const result = await storeValidatedProductImage({
      actorId: auth.auth.user.id,
      actorRole: auth.auth.user.role,
      shopId: scope.shopId,
      fileName: parsed.data.fileName,
      declaredMimeType: parsed.data.mimeType,
      dataBase64: parsed.data.dataBase64,
      purpose: options.purpose,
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
        url: result.url,
        mimeType: result.mimeType,
        sizeBytes: result.sizeBytes,
        checksumSha256: result.checksumSha256,
        storageBackend: result.storageBackend,
      },
      201
    );
  } catch (error) {
    return handleApiError('Next.js upload image error:', error, {
      fallbackMessage: 'Failed to store uploaded image in Cloudflare R2',
    });
  }
}
