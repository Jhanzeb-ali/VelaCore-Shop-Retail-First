import type { NextRequest } from 'next/server';
import { restoreBackupSchema } from '@velacore/server/lib/validations/settings.ts';
import { executeBackupRestoreWorkflow } from '@velacore/server/services/backup.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parsePositiveIntId,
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

    const parsed = await parseJsonWithSchema(req, restoreBackupSchema, {
      allowEmpty: true,
      fallbackMessage: 'Invalid restore request',
    });
    if (!parsed.ok) return parsed.response;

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
