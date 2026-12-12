import type { NextRequest } from 'next/server';
import { executeControlledAccountingBackfill } from '@velacore/server/services/accounting.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseRawJson,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'accounting:manage',
    });
    if (!auth.ok) return auth.response;

    const raw = await parseRawJson(req, {
      allowEmpty: true,
      style: 'legacy',
      omitCodeInLegacy: true,
    });
    if (!raw.ok) return raw.response;

    const body = (raw.data && typeof raw.data === 'object' ? raw.data : {}) as {
      dryRun?: unknown;
    };
    const dryRun = Boolean(body.dryRun);

    const result = await executeControlledAccountingBackfill({
      triggeredBy: 'manual',
      actor: { id: auth.auth.user.id, role: auth.auth.user.role },
      ipAddress: getClientIp(req),
      dryRun,
    });
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk({
      success: true,
      ...result,
    });
  } catch (error) {
    return handleApiError('Next.js POST /api/accounting/maintenance/backfill error:', error, {
      fallbackMessage: 'Failed to execute accounting maintenance backfill',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
