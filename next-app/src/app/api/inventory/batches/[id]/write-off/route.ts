import type { NextRequest } from 'next/server';
import { writeOffBatchSchema } from '@velacore/server/lib/validations/inventory.ts';
import { writeOffBatch } from '@velacore/server/services/batch.service.ts';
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

    const parsed = await parseJsonWithSchema(req, writeOffBatchSchema, {
      allowEmpty: true,
      fallbackMessage: 'Invalid write-off payload',
    });
    if (!parsed.ok) return parsed.response;

    const result = await writeOffBatch(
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

    if (auth.auth.user.role !== 'owner') {
      const { totalCostPaisa: _hiddenTotalCost, movement, ...rest } = result as Record<string, unknown>;
      void _hiddenTotalCost;
      const safeMovement =
        movement && typeof movement === 'object'
          ? (() => {
              const {
                unitCostSnapshotPaisa: _u,
                totalCostPaisa: _t,
                ...mRest
              } = movement as Record<string, unknown>;
              void _u;
              void _t;
              return mRest;
            })()
          : movement;
      return jsonOk({ success: true, ...rest, movement: safeMovement }, result.status);
    }

    return jsonOk({ success: true, ...result }, result.status);
  } catch (error) {
    return handleApiError('Next.js POST /api/inventory/batches/[id]/write-off error:', error, {
      fallbackMessage: 'Failed to write off batch',
    });
  }
}
