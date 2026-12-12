import type { NextRequest } from 'next/server';
import { listMovementsQuerySchema } from '@velacore/server/lib/validations/inventory.ts';
import { listInventoryMovements } from '@velacore/server/services/inventory.service.ts';
import {
  apiError,
  authenticateRequest,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
  parseQueryWithSchema,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ productId: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'inventory:manage',
    });
    if (!auth.ok) return auth.response;

    const { productId: rawId } = await params;
    const productId = parsePositiveIntId(rawId);
    if (!productId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid product ID');
    }

    const parsed = parseQueryWithSchema(req, listMovementsQuerySchema, {
      extra: { productId },
      fallbackMessage: 'Invalid query',
    });
    if (!parsed.ok) return parsed.response;

    const result = await listInventoryMovements(parsed.data);
    return jsonOk({
      success: true,
      movements: result.movements,
      pagination: result.pagination,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/inventory/[productId]/movements error:', error, {
      fallbackMessage: 'Failed to load product movements',
    });
  }
}
