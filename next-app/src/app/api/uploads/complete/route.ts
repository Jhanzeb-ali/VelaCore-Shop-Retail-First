import type { NextRequest } from 'next/server';
import { hasPermission } from '@velacore/server/lib/auth/permissions.ts';
import { completeDirectUploadSchema } from '@velacore/server/lib/validations/catalog.ts';
import {
  completeDirectR2Upload,
  getUploadPolicyForPurpose,
} from '@velacore/server/services/image.service.ts';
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
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, completeDirectUploadSchema, {
      fallbackMessage: 'Invalid upload completion payload',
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

    const result = await completeDirectR2Upload({
      actorId: auth.auth.user.id,
      actorRole: auth.auth.user.role,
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
