import type { NextRequest } from 'next/server';
import { updatePurchaseSchema } from '@velacore/server/lib/validations/inventory.ts';
import {
  deleteDraftPurchaseSafe,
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
  parseRawJson,
  requireOwnerActionReauth,
  resolveRouteShopScope,
  toShopScopedActor,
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
      permission: 'purchases:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid purchase ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const detail = await getPurchaseById(
      id,
      scope.mode === 'single' ? scope.shopId : null,
      toShopScopedActor(auth.auth)
    );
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
      permission: 'purchases:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid purchase ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = await parseJsonWithSchema(req, updatePurchaseSchema, {
      fallbackMessage: 'Invalid purchase update',
    });
    if (!parsed.ok) return parsed.response;

    const result = await updateDraftPurchase(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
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

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'records:delete',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid purchase ID');
    }

    const rawRes = await parseRawJson(req, { allowEmpty: true });
    if (!rawRes.ok) return rawRes.response;

    const reauth = await requireOwnerActionReauth(req, auth.auth, {
      actionType: 'delete',
      entityType: 'stock_purchase',
      entityId: id,
      body: (rawRes.data && typeof rawRes.data === 'object' ? rawRes.data : null) as Record<
        string,
        unknown
      > | null,
    });
    if (!reauth.ok) return reauth.response;

    const res = await deleteDraftPurchaseSafe(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      id,
      getClientIp(req)
    );
    if (!res.ok) {
      return apiError(res.status, res.code, res.error);
    }

    return jsonOk({ success: true, message: 'Draft purchase deleted successfully' });
  } catch (error) {
    return handleApiError('Next.js DELETE /api/purchases/[id] error:', error, {
      fallbackMessage: 'Failed to delete stock purchase',
    });
  }
}
