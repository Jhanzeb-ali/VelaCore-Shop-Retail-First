import type { NextRequest } from 'next/server';
import { supplierReportsQuerySchema } from '@velacore/server/lib/validations/inventory.ts';
import { getSupplierReports } from '@velacore/server/services/supplier.service.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
  parseQueryWithSchema,
} from '../../../../lib/api/index.ts';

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

    const parsed = parseQueryWithSchema(req, supplierReportsQuerySchema, {
      fallbackMessage: 'Invalid supplier report filters',
    });
    if (!parsed.ok) return parsed.response;

    const report = await getSupplierReports(parsed.data);
    return jsonOk({ success: true, ...report });
  } catch (error) {
    return handleApiError('Next.js GET /api/suppliers/reports error:', error, {
      fallbackMessage: 'Failed to load supplier reports',
    });
  }
}
