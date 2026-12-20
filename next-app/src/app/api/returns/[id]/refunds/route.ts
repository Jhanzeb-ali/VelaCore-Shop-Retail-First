import type { NextRequest } from 'next/server';
import { recordRefundSchema } from '@velacore/server/lib/validations/returns.ts';
import {
  listReturnRefunds,
  recordReturnRefund,
} from '@velacore/server/services/return.service.ts';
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

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'refunds:process',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const returnId = parsePositiveIntId(rawId);
    if (!returnId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid return ID', 'orders');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const shopId = scope.mode === 'single' ? scope.shopId : null;

    const result = await listReturnRefunds(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId },
      returnId,
      shopId
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'orders');
    }

    return jsonOk({
      success: true,
      returnSummary: result.returnSummary,
      refunds: result.refunds,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/returns/[id]/refunds error:', error, {
      style: 'orders',
      fallbackMessage: 'Failed to load refund records',
    });
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'refunds:process',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const returnId = parsePositiveIntId(rawId);
    if (!returnId) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid return ID', 'orders');
    }

    const scope = await resolveRouteShopScope(req, auth.auth);
    const shopId = scope.mode === 'single' ? scope.shopId : null;

    const parsed = await parseJsonWithSchema(req, recordRefundSchema, {
      style: 'orders',
      fallbackMessage: 'Invalid refund payload',
    });
    if (!parsed.ok) return parsed.response;

    const result = await recordReturnRefund(
      { id: auth.auth.user.id, role: auth.auth.user.role, shopId },
      returnId,
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'orders');
    }

    return jsonOk(
      {
        success: true,
        refund: result.refund,
        returnRecord: result.returnRecord,
        deduplicated: result.deduplicated,
      },
      result.status
    );
  } catch (error) {
    return handleApiError('Next.js POST /api/returns/[id]/refunds error:', error, {
      style: 'orders',
      fallbackMessage: 'Failed to record refund payout',
    });
  }
}
