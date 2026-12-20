import type { NextRequest } from 'next/server';
import { updateCustomerSchema } from '@velacore/server/lib/validations/sales.ts';
import {
  deleteCustomerSafe,
  getCustomerProfile,
  updateCustomerRecord,
} from '@velacore/server/services/customer.service.ts';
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
      permission: 'customers:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid customer ID', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const scope = await resolveRouteShopScope(req, auth.auth);

    const profile = await getCustomerProfile(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
        ipAddress: auth.auth.ipAddress ?? null,
      },
      id
    );
    if (!profile) {
      return apiError(404, 'NOT_FOUND', 'Customer not found', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    return jsonOk({ success: true, ...profile });
  } catch (error) {
    return handleApiError('Next.js GET /api/customers/[id] error:', error, {
      fallbackMessage: 'Failed to load customer profile',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'customers:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid customer ID', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = await parseJsonWithSchema(req, updateCustomerSchema, {
      fallbackMessage: 'Invalid customer update',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
    if (!parsed.ok) return parsed.response;

    const result = await updateCustomerRecord(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
        ipAddress: auth.auth.ipAddress ?? null,
      },
      id,
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk({ success: true, customer: result.customer });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/customers/[id] error:', error, {
      fallbackMessage: 'Failed to update customer',
      style: 'legacy',
      omitCodeInLegacy: true,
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
      return apiError(400, 'VALIDATION_ERROR', 'Invalid customer ID', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const rawRes = await parseRawJson(req, {
      allowEmpty: true,
      style: 'legacy',
      omitCodeInLegacy: true,
    });
    if (!rawRes.ok) return rawRes.response;

    const reauth = await requireOwnerActionReauth(req, auth.auth, {
      actionType: 'delete',
      entityType: 'customer',
      entityId: id,
      body: (rawRes.data && typeof rawRes.data === 'object' ? rawRes.data : null) as Record<
        string,
        unknown
      > | null,
    });
    if (!reauth.ok) return reauth.response;

    const res = await deleteCustomerSafe(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      id,
      getClientIp(req)
    );
    if (!res.ok) {
      return apiError(res.status, res.code, res.error, 'legacy');
    }

    return jsonOk({ success: true, message: 'Customer deleted successfully' });
  } catch (error) {
    return handleApiError('Next.js DELETE /api/customers/[id] error:', error, {
      fallbackMessage: 'Failed to delete customer',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
