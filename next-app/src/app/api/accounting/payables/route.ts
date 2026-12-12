import type { NextRequest } from 'next/server';
import { getSupplierPayablesReport } from '@velacore/server/services/accounting.service.ts';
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
      permission: 'accounting:manage',
    });
    if (!auth.ok) return auth.response;

    const data = await getSupplierPayablesReport();
    return jsonOk({ success: true, ...data });
  } catch (error) {
    return handleApiError('Next.js GET /api/accounting/payables error:', error, {
      fallbackMessage: 'Failed to load supplier payables',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
