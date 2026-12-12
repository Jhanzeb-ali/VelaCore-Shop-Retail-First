import type { NextRequest } from 'next/server';
import {
  createPurchaseSchema,
  listPurchasesQuerySchema,
} from '@velacore/server/lib/validations/inventory.ts';
import {
  createPurchase,
  listPurchases,
} from '@velacore/server/services/purchase.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parseQueryWithSchema,
} from '../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'purchases:manage',
    });
    if (!auth.ok) return auth.response;

    const parsed = parseQueryWithSchema(req, listPurchasesQuerySchema, {
      fallbackMessage: 'Invalid query',
    });
    if (!parsed.ok) return parsed.response;

    const result = await listPurchases(parsed.data);
    return jsonOk({
      success: true,
      purchases: result.purchases,
      pagination: result.pagination,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/purchases error:', error, {
      fallbackMessage: 'Failed to load stock purchases',
    });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'purchases:manage',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, createPurchaseSchema, {
      fallbackMessage: 'Invalid stock purchase',
    });
    if (!parsed.ok) return parsed.response;

    const result = await createPurchase(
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
        purchase: result.purchase,
        deduplicated: result.deduplicated,
      },
      result.status
    );
  } catch (error) {
    return handleApiError('Next.js POST /api/purchases error:', error, {
      fallbackMessage: 'Failed to create stock purchase',
    });
  }
}
