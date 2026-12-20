import type { NextRequest } from 'next/server';
import { createSupplierNoteSchema } from '@velacore/server/lib/validations/inventory.ts';
import { addSupplierNote } from '@velacore/server/services/supplier.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parsePositiveIntId,
  resolveRouteShopScope,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'purchases:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid supplier ID');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = await parseJsonWithSchema(req, createSupplierNoteSchema, {
      fallbackMessage: 'Invalid supplier note',
    });
    if (!parsed.ok) return parsed.response;

    const result = await addSupplierNote(
      {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        shopId: scope.mode === 'single' ? scope.shopId : null,
      },
      id,
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({ success: true, note: result.note }, 201);
  } catch (error) {
    return handleApiError('Next.js POST /api/suppliers/[id]/notes error:', error, {
      fallbackMessage: 'Failed to add supplier note',
    });
  }
}
