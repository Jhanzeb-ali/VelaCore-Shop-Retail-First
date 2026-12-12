import type { NextRequest } from 'next/server';
import { hasPermission } from '@velacore/server/lib/auth/permissions.ts';
import { presignUploadSchema } from '@velacore/server/lib/validations/catalog.ts';
import {
  createDirectR2UploadGrant,
  getUploadPolicyForPurpose,
} from '@velacore/server/services/image.service.ts';
import {
  apiError,
  authenticateRequest,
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
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, presignUploadSchema, {
      fallbackMessage: 'Invalid presign upload request',
    });
    if (!parsed.ok) return parsed.response;

    const policy = getUploadPolicyForPurpose(parsed.data.purpose);
    if (!hasPermission(auth.auth.user.role, policy.permission)) {
      return apiError(
        403,
        'FORBIDDEN',
        'Forbidden: Your account role does not permit this upload operation'
      );
    }

    const result = await createDirectR2UploadGrant({
      actorId: auth.auth.user.id,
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
