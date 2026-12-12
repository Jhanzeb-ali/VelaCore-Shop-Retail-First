import type { NextRequest } from 'next/server';
import { updateCustomerSchema } from '@velacore/server/lib/validations/sales.ts';
import {
  getCustomerProfile,
  updateCustomerRecord,
} from '@velacore/server/services/customer.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parsePositiveIntId,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'customers:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid customer ID', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const profile = await getCustomerProfile(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      id
    );
    if (!profile) {
      return apiError(404, 'NOT_FOUND', 'Customer not found', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    return jsonOk({ success: true, ...profile });
  } catch (error) {
    return handleApiError('Next.js GET /api/customers/[id] error:', error, {
      fallbackMessage: 'Failed to load customer profile',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'customers:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid customer ID', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const parsed = await parseJsonWithSchema(req, updateCustomerSchema, {
      fallbackMessage: 'Invalid customer update',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
    if (!parsed.ok) return parsed.response;

    const result = await updateCustomerRecord(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      id,
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk({ success: true, customer: result.customer });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/customers/[id] error:', error, {
      fallbackMessage: 'Failed to update customer',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'customers:manage',
    });
    if (!auth.ok) return auth.response;

    return apiError(
      405,
      'DEACTIVATE_ONLY',
      'Customers cannot be permanently deleted to protect order, invoice, and ledger history. Deactivate the customer instead.',
      'legacy',
      { extra: { success: false } }
    );
  } catch (error) {
    return handleApiError('Next.js DELETE /api/customers/[id] error:', error, {
      fallbackMessage: 'Failed to delete customer',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
