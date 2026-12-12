import type { NextRequest } from 'next/server';
import { listExpiryQuerySchema } from '@velacore/server/lib/validations/inventory.ts';
import { getExpirySummaryAndList } from '@velacore/server/services/batch.service.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
  parseQueryWithSchema,
} from '../../../../lib/api/index.ts';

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

    const parsed = parseQueryWithSchema(req, listExpiryQuerySchema, {
      fallbackMessage: 'Invalid expiry query',
    });
    if (!parsed.ok) return parsed.response;

    const result = await getExpirySummaryAndList(parsed.data);
    return jsonOk({ success: true, ...result });
  } catch (error) {
    return handleApiError('Next.js GET /api/inventory/expiry error:', error, {
      fallbackMessage: 'Failed to load expiry data',
    });
  }
}
