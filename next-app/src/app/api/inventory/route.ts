import type { NextRequest } from 'next/server';
import { listInventoryQuerySchema } from '@velacore/server/lib/validations/inventory.ts';
import { listInventory } from '@velacore/server/services/inventory.service.ts';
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
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'products:read',
    });
    if (!auth.ok) return auth.response;

    const parsed = parseQueryWithSchema(req, listInventoryQuerySchema, {
      fallbackMessage: 'Invalid query',
    });
    if (!parsed.ok) return parsed.response;

    const result = await listInventory({
      ...parsed.data,
      role: auth.auth.user.role,
    });

    return jsonOk({
      success: true,
      items: result.items,
      pagination: result.pagination,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/inventory error:', error, {
      fallbackMessage: 'Failed to load inventory',
    });
  }
}
