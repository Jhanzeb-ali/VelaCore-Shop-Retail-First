import type { NextRequest } from 'next/server';
import {
  createCustomerSchema,
  listCustomersQuerySchema,
} from '@velacore/server/lib/validations/sales.ts';
import {
  createCustomerRecord,
  listCustomersWithStats,
} from '@velacore/server/services/customer.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseQueryWithSchema,
  parseRawJson,
  resolveRouteShopScope,
  toShopScopedActor,
} from '../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'customers:manage',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = parseQueryWithSchema(req, listCustomersQuerySchema, {
      fallbackMessage: 'Invalid query',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
    if (!parsed.ok) return parsed.response;

    const result = await listCustomersWithStats(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
        ipAddress: auth.auth.ipAddress ?? null,
      },
      {
        ...parsed.data,
        shopId: scope.mode === 'single' ? scope.shopId : null,
        shopIds: scope.mode === 'all' ? scope.shopIds : null,
      }
    );
    return jsonOk({ success: true, ...result });
  } catch (error) {
    return handleApiError('Next.js GET /api/customers error:', error, {
      fallbackMessage: 'Failed to load customers',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'customers:manage',
    });
    if (!auth.ok) return auth.response;

    const rawRes = await parseRawJson(req, {
      style: 'legacy',
      omitCodeInLegacy: true,
    });
    if (!rawRes.ok) return rawRes.response;

    const parsed = createCustomerSchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid customer data',
        'legacy',
        { omitCodeInLegacy: true }
      );
    }

    const scope = await resolveRouteShopScope(req, auth.auth, {
      body: (rawRes.data && typeof rawRes.data === 'object' ? rawRes.data : null) as Record<
        string,
        unknown
      > | null,
      requireSingleShopForWrite: true,
    });
    if (scope.mode !== 'single') {
      return apiError(
        400,
        'SHOP_REQUIRED_FOR_WRITE',
        'Please select a specific active shop before creating a customer.',
        'legacy'
      );
    }

    const baseActor = toShopScopedActor(auth.auth);
    const result = await createCustomerRecord(
      { id: baseActor.id, role: baseActor.role, shopId: scope.shopId, ipAddress: baseActor.ipAddress },
      { ...parsed.data, shopId: scope.shopId },
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk({ success: true, customer: result.customer }, 201);
  } catch (error) {
    return handleApiError('Next.js POST /api/customers error:', error, {
      fallbackMessage: 'Failed to create customer',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
