import { NextResponse, type NextRequest } from 'next/server';
import {
  DIRECT_R2_THRESHOLD_BYTES,
  createAuthorizedAssetSignedGetUrl,
  isValidStorageKey,
  readStoredImage,
  resolveAuthorizedAssetMetadata,
} from '@velacore/server/services/image.service.ts';
import {
  apiError,
  binaryResponse,
  extractRequestedShopId,
  getClientIp,
  handleApiError,
  jsonOk,
  resolveAuthFromRequest,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ storageKey: string }> }
) {
  try {
    const { storageKey } = await params;
    const key = String(storageKey || '');
    if (!isValidStorageKey(key)) {
      return apiError(400, 'INVALID_IMAGE_KEY', 'Invalid image key');
    }

    const authResolution = await resolveAuthFromRequest(req, { checkCsrf: false });
    const authUser = authResolution.authenticated
      ? {
          id: authResolution.user.id,
          role: authResolution.user.role,
          assignedShopId: authResolution.user.assignedShopId ?? null,
        }
      : null;

    const rawShopId = extractRequestedShopId(req);
    const parsedShopId =
      rawShopId != null && /^\d+$/.test(String(rawShopId)) ? Number(rawShopId) : null;
    const ipAddress = getClientIp(req);

    const mode = req.nextUrl.searchParams.get('mode');
    const format = req.nextUrl.searchParams.get('format');
    const disposition =
      req.nextUrl.searchParams.get('disposition') === 'attachment' ? 'attachment' : 'inline';

    const meta = await resolveAuthorizedAssetMetadata({
      storageKey: key,
      authUser,
      shopId: parsedShopId,
      ipAddress,
    });

    if (!meta.allowed) {
      return apiError(meta.status, meta.code, meta.message);
    }

    const useSignedTransfer =
      mode === 'signed' || format === 'json' || meta.sizeBytes > DIRECT_R2_THRESHOLD_BYTES;

    if (useSignedTransfer) {
      const signed = await createAuthorizedAssetSignedGetUrl({
        storageKey: key,
        authUser,
        shopId: parsedShopId,
        ipAddress,
        expiresInSeconds: 60,
        disposition,
      });

      if (!signed.allowed) {
        return apiError(signed.status, signed.code, signed.message);
      }

      if (format === 'json') {
        return jsonOk({
          success: true,
          storageKey: signed.storageKey,
          url: signed.signedUrl,
          expiresAt: signed.expiresAt,
          expiresInSeconds: signed.expiresInSeconds,
          mimeType: signed.mimeType,
          fileName: signed.fileName,
          sizeBytes: signed.sizeBytes,
          directTransfer: true,
          storageBackend: 'r2',
        });
      }

      return new NextResponse(null, {
        status: 302,
        headers: {
          Location: signed.signedUrl,
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Cache-Control': 'no-store, no-cache, must-revalidate, private',
          Pragma: 'no-cache',
        },
      });
    }

    const stored = await readStoredImage(key);
    if (!stored.found || !stored.buffer || !stored.mimeType) {
      const status =
        stored.status === 400 ||
        stored.status === 401 ||
        stored.status === 403 ||
        stored.status === 404 ||
        stored.status === 502 ||
        stored.status === 503 ||
        stored.status === 500
          ? stored.status
          : 404;
      return apiError(status, stored.errorCode || 'NOT_FOUND', stored.error || 'Image content missing');
    }

    if (meta.isPublic) {
      return binaryResponse(stored.buffer, stored.mimeType, {
        cacheControl: 'public, max-age=31536000, immutable',
        pragma: null,
      });
    }

    return binaryResponse(stored.buffer, stored.mimeType, {
      disposition,
      filename: stored.fileName || meta.fileName,
      cacheControl: 'no-store, no-cache, must-revalidate, private',
      pragma: 'no-cache',
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/images/[storageKey] error:', error, {
      fallbackMessage: 'Failed to load image',
    });
  }
}
