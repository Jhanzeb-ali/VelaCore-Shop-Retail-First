import type { NextRequest } from 'next/server';
import { cashMovementSchema } from '@velacore/server/lib/validations/accounting.ts';
import { recordCashBankMovement } from '@velacore/server/services/accounting.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseRawJson,
  resolveRouteShopScope,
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

    const raw = await parseRawJson(req, {
      style: 'legacy',
      omitCodeInLegacy: true,
    });
    if (!raw.ok) return raw.response;

    const rawBody =
      raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)
        ? (raw.data as Record<string, unknown>)
        : {};

    const scope = await resolveRouteShopScope(req, auth.auth, {
      body: rawBody,
      requireSingleShopForWrite: true,
    });
    if (scope.mode !== 'single' || !scope.shopId) {
      return apiError(
        400,
        'SHOP_REQUIRED_FOR_WRITE',
        'Please select a specific active shop before recording a cash movement.',
        'legacy'
      );
    }

    const parsed = cashMovementSchema.safeParse(rawBody);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid cash movement',
        'legacy',
        { omitCodeInLegacy: true }
      );
    }

    const result = await recordCashBankMovement(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId: scope.shopId },
      { ...parsed.data, shopId: scope.shopId },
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
