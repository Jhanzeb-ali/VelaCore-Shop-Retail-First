import type { NextRequest } from 'next/server';
import { z } from 'zod';
import {
  deleteShopSafe,
  getShopById,
  updateShop,
  updateShopStatus,
} from '@velacore/server/services/shop.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
  parseRawJson,
  requireOwnerActionReauth,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const patchShopSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  city: z.string().trim().max(80).optional().nullable(),
  area: z.string().trim().max(120).optional().nullable(),
  address: z.string().trim().min(2).max(250).optional(),
  phone: z.string().trim().max(40).optional().nullable(),
  email: z.string().trim().email('Valid email is required').toLowerCase().optional().nullable().or(z.literal('')),
  notes: z.string().trim().max(500).optional().nullable(),
  status: z.enum(['active', 'inactive', 'archived']).optional(),
  ownerActionToken: z.string().optional(),
});

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'shops:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid shop ID');
    }

    const shop = await getShopById(id);
    if (!shop) {
      return apiError(404, 'SHOP_NOT_FOUND', 'Shop not found');
    }

    return jsonOk({ success: true, data: { shop }, shop });
  } catch (error) {
    return handleApiError('Next.js GET /api/owner/shops/[id] error:', error, {
      fallbackMessage: 'Failed to load shop details',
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
      permission: 'shops:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid shop ID');
    }

    const rawRes = await parseRawJson(req);
    if (!rawRes.ok) return rawRes.response;

    const parsed = patchShopSchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid shop update payload'
      );
    }

    const data = parsed.data;
    const ipAddress = getClientIp(req);
    const actor = { id: auth.auth.user.id, role: auth.auth.user.role };

    if (data.status === 'inactive' || data.status === 'archived') {
      const reauth = await requireOwnerActionReauth(req, auth.auth, {
        actionType: data.status === 'archived' ? 'archive' : 'shop_manage',
        entityType: 'shop',
        entityId: id,
        shopId: id,
        body: rawRes.data as Record<string, unknown>,
      });
      if (!reauth.ok) return reauth.response;
    }

    let latestShop = null;
    const hasFieldUpdates =
      data.name !== undefined ||
      data.city !== undefined ||
      data.area !== undefined ||
      data.address !== undefined ||
      data.phone !== undefined ||
      data.email !== undefined ||
      data.notes !== undefined;

    if (hasFieldUpdates) {
      const res = await updateShop(
        actor,
        id,
        {
          name: data.name,
          city: data.city,
          area: data.area,
          address: data.address,
          phone: data.phone,
          email: data.email === '' ? null : data.email,
          notes: data.notes,
        },
        ipAddress
      );
      if (!res.ok) {
        return apiError(res.status, res.code, res.error);
      }
      latestShop = res.shop;
    }

    if (data.status !== undefined) {
      const statusRes = await updateShopStatus(actor, id, data.status, ipAddress);
      if (!statusRes.ok) {
        return apiError(statusRes.status, statusRes.code, statusRes.error);
      }
      latestShop = statusRes.shop;
    }

    if (!latestShop) {
      const current = await getShopById(id);
      if (!current) {
        return apiError(404, 'SHOP_NOT_FOUND', 'Shop not found');
      }
      latestShop = current;
    }

    return jsonOk({
      success: true,
      data: { shop: latestShop },
      shop: latestShop,
      message: 'Shop updated successfully',
    });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/owner/shops/[id] error:', error, {
      fallbackMessage: 'Failed to update shop',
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
      permission: 'shops:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid shop ID');
    }

    const rawRes = await parseRawJson(req, { allowEmpty: true });
    if (!rawRes.ok) return rawRes.response;

    const reauth = await requireOwnerActionReauth(req, auth.auth, {
      actionType: 'delete',
      entityType: 'shop',
      entityId: id,
      shopId: id,
      body: (rawRes.data && typeof rawRes.data === 'object' ? rawRes.data : null) as Record<
        string,
        unknown
      > | null,
    });
    if (!reauth.ok) return reauth.response;

    const res = await deleteShopSafe(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      id,
      getClientIp(req)
    );
    if (!res.ok) {
      return apiError(res.status, res.code, res.error);
    }

    return jsonOk({
      success: true,
      message: 'Shop deleted successfully',
    });
  } catch (error) {
    return handleApiError('Next.js DELETE /api/owner/shops/[id] error:', error, {
      fallbackMessage: 'Failed to delete shop',
    });
  }
}
