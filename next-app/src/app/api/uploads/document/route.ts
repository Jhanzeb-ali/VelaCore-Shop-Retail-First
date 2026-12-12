import type { NextRequest } from 'next/server';
import { uploadDocumentSchema } from '@velacore/server/lib/validations/catalog.ts';
import { storeValidatedDocument } from '@velacore/server/services/image.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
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

    const parsed = await parseJsonWithSchema(req, uploadDocumentSchema, {
      fallbackMessage: 'Invalid document payload',
    });
    if (!parsed.ok) return parsed.response;

    const result = await storeValidatedDocument({
      actorId: auth.auth.user.id,
      actorRole: auth.auth.user.role,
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
