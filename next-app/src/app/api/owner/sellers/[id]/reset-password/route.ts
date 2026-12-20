import type { NextRequest } from 'next/server';
import { resetSellerPasswordSchema } from '@velacore/server/lib/validations/auth.ts';
import { updateSellerAccount } from '@velacore/server/services/seller.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parsePositiveIntId,
  parseRawJson,
  requireOwnerActionReauth,
} from '../../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'sellers:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid shopkeeper ID');
    }

    const rawRes = await parseRawJson(req);
    if (!rawRes.ok) return rawRes.response;

    const parsed = resetSellerPasswordSchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid password payload'
      );
    }

    const reauth = await requireOwnerActionReauth(req, auth.auth, {
      actionType: 'user_manage',
      entityType: 'user',
      entityId: id,
      body: rawRes.data as Record<string, unknown>,
    });
    if (!reauth.ok) return reauth.response;

    const result = await updateSellerAccount(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      id,
      { newPassword: parsed.data.newPassword },
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return jsonOk({
      success: true,
      data: { seller: result.seller, sessionsRevoked: true },
      seller: result.seller,
      message: 'Temporary password updated and shopkeeper sessions revoked',
    });
  } catch (error) {
    return handleApiError('Next.js POST /api/owner/sellers/[id]/reset-password error:', error, {
      fallbackMessage: 'Failed to reset shopkeeper password',
    });
  }
}
