import type { NextRequest } from 'next/server';
import { createStockCountSchema } from '@velacore/server/lib/validations/inventory.ts';
import {
  createStockCountSession,
  listStockCounts,
} from '@velacore/server/services/stock-count.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'inventory:manage',
    });
    if (!auth.ok) return auth.response;

    const sp = req.nextUrl.searchParams;
    const status = sp.get('status') ?? 'all';
    const rawPage = sp.get('page');
    const rawPageSize = sp.get('pageSize');
    const page = rawPage ? Math.max(1, Number(rawPage) || 1) : 1;
    const pageSize = rawPageSize ? Math.min(100, Math.max(1, Number(rawPageSize) || 30)) : 30;

    const result = await listStockCounts({ status, page, pageSize });
    return jsonOk({ success: true, ...result });
  } catch (error) {
    return handleApiError('Next.js GET /api/inventory/stock-counts error:', error, {
      fallbackMessage: 'Failed to load stock counts',
    });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'inventory:manage',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, createStockCountSchema, {
      allowEmpty: true,
      fallbackMessage: 'Invalid stock count payload',
    });
    if (!parsed.ok) return parsed.response;

    const result = await createStockCountSession(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      {
        ...parsed.data,
        idempotencyKey:
          parsed.data.idempotencyKey || req.headers.get('idempotency-key') || undefined,
      },
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({ success: true, ...result }, result.status);
  } catch (error) {
    return handleApiError('Next.js POST /api/inventory/stock-counts error:', error, {
      fallbackMessage: 'Failed to start stock count session',
    });
  }
}
