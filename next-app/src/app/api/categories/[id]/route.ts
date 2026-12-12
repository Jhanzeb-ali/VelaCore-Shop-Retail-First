import type { NextRequest } from 'next/server';
import { updateCategorySchema } from '@velacore/server/lib/validations/catalog.ts';
import {
  getCategoryById,
  updateCategory,
} from '@velacore/server/services/category.service.ts';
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
      permission: 'products:read',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid category ID');
    }

    const category = await getCategoryById(id, auth.auth.user.role);
    if (!category) {
      return apiError(404, 'NOT_FOUND', 'Category not found');
    }

    return jsonOk({ success: true, category });
  } catch (error) {
    return handleApiError('Next.js GET /api/categories/[id] error:', error, {
      fallbackMessage: 'Failed to load category',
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
      permission: 'categories:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid category ID');
    }

    const parsed = await parseJsonWithSchema(req, updateCategorySchema, {
      fallbackMessage: 'Invalid category update',
    });
    if (!parsed.ok) return parsed.response;

    const result = await updateCategory(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      id,
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({ success: true, category: result.category });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/categories/[id] error:', error, {
      fallbackMessage: 'Failed to update category',
    });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'categories:manage',
    });
    if (!auth.ok) return auth.response;

    return apiError(
      405,
      'ARCHIVE_ONLY',
      'Permanent deletion of categories is disabled to protect historical product references. Archive the category instead.'
    );
  } catch (error) {
    return handleApiError('Next.js DELETE /api/categories/[id] error:', error, {
      fallbackMessage: 'Failed to delete category',
    });
  }
}
