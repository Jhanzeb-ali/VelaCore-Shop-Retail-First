import type { NextRequest } from 'next/server';
import { getBatchDetail } from '@velacore/server/services/batch.service.ts';
import {
  apiError,
  authenticateRequest,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'inventory:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const batchId = parsePositiveIntId(rawId);
    if (!batchId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid batch ID');
    }

    const detail = await getBatchDetail(batchId, 'owner');
    if (!detail) {
      return apiError(404, 'NOT_FOUND', 'Batch not found');
    }

    return jsonOk({ success: true, ...detail });
  } catch (error) {
    return handleApiError('Next.js GET /api/inventory/batches/[id] error:', error, {
      fallbackMessage: 'Failed to load batch detail',
    });
  }
}
