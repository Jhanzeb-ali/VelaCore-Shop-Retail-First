import type { NextRequest } from 'next/server';
import { getInventorySummary } from '@velacore/server/services/inventory.service.ts';
import { authenticateRequest, handleApiError, jsonOk } from '../../../../lib/api/index.ts';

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

    const data = await getInventorySummary();
    return jsonOk({ success: true, ...data });
  } catch (error) {
    return handleApiError('Next.js GET /api/inventory/summary error:', error, {
      fallbackMessage: 'Failed to load inventory overview',
    });
  }
}
