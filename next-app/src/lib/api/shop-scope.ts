import type { NextRequest } from 'next/server';
import {
  resolveEffectiveShopScope,
  type EffectiveShopScope,
  type ShopScopedActor,
} from '@velacore/server/services/shop-scope.service.ts';
import {
  consumeOwnerActionConfirmation,
  type OwnerActionType,
} from '@velacore/server/services/owner-reauth.service.ts';
import type { AuthContext } from '../auth/guards.ts';
import { apiError } from './responses.ts';

export function extractRequestedShopId(
  req: NextRequest,
  body?: Record<string, unknown> | null
): string | number | null {
  const headerVal = req.headers.get('x-shop-id')?.trim();
  const queryVal = req.nextUrl.searchParams.get('shopId')?.trim();
  const bodyVal =
    body && body.shopId !== undefined && body.shopId !== null
      ? String(body.shopId).trim()
      : '';

  // Prefer explicit body shopId for writes if present, else query param, else header
  if (bodyVal !== '') return bodyVal;
  if (queryVal !== undefined && queryVal !== '') return queryVal;
  if (headerVal !== undefined && headerVal !== '') return headerVal;
  return null;
}

export function toShopScopedActor(auth: AuthContext): ShopScopedActor {
  return {
    id: auth.user.id,
    role: auth.user.role,
    assignedShopId: auth.user.assignedShopId ?? null,
    ipAddress: auth.ipAddress ?? null,
  };
}

export async function resolveRouteShopScope(
  req: NextRequest,
  auth: AuthContext,
  options: {
    body?: Record<string, unknown> | null;
    requireSingleShopForWrite?: boolean;
    includeArchivedForOwnerAll?: boolean;
  } = {}
): Promise<EffectiveShopScope> {
  const requested = extractRequestedShopId(req, options.body);
  return resolveEffectiveShopScope(toShopScopedActor(auth), requested, {
    requireSingleShopForWrite: options.requireSingleShopForWrite,
    includeArchivedForOwnerAll: options.includeArchivedForOwnerAll,
  });
}

export function extractOwnerActionToken(
  req: NextRequest,
  body?: Record<string, unknown> | null
): string | null {
  const headerToken = req.headers.get('x-owner-action-token')?.trim();
  if (headerToken) return headerToken;
  const queryToken = req.nextUrl.searchParams.get('ownerActionToken')?.trim();
  if (queryToken) return queryToken;
  if (body && typeof body.ownerActionToken === 'string' && body.ownerActionToken.trim()) {
    return body.ownerActionToken.trim();
  }
  return null;
}

export async function requireOwnerActionReauth(
  req: NextRequest,
  auth: AuthContext,
  params: {
    actionType: OwnerActionType;
    entityType: string;
    entityId?: string | number | null;
    shopId?: number | null;
    body?: Record<string, unknown> | null;
  }
) {
  if (auth.user.role !== 'owner') {
    return {
      ok: false as const,
      response: apiError(403, 'FORBIDDEN', 'Only the owner can perform this sensitive action.'),
    };
  }
  const token = extractOwnerActionToken(req, params.body);
  const res = await consumeOwnerActionConfirmation({
    token,
    ownerUserId: auth.user.id,
    actionType: params.actionType,
    entityType: params.entityType,
    entityId: params.entityId,
    shopId: params.shopId,
    ipAddress: auth.ipAddress ?? null,
  });
  if (!res.ok) {
    return {
      ok: false as const,
      response: apiError(res.status, res.code, res.error),
    };
  }
  return { ok: true as const };
}
