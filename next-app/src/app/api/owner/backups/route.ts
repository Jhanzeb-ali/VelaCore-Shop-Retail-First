import type { NextRequest } from 'next/server';
import { createBackupSchema } from '@velacore/server/lib/validations/settings.ts';
import {
  createPersistentBackup,
  listBackupsAndRestoreLogs,
} from '@velacore/server/services/backup.service.ts';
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
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'backups:export',
    });
    if (!auth.ok) return auth.response;

    const result = await listBackupsAndRestoreLogs();
    return jsonOk({
      success: true,
      ...result,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/owner/backups error:', error, {
      fallbackMessage: 'Failed to load database backups',
    });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'backups:export',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, createBackupSchema, {
      allowEmpty: true,
      fallbackMessage: 'Invalid backup request',
    });
    if (!parsed.ok) return parsed.response;

    const result = await createPersistentBackup({
      actorId: auth.auth.user.id,
      actorRole: auth.auth.user.role,
      actorUsername: auth.auth.user.username,
      backupType: parsed.data.backupType,
      ipAddress: getClientIp(req),
    });

    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk(
      {
        success: true,
        backup: result.backup,
      },
      result.status
    );
  } catch (error) {
    return handleApiError('Next.js POST /api/owner/backups error:', error, {
      fallbackMessage: 'Failed to create persistent backup',
    });
  }
}
