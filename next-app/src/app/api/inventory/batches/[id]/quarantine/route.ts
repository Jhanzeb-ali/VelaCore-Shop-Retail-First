import type { NextRequest } from 'next/server';
import { quarantineBatchSchema } from '@velacore/server/lib/validations/inventory.ts';
import { quarantineBatch } from '@velacore/server/services/batch.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parsePositiveIntId,
  resolveRouteShopScope,
} from '../../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'inventory:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const batchId = parsePositiveIntId(rawId);
    if (!batchId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid batch ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = await parseJsonWithSchema(req, quarantineBatchSchema, {
      allowEmpty: true,
      fallbackMessage: 'Invalid quarantine payload',
    });
    if (!parsed.ok) return parsed.response;

    const result = await quarantineBatch(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
      batchId,
      {
        ...parsed.data,
        idempotencyKey:
          parsed.data.idempotencyKey || req.headers.get('idempotency-key') || undefined,
      },
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({ success: true, ...result }, result.status);
  } catch (error) {
    return handleApiError('Next.js POST /api/inventory/batches/[id]/quarantine error:', error, {
      fallbackMessage: 'Failed to quarantine batch',
    });
  }
}
