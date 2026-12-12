import type { NextRequest } from 'next/server';
import { getTaxReportStatus } from '@velacore/server/services/report.service.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
    });
    if (!auth.ok) return auth.response;

    return jsonOk(getTaxReportStatus() as unknown as Record<string, unknown>);
  } catch (error) {
    return handleApiError('Next.js GET /api/reports/tax-status error:', error, {
      fallbackMessage: 'Failed to load tax availability status',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
