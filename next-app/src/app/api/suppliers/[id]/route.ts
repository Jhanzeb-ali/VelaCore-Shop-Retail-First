import type { NextRequest } from 'next/server';
import { updateSupplierSchema } from '@velacore/server/lib/validations/inventory.ts';
import {
  getSupplierById,
  updateSupplier,
} from '@velacore/server/services/supplier.service.ts';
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
      ownerOnly: true,
      permission: 'purchases:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid supplier ID');
    }

    const detail = await getSupplierById(id);
    if (!detail) {
      return apiError(404, 'NOT_FOUND', 'Supplier not found');
    }

    return jsonOk({ success: true, ...detail });
  } catch (error) {
    return handleApiError('Next.js GET /api/suppliers/[id] error:', error, {
      fallbackMessage: 'Failed to load supplier',
    });
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'purchases:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid supplier ID');
    }

    const parsed = await parseJsonWithSchema(req, updateSupplierSchema, {
      fallbackMessage: 'Invalid supplier update',
    });
    if (!parsed.ok) return parsed.response;

    const result = await updateSupplier(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      id,
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({ success: true, supplier: result.supplier });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/suppliers/[id] error:', error, {
      fallbackMessage: 'Failed to update supplier',
    });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'purchases:manage',
    });
    if (!auth.ok) return auth.response;

    return apiError(
      405,
      'ARCHIVE_ONLY',
      'Permanent deletion of suppliers is disabled to preserve historical purchase records. Deactivate or archive the supplier instead.'
    );
  } catch (error) {
    return handleApiError('Next.js DELETE /api/suppliers/[id] error:', error, {
      fallbackMessage: 'Failed to delete supplier',
    });
  }
}
