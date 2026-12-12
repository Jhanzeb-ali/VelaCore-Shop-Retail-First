import type { NextRequest } from 'next/server';
import { getBackupDownloadArtifact } from '@velacore/server/services/backup.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  parsePositiveIntId,
  streamTextResponse,
} from '../../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 45;

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'backups:export',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid backup ID');
    }

    const result = await getBackupDownloadArtifact({
      backupId: id,
      actor: { id: auth.auth.user.id, role: auth.auth.user.role },
      ipAddress: getClientIp(req),
    });

    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return streamTextResponse(result.jsonStr, 'application/json; charset=utf-8', {
      disposition: 'attachment',
      filename: result.filename,
      cacheControl: 'no-store',
      extraHeaders: {
        'X-Backup-SHA256': result.checksumSha256,
      },
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/owner/backups/[id]/download error:', error, {
      fallbackMessage: 'Failed to download backup artifact',
    });
  }
}
