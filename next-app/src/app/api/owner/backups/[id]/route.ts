import type { NextRequest } from 'next/server';
import { deleteBackupById } from '@velacore/server/services/backup.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
  requireOwnerActionReauth,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(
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

    const reauth = await requireOwnerActionReauth(req, auth.auth, {
      actionType: 'delete',
      entityType: 'database_backup',
      entityId: id,
    });
    if (!reauth.ok) return reauth.response;

    const result = await deleteBackupById({
      backupId: id,
      actor: { id: auth.auth.user.id, role: auth.auth.user.role },
      ipAddress: getClientIp(req),
    });

    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({
      success: true,
      alreadyDeleted: result.alreadyDeleted,
      backup: result.backup,
    });
  } catch (error) {
    return handleApiError('Next.js DELETE /api/owner/backups/[id] error:', error, {
      fallbackMessage: 'Failed to delete backup',
    });
  }
}
