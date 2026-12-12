import type { NextRequest } from 'next/server';
import { cancelPurchaseSchema } from '@velacore/server/lib/validations/inventory.ts';
import { cancelPurchase } from '@velacore/server/services/purchase.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parsePositiveIntId,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'purchases:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid purchase ID');
    }

    const parsed = await parseJsonWithSchema(req, cancelPurchaseSchema, {
      allowEmpty: true,
      fallbackMessage: 'Invalid cancel payload',
    });
    if (!parsed.ok) return parsed.response;

    const result = await cancelPurchase(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      id,
      parsed.data.reason,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({ success: true, purchase: result.purchase });
  } catch (error) {
    return handleApiError('Next.js POST /api/purchases/[id]/cancel error:', error, {
      fallbackMessage: 'Failed to cancel stock purchase',
    });
  }
}
