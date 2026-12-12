import type { NextRequest } from 'next/server';
import { verifyBackupById } from '@velacore/server/services/backup.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
} from '../../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 45;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'backups:export',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid backup ID');
    }

    const result = await verifyBackupById({
      backupId: id,
      actor: { id: auth.auth.user.id, role: auth.auth.user.role },
      ipAddress: getClientIp(req),
    });

    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({
      success: true,
      backup: result.backup,
      verificationDetails: result.verificationDetails,
    });
  } catch (error) {
    return handleApiError('Next.js POST /api/owner/backups/[id]/verify error:', error, {
      fallbackMessage: 'Failed to verify backup',
    });
  }
}
