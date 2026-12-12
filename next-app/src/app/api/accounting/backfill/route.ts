import type { NextRequest } from 'next/server';
import { executeControlledAccountingBackfill } from '@velacore/server/services/accounting.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
} from '../../../../lib/api/index.ts';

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

    const result = await executeControlledAccountingBackfill({
      triggeredBy: 'manual',
      actor: { id: auth.auth.user.id, role: auth.auth.user.role },
      ipAddress: getClientIp(req),
      dryRun: false,
    });
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk({
      success: true,
      createdEntries: result.createdEntries,
      runKey: 'runKey' in result ? result.runKey : undefined,
      missingPostingsBefore: result.missingPostingsBefore,
      missingPostingsAfter: result.missingPostingsAfter,
      durationMs: result.durationMs,
      health: result.health,
    });
  } catch (error) {
    return handleApiError('Next.js POST /api/accounting/backfill error:', error, {
      fallbackMessage: 'Failed to reconcile accounting ledger',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
