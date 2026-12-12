import type { NextRequest } from 'next/server';
import { updatePurchaseSchema } from '@velacore/server/lib/validations/inventory.ts';
import {
  getPurchaseById,
  updateDraftPurchase,
} from '@velacore/server/services/purchase.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parsePositiveIntId,
} from '../../../../lib/api/index.ts';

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
      permission: 'purchases:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid purchase ID');
    }

    const detail = await getPurchaseById(id);
    if (!detail) {
      return apiError(404, 'NOT_FOUND', 'Purchase not found');
    }

    return jsonOk({ success: true, ...detail });
  } catch (error) {
    return handleApiError('Next.js GET /api/purchases/[id] error:', error, {
      fallbackMessage: 'Failed to load purchase details',
    });
  }
}

export async function PATCH(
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

    const parsed = await parseJsonWithSchema(req, updatePurchaseSchema, {
      fallbackMessage: 'Invalid purchase update',
    });
    if (!parsed.ok) return parsed.response;

    const result = await updateDraftPurchase(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      id,
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({ success: true, purchase: result.purchase });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/purchases/[id] error:', error, {
      fallbackMessage: 'Failed to update stock purchase',
    });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'purchases:manage',
    });
    if (!auth.ok) return auth.response;

    return apiError(
      405,
      'CANCEL_ONLY',
      'Permanent deletion of purchases is disabled. Cancel draft purchases instead.'
    );
  } catch (error) {
    return handleApiError('Next.js DELETE /api/purchases/[id] error:', error, {
      fallbackMessage: 'Failed to delete stock purchase',
    });
  }
}
