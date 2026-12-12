import type { NextRequest } from 'next/server';
import { cleanupExpiredBackups } from '@velacore/server/services/backup.service.ts';
import {
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 45;

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'backups:export',
    });
    if (!auth.ok) return auth.response;

    const result = await cleanupExpiredBackups({
      actorId: auth.auth.user.id,
      actorRole: auth.auth.user.role,
      ipAddress: getClientIp(req),
    });
    return jsonOk({
      success: true,
      ...result,
    });
  } catch (error) {
    return handleApiError('Next.js POST /api/owner/backups/cleanup-expired error:', error, {
      fallbackMessage: 'Failed to run backup retention cleanup',
    });
  }
}
