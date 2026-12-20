import type { NextRequest } from 'next/server';
import { completeStockCountSchema } from '@velacore/server/lib/validations/inventory.ts';
import { completeStockCount } from '@velacore/server/services/stock-count.service.ts';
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
    const countId = parsePositiveIntId(rawId);
    if (!countId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid stock count ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = await parseJsonWithSchema(req, completeStockCountSchema, {
      allowEmpty: true,
      fallbackMessage: 'Invalid completion options',
    });
    if (!parsed.ok) return parsed.response;

    const result = await completeStockCount(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
      countId,
      {
        ...parsed.data,
        idempotencyKey:
          parsed.data.idempotencyKey || req.headers.get('idempotency-key') || undefined,
      },
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'structured', {
        extra:
          'staleItems' in result && result.staleItems
            ? { staleItems: result.staleItems }
            : undefined,
      });
    }

    return jsonOk({ success: true, ...result }, result.status);
  } catch (error) {
    return handleApiError('Next.js POST /api/inventory/stock-counts/[id]/complete error:', error, {
      fallbackMessage: 'Failed to complete stock count',
    });
  }
}
