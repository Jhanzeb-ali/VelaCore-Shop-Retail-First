import type { NextRequest } from 'next/server';
import {
  createSellerSchema,
  updateSellerSchema,
} from '@velacore/server/lib/validations/auth.ts';
import {
  createSellerAccount,
  getSellerDetail,
  listSellersWithStats,
  updateSellerAccount,
} from '@velacore/server/services/seller.service.ts';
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
} from '../index.ts';

export async function handleListSellersGet(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'sellers:manage',
    });
    if (!auth.ok) return auth.response;

    const q = req.nextUrl.searchParams.get('q') ?? undefined;
    const rawShopId = req.nextUrl.searchParams.get('shopId');
    const shopId =
      rawShopId && rawShopId.toLowerCase() !== 'all' ? parsePositiveIntId(rawShopId) : null;
    const includeArchived = req.nextUrl.searchParams.get('includeArchived') === 'true';

    const sellers = await listSellersWithStats({
      searchQuery: q,
      shopId,
      includeArchived,
    });
    return jsonOk({ success: true, data: { sellers }, sellers });
  } catch (error) {
    return handleApiError('Next.js list sellers error:', error, {
      fallbackMessage: 'Failed to load shopkeeper accounts',
    });
  }
}

export async function handleCreateSellerPost(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'sellers:manage',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, createSellerSchema, {
      fallbackMessage: 'Invalid shopkeeper data',
    });
    if (!parsed.ok) return parsed.response;

    const result = await createSellerAccount(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk(
      {
        success: true,
        data: { seller: result.seller },
        seller: result.seller,
        message: 'Shopkeeper account created',
      },
      201
    );
  } catch (error) {
    return handleApiError('Next.js create seller error:', error, {
      fallbackMessage: 'Failed to create shopkeeper account',
    });
  }
}

export async function handleGetSellerByIdGet(req: NextRequest, rawId: string) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'sellers:manage',
    });
    if (!auth.ok) return auth.response;

    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid shopkeeper ID');
    }

    const seller = await getSellerDetail(id);
    if (!seller) {
      return apiError(404, 'NOT_FOUND', 'Shopkeeper account not found');
    }

    return jsonOk({ success: true, data: { seller }, seller });
  } catch (error) {
    return handleApiError('Next.js get seller error:', error, {
      fallbackMessage: 'Failed to load shopkeeper details',
    });
  }
}

export async function handleUpdateSellerPatch(req: NextRequest, rawId: string) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'sellers:manage',
    });
    if (!auth.ok) return auth.response;

    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid shopkeeper ID');
    }

    const rawRes = await parseRawJson(req);
    if (!rawRes.ok) return rawRes.response;

    const parsed = updateSellerSchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid shopkeeper update'
      );
    }

    const sensitiveChange =
      parsed.data.isActive === false ||
      parsed.data.isArchived === true ||
      Boolean(parsed.data.newPassword);

    if (sensitiveChange) {
      const reauth = await requireOwnerActionReauth(req, auth.auth, {
        actionType: parsed.data.isArchived ? 'archive' : 'user_manage',
        entityType: 'user',
        entityId: id,
        body: rawRes.data as Record<string, unknown>,
      });
      if (!reauth.ok) return reauth.response;
    }

    const result = await updateSellerAccount(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      id,
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({
      success: true,
      data: { seller: result.seller },
      seller: result.seller,
      message: 'Shopkeeper account updated',
    });
  } catch (error) {
    return handleApiError('Next.js update seller error:', error, {
      fallbackMessage: 'Failed to update shopkeeper account',
    });
  }
}
