import type { NextRequest } from 'next/server';
import { openingStockSchema } from '@velacore/server/lib/validations/inventory.ts';
import { recordOpeningStock } from '@velacore/server/services/inventory.service.ts';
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

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'inventory:manage',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, openingStockSchema, {
      fallbackMessage: 'Invalid opening stock data',
    });
    if (!parsed.ok) return parsed.response;

    const result = await recordOpeningStock(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk(
      {
        success: true,
        movement: result.movement,
        balance: 'balance' in result ? result.balance : undefined,
        deduplicated: result.deduplicated,
      },
      result.status
    );
  } catch (error) {
    return handleApiError('Next.js POST /api/inventory/opening-stock error:', error, {
      fallbackMessage: 'Failed to record opening stock',
    });
  }
}
