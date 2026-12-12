import type { NextRequest } from 'next/server';
import { cashMovementSchema } from '@velacore/server/lib/validations/accounting.ts';
import { recordCashBankMovement } from '@velacore/server/services/accounting.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'accounting:manage',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, cashMovementSchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Invalid cash movement',
    });
    if (!parsed.ok) return parsed.response;

    const result = await recordCashBankMovement(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk(
      {
        success: true,
        movement: result.movement,
        deduplicated: result.deduplicated,
      },
      result.status
    );
  } catch (error) {
    return handleApiError('Next.js POST /api/accounting/cash-bank/movements error:', error, {
      fallbackMessage: 'Failed to record cash/bank movement',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
