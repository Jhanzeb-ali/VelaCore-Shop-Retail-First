import type { NextRequest } from 'next/server';
import { resetSellerPasswordSchema } from '@velacore/server/lib/validations/auth.ts';
import { updateSellerAccount } from '@velacore/server/services/seller.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parsePositiveIntId,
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
      return apiError(400, 'VALIDATION_ERROR', 'Invalid seller ID');
    }

    const parsed = await parseJsonWithSchema(req, resetSellerPasswordSchema, {
      fallbackMessage: 'Invalid password payload',
    });
    if (!parsed.ok) return parsed.response;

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
      message: 'Temporary password updated and seller sessions revoked',
    });
  } catch (error) {
    return handleApiError('Next.js POST /api/owner/sellers/[id]/reset-password error:', error, {
      fallbackMessage: 'Failed to reset seller password',
    });
  }
}
