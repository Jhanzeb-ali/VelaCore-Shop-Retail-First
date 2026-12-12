import type { NextRequest } from 'next/server';
import { uploadExpenseAttachmentSchema } from '@velacore/server/lib/validations/accounting.ts';
import { storeValidatedExpenseAttachment } from '@velacore/server/services/image.service.ts';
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
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'expenses:manage',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, uploadExpenseAttachmentSchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Invalid attachment',
    });
    if (!parsed.ok) return parsed.response;

    const result = await storeValidatedExpenseAttachment({
      actorId: auth.auth.user.id,
      actorRole: auth.auth.user.role,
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
      omitCodeInLegacy: true,
    });
  }
}
