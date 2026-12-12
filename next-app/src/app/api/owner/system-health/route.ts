import type { NextRequest } from 'next/server';
import { getSystemHealthOverview } from '@velacore/server/services/system-health.service.ts';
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
      permission: 'settings:manage',
    });
    if (!auth.ok) return auth.response;

    const health = await getSystemHealthOverview();
    return jsonOk({
      success: true,
      ...health,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/owner/system-health error:', error, {
      fallbackMessage: 'Failed to load system health overview',
    });
  }
}
