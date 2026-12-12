import type { NextRequest } from 'next/server';
import { listInvoicesQuerySchema } from '@velacore/server/lib/validations/invoices.ts';
import { listInvoices } from '@velacore/server/services/invoice.service.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
  parseQueryWithSchema,
} from '../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, { checkCsrf: false });
    if (!auth.ok) return auth.response;

    const parsed = parseQueryWithSchema(req, listInvoicesQuerySchema, {
      fallbackMessage: 'Invalid invoice filters',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
    if (!parsed.ok) return parsed.response;

    const result = await listInvoices(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data
    );
    return jsonOk(result as unknown as Record<string, unknown>);
  } catch (error) {
    return handleApiError('Next.js GET /api/invoices error:', error, {
      fallbackMessage: 'Failed to load invoices',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
