import type { NextRequest } from 'next/server';
import { getAccountingBackfillMaintenanceStatus } from '@velacore/server/services/accounting.service.ts';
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
      permission: 'accounting:manage',
    });
    if (!auth.ok) return auth.response;

    const status = await getAccountingBackfillMaintenanceStatus();
    return jsonOk({ success: true, ...status });
  } catch (error) {
    return handleApiError('Next.js GET /api/accounting/maintenance/status error:', error, {
      fallbackMessage: 'Failed to load accounting maintenance status',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
