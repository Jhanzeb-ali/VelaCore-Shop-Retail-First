import type { NextRequest } from 'next/server';
import { updateAccountSchema } from '@velacore/server/lib/validations/accounting.ts';
import { updateChartAccount } from '@velacore/server/services/accounting.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
  parsePositiveIntId,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'accounting:manage',
    });
    if (!auth.ok) return auth.response;

    const { id: rawId } = await params;
    const id = parsePositiveIntId(rawId);
    if (!id) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid account ID', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const parsed = await parseJsonWithSchema(req, updateAccountSchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Invalid account update',
    });
    if (!parsed.ok) return parsed.response;

    const result = await updateChartAccount(
      { id: auth.auth.user.id, role: auth.auth.user.role },
      id,
      parsed.data,
      getClientIp(req)
    );
    if (!result.ok) {
      return apiError(result.status, result.code, result.error, 'legacy');
    }

    return jsonOk({ success: true, account: result.account });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/accounting/accounts/[id] error:', error, {
      fallbackMessage: 'Failed to update account',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'accounting:manage',
    });
    if (!auth.ok) return auth.response;

    return apiError(
      405,
      'IMMUTABLE_ACCOUNT',
      'Chart of Accounts entries cannot be deleted; archive unused custom accounts instead.',
      'legacy'
    );
  } catch (error) {
    return handleApiError('Next.js DELETE /api/accounting/accounts/[id] error:', error, {
      fallbackMessage: 'Failed to validate account request',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
