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
  parseJsonWithSchema,
  parseQueryWithSchema,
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

    const parsed = parseQueryWithSchema(req, listCustomersQuerySchema, {
      fallbackMessage: 'Invalid query',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
    if (!parsed.ok) return parsed.response;

    const result = await listCustomersWithStats(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data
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

    const parsed = await parseJsonWithSchema(req, createCustomerSchema, {
      fallbackMessage: 'Invalid customer data',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
    if (!parsed.ok) return parsed.response;

    const result = await createCustomerRecord(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data,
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
