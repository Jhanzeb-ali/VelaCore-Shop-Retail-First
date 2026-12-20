import type { NextRequest } from 'next/server';
import { posCatalogQuerySchema } from '@velacore/server/lib/validations/sales.ts';
import { getPosCatalog } from '@velacore/server/services/sales.service.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
  parseQueryWithSchema,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'pos:sell',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = parseQueryWithSchema(req, posCatalogQuerySchema, {
      style: 'orders',
      fallbackMessage: 'Invalid POS query',
    });
    if (!parsed.ok) return parsed.response;

    const products = await getPosCatalog({
      q: parsed.data.q,
      categoryId: parsed.data.categoryId,
      inStockOnly: parsed.data.inStockOnly,
      shopId: scope.mode === 'single' ? scope.shopId : null,
      shopIds: scope.mode === 'all' ? scope.shopIds : null,
    });
    return jsonOk({ success: true, products });
  } catch (error) {
    return handleApiError('Next.js GET /api/pos/products error:', error, {
      style: 'orders',
      fallbackMessage: 'Failed to load POS catalog',
    });
  }
}
