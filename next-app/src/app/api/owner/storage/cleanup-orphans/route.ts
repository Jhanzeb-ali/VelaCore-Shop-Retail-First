import type { NextRequest } from 'next/server';
import { cleanupOrphanedAssets } from '@velacore/server/services/image.service.ts';
import {
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 45;

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'settings:manage',
    });
    if (!auth.ok) return auth.response;

    const result = await cleanupOrphanedAssets(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      getClientIp(req)
    );
    return jsonOk({
      success: true,
      ...result,
    });
  } catch (error) {
    return handleApiError('Next.js POST /api/owner/storage/cleanup-orphans error:', error, {
      fallbackMessage: 'Failed to clean up orphaned assets',
    });
  }
}
