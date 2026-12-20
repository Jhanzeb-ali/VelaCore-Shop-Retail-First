import type { NextRequest } from 'next/server';
import { updateSupplierSchema } from '@velacore/server/lib/validations/inventory.ts';
import {
  deleteSupplierSafe,
  getSupplierById,
  updateSupplier,
} from '@velacore/server/services/supplier.service.ts';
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
      return apiError(400, 'VALIDATION_ERROR', 'Invalid supplier ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const detail = await getSupplierById(
      id,
      scope.mode === 'single' ? scope.shopId : null,
      toShopScopedActor(auth.auth)
    );
    if (!detail) {
      return apiError(404, 'NOT_FOUND', 'Supplier not found');
    }

    return jsonOk({ success: true, ...detail });
  } catch (error) {
    return handleApiError('Next.js GET /api/suppliers/[id] error:', error, {
      fallbackMessage: 'Failed to load supplier',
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
      return apiError(400, 'VALIDATION_ERROR', 'Invalid supplier ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = await parseJsonWithSchema(req, updateSupplierSchema, {
      fallbackMessage: 'Invalid supplier update',
    });
    if (!parsed.ok) return parsed.response;

    const result = await updateSupplier(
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

    return jsonOk({ success: true, supplier: result.supplier });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/suppliers/[id] error:', error, {
      fallbackMessage: 'Failed to update supplier',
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
      return apiError(400, 'VALIDATION_ERROR', 'Invalid supplier ID');
    }

    const rawRes = await parseRawJson(req, { allowEmpty: true });
    if (!rawRes.ok) return rawRes.response;

    const reauth = await requireOwnerActionReauth(req, auth.auth, {
      actionType: 'delete',
      entityType: 'supplier',
      entityId: id,
      body: (rawRes.data && typeof rawRes.data === 'object' ? rawRes.data : null) as Record<
        string,
        unknown
      > | null,
    });
    if (!reauth.ok) return reauth.response;

    const res = await deleteSupplierSafe(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      id,
      getClientIp(req)
    );
    if (!res.ok) {
      return apiError(res.status, res.code, res.error);
    }

    return jsonOk({ success: true, message: 'Supplier deleted successfully' });
  } catch (error) {
    return handleApiError('Next.js DELETE /api/suppliers/[id] error:', error, {
      fallbackMessage: 'Failed to delete supplier',
    });
  }
}
