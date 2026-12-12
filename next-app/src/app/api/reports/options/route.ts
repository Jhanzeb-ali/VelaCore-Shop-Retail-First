import type { NextRequest } from 'next/server';
import { getReportFilterOptions } from '@velacore/server/services/report.service.ts';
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

    const options = await getReportFilterOptions();
    return jsonOk({ success: true, ...options });
  } catch (error) {
    return handleApiError('Next.js GET /api/reports/options error:', error, {
      fallbackMessage: 'Failed to load report filter options',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
