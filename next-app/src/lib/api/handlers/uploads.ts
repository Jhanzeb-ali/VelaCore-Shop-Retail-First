import type { NextRequest } from 'next/server';
import { uploadImageSchema } from '@velacore/server/lib/validations/catalog.ts';
import { storeValidatedProductImage } from '@velacore/server/services/image.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  type Permission,
} from '../index.ts';

export async function handleImageUploadPost(
  req: NextRequest,
  options: { purpose: 'product' | 'logo'; permission: Permission }
) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: options.permission,
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, uploadImageSchema, {
      fallbackMessage: 'Invalid image payload',
    });
    if (!parsed.ok) return parsed.response;

    const result = await storeValidatedProductImage({
      actorId: auth.auth.user.id,
      actorRole: auth.auth.user.role,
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
