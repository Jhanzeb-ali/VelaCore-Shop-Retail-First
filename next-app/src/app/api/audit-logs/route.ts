import type { NextRequest } from 'next/server';
import { listAuditLogs } from '@velacore/server/services/settings.service.ts';
import {
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  resolveRouteShopScope,
} from '../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'audit_logs:read',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);
    const sp = req.nextUrl.searchParams;
    const entityType = String(sp.get('entityType') || 'all');
    const action = String(sp.get('action') || 'all');
    const q = String(sp.get('q') || '').trim();
    const limitParam = Number(sp.get('limit'));

    const result = await listAuditLogs({
      actor: {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        assignedShopId: auth.auth.user.assignedShopId ?? null,
      },
      shopId: scope.mode === 'single' ? scope.shopId : null,
      shopIds: scope.mode === 'all' ? scope.shopIds : null,
      entityType,
      action,
      q,
      limit: Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 400,
      ipAddress: getClientIp(req),
    });

    return jsonOk(result);
  } catch (error) {
    return handleApiError('Next.js GET /api/audit-logs error:', error, {
      fallbackMessage: 'Failed to load audit logs',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
