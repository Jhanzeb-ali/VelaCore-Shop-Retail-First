import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { issueOwnerActionConfirmation } from '@velacore/server/services/owner-reauth.service.ts';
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

const confirmActionSchema = z.object({
  password: z.string().min(1, 'Owner password is required').max(128),
  actionType: z.enum([
    'delete',
    'void',
    'edit',
    'archive',
    'shop_manage',
    'user_manage',
    'security_action',
  ]),
  entityType: z.string().trim().min(1, 'Entity type is required').max(80),
  entityId: z.union([z.string().trim().max(80), z.number().int().positive()]).optional().nullable(),
  shopId: z.number().int().positive().optional().nullable(),
});

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'owner:reauth',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, confirmActionSchema, {
      fallbackMessage: 'Invalid password confirmation payload',
    });
    if (!parsed.ok) return parsed.response;

    const result = await issueOwnerActionConfirmation({
      ownerUserId: auth.auth.user.id,
      password: parsed.data.password,
      actionType: parsed.data.actionType,
      entityType: parsed.data.entityType,
      entityId: parsed.data.entityId ?? null,
      shopId: parsed.data.shopId ?? null,
      ipAddress: getClientIp(req),
    });

    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({
      success: true,
      confirmationToken: result.confirmationToken,
      expiresAt: result.expiresAt,
    });
  } catch (error) {
    return handleApiError('Next.js POST /api/owner/security/confirm-action error:', error, {
      fallbackMessage: 'Failed to confirm owner password',
    });
  }
}
