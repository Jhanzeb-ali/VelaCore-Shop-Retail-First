import type { NextRequest } from 'next/server';
import { desc, eq } from 'drizzle-orm';
import { getRuntimeDb, getRuntimeTables } from '@velacore/db/runtime.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
} from '../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'audit_logs:read',
    });
    if (!auth.ok) return auth.response;

    const db = getRuntimeDb();
    const { auditLogs, users } = getRuntimeTables();
    const sp = req.nextUrl.searchParams;
    const entityType = String(sp.get('entityType') || 'all');
    const actionSearch = String(sp.get('q') || '').trim().toLowerCase();

    const rows = await db
      .select({
        id: auditLogs.id,
        userId: auditLogs.userId,
        userName: users.fullName,
        userRole: auditLogs.userRole,
        action: auditLogs.action,
        entityType: auditLogs.entityType,
        entityId: auditLogs.entityId,
        previousValues: auditLogs.previousValues,
        newValues: auditLogs.newValues,
        ipAddress: auditLogs.ipAddress,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .leftJoin(users, eq(auditLogs.userId, users.id))
      .orderBy(desc(auditLogs.createdAt))
      .limit(400);

    const filtered = rows.filter((r) => {
      if (entityType !== 'all' && r.entityType !== entityType) return false;
      if (actionSearch) {
        const hay = `${r.action} ${r.entityType} ${r.userName || ''} ${r.entityId || ''}`.toLowerCase();
        if (!hay.includes(actionSearch)) return false;
      }
      return true;
    });

    return jsonOk({ logs: filtered });
  } catch (error) {
    return handleApiError('Next.js GET /api/audit-logs error:', error, {
      fallbackMessage: 'Failed to load audit logs',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
