import type { NextRequest } from 'next/server';
import { restoreBackupSchema } from '@velacore/server/lib/validations/settings.ts';
import { executeBackupRestoreWorkflow } from '@velacore/server/services/backup.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
  parseRawJson,
  requireOwnerActionReauth,
} from '../../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'backups:restore',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid backup ID');
    }

    const rawRes = await parseRawJson(req, { allowEmpty: true });
    if (!rawRes.ok) return rawRes.response;

    const parsed = restoreBackupSchema.safeParse(rawRes.data ?? {});
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid restore request'
      );
    }

    const reauth = await requireOwnerActionReauth(req, auth.auth, {
      actionType: 'security_action',
      entityType: 'database_backup',
      entityId: id,
      body: (rawRes.data && typeof rawRes.data === 'object' ? rawRes.data : null) as Record<
        string,
        unknown
      > | null,
    });
    if (!reauth.ok) return reauth.response;

    const result = await executeBackupRestoreWorkflow({
      backupId: id,
      mode: parsed.data.mode,
      confirmationPhrase: parsed.data.confirmationPhrase,
      actor: { id: auth.auth.user.id, role: auth.auth.user.role },
      ipAddress: getClientIp(req),
    });

    if (!result.ok) {
      return jsonOk(
        {
          success: false,
          error: { code: result.code, message: result.error },
          message: result.error,
          restoreLog: 'restoreLog' in result ? result.restoreLog : undefined,
        },
        result.status
      );
    }

    return jsonOk({
      success: true,
      restoreLog: result.restoreLog,
      summary: result.summary,
    });
  } catch (error) {
    return handleApiError('Next.js POST /api/owner/backups/[id]/restore error:', error, {
      fallbackMessage: 'Failed to execute backup restore workflow',
    });
  }
}
