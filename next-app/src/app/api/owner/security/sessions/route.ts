import type { NextRequest } from 'next/server';
import { listActiveSessionsForSecurity } from '@velacore/server/lib/auth/session.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'security:manage',
    });
    if (!auth.ok) return auth.response;

    const sessionsList = await listActiveSessionsForSecurity(auth.auth.sessionTokenHash);
    return jsonOk({
      success: true,
      sessions: sessionsList,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/owner/security/sessions error:', error, {
      fallbackMessage: 'Failed to load active sessions',
    });
  }
}
