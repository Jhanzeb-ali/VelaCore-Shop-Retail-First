import type { NextRequest } from 'next/server';
import { getPosCategories } from '@velacore/server/services/sales.service.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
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
    const categories = await getPosCategories({
      shopId: scope.mode === 'single' ? scope.shopId : null,
      shopIds: scope.mode === 'all' ? scope.shopIds : null,
    });
    return jsonOk({ success: true, categories });
  } catch (error) {
    return handleApiError('Next.js GET /api/pos/categories error:', error, {
      style: 'orders',
      fallbackMessage: 'Failed to load POS categories',
    });
  }
}
