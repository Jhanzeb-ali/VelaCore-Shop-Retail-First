import type { NextRequest } from 'next/server';
import {
  createSupplierSchema,
  listSuppliersQuerySchema,
} from '@velacore/server/lib/validations/inventory.ts';
import {
  createSupplier,
  listSuppliers,
} from '@velacore/server/services/supplier.service.ts';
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

    const parsed = parseQueryWithSchema(req, listSuppliersQuerySchema, {
      fallbackMessage: 'Invalid query',
    });
    if (!parsed.ok) return parsed.response;

    const result = await listSuppliers(parsed.data);
    return jsonOk({ success: true, ...result });
  } catch (error) {
    return handleApiError('Next.js GET /api/suppliers error:', error, {
      fallbackMessage: 'Failed to load suppliers',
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

    const parsed = await parseJsonWithSchema(req, createSupplierSchema, {
      fallbackMessage: 'Invalid supplier data',
    });
    if (!parsed.ok) return parsed.response;

    const result = await createSupplier(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({ success: true, supplier: result.supplier }, 201);
  } catch (error) {
    return handleApiError('Next.js POST /api/suppliers error:', error, {
      fallbackMessage: 'Failed to create supplier',
    });
  }
}
