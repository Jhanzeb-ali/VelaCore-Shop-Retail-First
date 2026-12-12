import type { NextRequest } from 'next/server';
import { updateInvoiceSettingsSchema } from '@velacore/server/lib/validations/invoices.ts';
import {
  getInvoiceSettings,
  updateInvoiceSettings,
} from '@velacore/server/services/invoice.service.ts';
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
    const auth = await authenticateRequest(req, { checkCsrf: false });
    if (!auth.ok) return auth.response;

    const settings = await getInvoiceSettings();
    return jsonOk({ settings });
  } catch (error) {
    return handleApiError('Next.js GET /api/settings/invoice error:', error, {
      fallbackMessage: 'Failed to load invoice settings',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'settings:manage',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, updateInvoiceSettingsSchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Invalid invoice settings',
    });
    if (!parsed.ok) return parsed.response;

    const result = await updateInvoiceSettings(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, 'BAD_REQUEST', result.error, 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    return jsonOk({ settings: result.settings });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/settings/invoice error:', error, {
      fallbackMessage: 'Failed to update invoice settings',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
