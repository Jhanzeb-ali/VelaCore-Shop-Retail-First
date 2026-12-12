import type { NextRequest } from 'next/server';
import { getStorageStatusSummary } from '@velacore/server/services/image.service.ts';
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

    const summary = await getStorageStatusSummary();
    return jsonOk({
      success: true,
      ...summary,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/owner/storage-status error:', error, {
      fallbackMessage: 'Failed to load storage status',
    });
  }
}
