import type { NextRequest } from 'next/server';
import { listScheduledJobRuns } from '@velacore/server/services/automation.service.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'automation:run',
    });
    if (!auth.ok) return auth.response;

    const rawLimit = req.nextUrl.searchParams.get('limit');
    const limit = rawLimit ? Number(rawLimit) : 30;
    const result = await listScheduledJobRuns(Number.isFinite(limit) ? limit : 30);
    return jsonOk({
      success: true,
      ...result,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/owner/automation/jobs error:', error, {
      fallbackMessage: 'Failed to load scheduled job history',
    });
  }
}
