import type { NextRequest } from 'next/server';
import { listBatchesQuerySchema } from '@velacore/server/lib/validations/inventory.ts';
import { listBatches } from '@velacore/server/services/batch.service.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
  parseQueryWithSchema,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'inventory:manage',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = parseQueryWithSchema(req, listBatchesQuerySchema, {
      fallbackMessage: 'Invalid batch query',
    });
    if (!parsed.ok) return parsed.response;

    const result = await listBatches({
      ...parsed.data,
      role: auth.auth.user.role,
      shopId: scope.mode === 'single' ? scope.shopId : null,
      shopIds: scope.mode === 'all' ? scope.shopIds : null,
    });
    return jsonOk({ success: true, ...result });
  } catch (error) {
    return handleApiError('Next.js GET /api/inventory/batches error:', error, {
      fallbackMessage: 'Failed to load inventory batches',
    });
  }
}
