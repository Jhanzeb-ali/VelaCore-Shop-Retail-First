import type { NextRequest } from 'next/server';
import { getBatchAndInventoryReports } from '@velacore/server/services/batch.service.ts';
import { authenticateRequest, handleApiError, jsonOk } from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'inventory:manage',
    });
    if (!auth.ok) return auth.response;

    const report = await getBatchAndInventoryReports();
    return jsonOk({ success: true, ...report });
  } catch (error) {
    return handleApiError('Next.js GET /api/inventory/reports/batches error:', error, {
      fallbackMessage: 'Failed to load batch inventory reports',
    });
  }
}
