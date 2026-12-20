import type { NextRequest } from 'next/server';
import { getRuntimeDb } from '@velacore/db/runtime.ts';
import { uploadDocumentSchema } from '@velacore/server/lib/validations/catalog.ts';
import { storeValidatedDocument } from '@velacore/server/services/image.service.ts';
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
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'settings:manage',
    });
    if (!auth.ok) return auth.response;

    const rawRes = await parseRawJson(req);
    if (!rawRes.ok) return rawRes.response;

    const parsed = uploadDocumentSchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid document payload'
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
      return apiError(
        400,
        'SHOP_REQUIRED_FOR_WRITE',
        'Please select a specific active shop before uploading a document.'
      );
    }
    await assertShopActiveForWrite(getRuntimeDb(), scope.shopId, auth.auth.user);

    const result = await storeValidatedDocument({
      actorId: auth.auth.user.id,
      actorRole: auth.auth.user.role,
      shopId: scope.shopId,
      fileName: parsed.data.fileName,
      declaredMimeType: parsed.data.mimeType,
      dataBase64: parsed.data.dataBase64,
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
    return handleApiError('Next.js POST /api/uploads/document error:', error, {
      fallbackMessage: 'Failed to store uploaded document in Cloudflare R2',
    });
  }
}
