import type { NextRequest } from 'next/server';
import { openingStockSchema, stockAdjustmentSchema } from '@velacore/server/lib/validations/inventory.ts';
import {
  recordInventoryAdjustment,
  recordOpeningStock,
} from '@velacore/server/services/inventory.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseRawJson,
  resolveRouteShopScope,
} from '../index.ts';

export async function handleInventoryAdjustmentPost(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'inventory:manage',
    });
    if (!auth.ok) return auth.response;

    const rawRes = await parseRawJson(req);
    if (!rawRes.ok) return rawRes.response;

    const bodyObj =
      rawRes.data && typeof rawRes.data === 'object' && !Array.isArray(rawRes.data)
        ? (rawRes.data as Record<string, unknown>)
        : {};

    const scope = await resolveRouteShopScope(req, auth.auth, {
      body: bodyObj,
      requireSingleShopForWrite: true,
    });
    if (scope.mode !== 'single') {
      return apiError(
        400,
        'SHOP_REQUIRED_FOR_WRITE',
        'Please select a specific active shop before recording an inventory adjustment.'
      );
    }
    const scopedActor = {
      id: auth.auth.user.id,
      role: auth.auth.user.role,
      shopId: scope.shopId,
    };

    const redactMovement = <T extends Record<string, unknown>>(movement: T) => {
      if (auth.auth.user.role === 'owner') return movement;
      const { unitCostSnapshotPaisa: _u, totalCostPaisa: _t, ...rest } = movement;
      void _u;
      void _t;
      return rest;
    };

    const rawBody: Record<string, unknown> = {
      ...bodyObj,
      adjustmentType: bodyObj.adjustmentType ?? bodyObj.movementType,
    };

    if (rawBody.adjustmentType === 'opening_stock') {
      const openingParsed = openingStockSchema.safeParse({
        productId: rawBody.productId,
        quantity: rawBody.quantity,
        unitCostPkr: rawBody.unitCostPkr ?? 0,
        openingDate: rawBody.openingDate,
        notes: rawBody.notes ?? rawBody.reason,
        idempotencyKey: rawBody.idempotencyKey,
      });
      if (!openingParsed.success) {
        return apiError(
          400,
          'VALIDATION_ERROR',
          openingParsed.error.issues[0]?.message || 'Invalid opening stock payload'
        );
      }

      const resOpen = await recordOpeningStock(
        scopedActor,
        openingParsed.data,
        getClientIp(req)
      );
      if (!resOpen.ok) {
        return apiError(resOpen.status, resOpen.code, resOpen.error);
      }

      return jsonOk(
        {
          success: true,
          movement: redactMovement(resOpen.movement as unknown as Record<string, unknown>),
          newQty: resOpen.movement.newQty,
          deduplicated: resOpen.deduplicated,
        },
        resOpen.status
      );
    }

    const parsed = stockAdjustmentSchema.safeParse(rawBody);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid adjustment input'
      );
    }

    const result = await recordInventoryAdjustment(
      scopedActor,
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk(
      {
        success: true,
        movement: redactMovement(result.movement as unknown as Record<string, unknown>),
        newQty: result.newQty,
        deduplicated: result.deduplicated,
      },
      result.status
    );
  } catch (error) {
    return handleApiError('Next.js inventory adjustment error:', error, {
      fallbackMessage: 'Failed to adjust inventory',
    });
  }
}

export async function handleImmutableMovementMutation(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, { ownerOnly: true });
    if (!auth.ok) return auth.response;

    return apiError(
      405,
      'IMMUTABLE_LEDGER',
      'Historical inventory movements cannot be edited or deleted. Record a new adjustment movement instead.'
    );
  } catch (error) {
    return handleApiError('Next.js immutable movement error:', error, {
      fallbackMessage: 'Failed to validate inventory movement request',
    });
  }
}
