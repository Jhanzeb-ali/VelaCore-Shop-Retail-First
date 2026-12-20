import type { NextRequest } from 'next/server';
import { getRuntimeDb } from '@velacore/db/runtime.ts';
import { uploadExpenseAttachmentSchema } from '@velacore/server/lib/validations/accounting.ts';
import { storeValidatedExpenseAttachment } from '@velacore/server/services/image.service.ts';
import { assertShopActiveForWrite } from '@velacore/server/services/shop-scope.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseRawJson,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      permission: 'expenses:manage',
    });
    if (!auth.ok) return auth.response;

    const rawRes = await parseRawJson(req, { style: 'legacy', omitCodeInLegacy: true });
    if (!rawRes.ok) return rawRes.response;

    const parsed = uploadExpenseAttachmentSchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid attachment',
        'legacy',
        { omitCodeInLegacy: true }
      );
    }

    const scope = await resolveRouteShopScope(req, auth.auth, {
      body: (rawRes.data && typeof rawRes.data === 'object' ? rawRes.data : null) as Record<
        string,
        unknown
      > | null,
      requireSingleShopForWrite: true,
    });
    if (scope.mode !== 'single') {
      return apiError(
        400,
        'SHOP_REQUIRED_FOR_WRITE',
        'Please select a specific shop before uploading an attachment.',
        'legacy'
      );
    }
    await assertShopActiveForWrite(getRuntimeDb(), scope.shopId, auth.auth.user);

    const result = await storeValidatedExpenseAttachment({
      actorId: auth.auth.user.id,
      actorRole: auth.auth.user.role,
      shopId: scope.shopId,
      fileName: parsed.data.fileName,
      declaredMimeType: parsed.data.mimeType,
      dataBase64: parsed.data.dataBase64,
      ipAddress: getClientIp(req),
    });
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk({ success: true, attachment: result }, 201);
  } catch (error) {
    return handleApiError('Next.js POST /api/expenses/attachments error:', error, {
      fallbackMessage: 'Failed to store expense attachment',
      style: 'legacy',
    });
  }
}
