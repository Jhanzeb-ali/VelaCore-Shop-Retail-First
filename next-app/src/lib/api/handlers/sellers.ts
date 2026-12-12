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
    const sellers = await listSellersWithStats(q);
    return jsonOk({ success: true, data: { sellers }, sellers });
  } catch (error) {
    return handleApiError('Next.js list sellers error:', error, {
      fallbackMessage: 'Failed to load seller accounts',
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
      fallbackMessage: 'Invalid seller data',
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
        message: 'Seller account created',
      },
      201
    );
  } catch (error) {
    return handleApiError('Next.js create seller error:', error, {
      fallbackMessage: 'Failed to create seller account',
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
      return apiError(400, 'VALIDATION_ERROR', 'Invalid seller ID');
    }

    const seller = await getSellerDetail(id);
    if (!seller) {
      return apiError(404, 'NOT_FOUND', 'Seller account not found');
    }

    return jsonOk({ success: true, data: { seller }, seller });
  } catch (error) {
    return handleApiError('Next.js get seller error:', error, {
      fallbackMessage: 'Failed to load seller details',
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
      return apiError(400, 'VALIDATION_ERROR', 'Invalid seller ID');
    }

    const parsed = await parseJsonWithSchema(req, updateSellerSchema, {
      fallbackMessage: 'Invalid seller update',
    });
    if (!parsed.ok) return parsed.response;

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
      message: 'Seller account updated',
    });
  } catch (error) {
    return handleApiError('Next.js update seller error:', error, {
      fallbackMessage: 'Failed to update seller account',
    });
  }
}
