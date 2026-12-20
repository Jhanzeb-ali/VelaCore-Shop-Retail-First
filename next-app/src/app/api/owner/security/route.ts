import type { NextRequest } from 'next/server';
import { and, desc, eq, gt, inArray, isNotNull } from 'drizzle-orm';
import { sqlCountAllInt } from '@velacore/db/dialect.ts';
import { getRuntimeDb, getRuntimeTables } from '@velacore/db/runtime.ts';
import { listActiveSessionsForSecurity } from '@velacore/server/lib/auth/session.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
} from '../../../../lib/api/index.ts';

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

    const db = getRuntimeDb();
    const { auditLogs, platformSettings, shops, users } = getRuntimeTables();
    const [
      sessionsList,
      [platformRow],
      recentSecurityLogs,
      userActivityRows,
      lockedUsersRow,
    ] = await Promise.all([
      listActiveSessionsForSecurity(auth.auth.sessionTokenHash),
      db.select().from(platformSettings).limit(1),
      db
        .select({
          id: auditLogs.id,
          shopId: auditLogs.shopId,
          shopName: shops.name,
          action: auditLogs.action,
          actionResult: auditLogs.actionResult,
          entityType: auditLogs.entityType,
          entityId: auditLogs.entityId,
          ipAddress: auditLogs.ipAddress,
          newValues: auditLogs.newValues,
          createdAt: auditLogs.createdAt,
          userName: users.fullName,
          userRole: auditLogs.userRole,
        })
        .from(auditLogs)
        .leftJoin(users, eq(auditLogs.userId, users.id))
        .leftJoin(shops, eq(auditLogs.shopId, shops.id))
        .where(
          inArray(auditLogs.action, [
            'LOGIN',
            'LOGIN_FAILED',
            'LOGOUT',
            'LOGOUT_ALL',
            'SESSION_REVOKED',
            'PASSWORD_CHANGED',
            'SELLER_CREATED',
            'SELLER_UPDATED',
            'SELLER_DEACTIVATED',
            'SELLER_REACTIVATED',
            'SELLER_ARCHIVED',
            'SELLER_SHOP_REASSIGNED',
            'SELLER_PASSWORD_RESET',
            'SHOP_CREATED',
            'SHOP_UPDATED',
            'SHOP_ACTIVATED',
            'SHOP_DEACTIVATED',
            'SHOP_ARCHIVED',
            'SHOP_DELETED',
            'OWNER_ACTION_CONFIRMED',
            'OWNER_REAUTH_FAILED',
            'OWNER_REAUTH_TOKEN_REJECTED',
            'CROSS_SHOP_ACCESS_DENIED',
            'SETTINGS_UPDATED',
            'BACKUP_CREATED',
            'BACKUP_VERIFIED',
            'BACKUP_DELETED',
            'BACKUP_ISOLATED_RESTORE_VERIFIED',
            'BACKUP_LIVE_RESTORE_BLOCKED_SAFEGUARD',
            'STORAGE_ORPHANS_CLEANED',
            'STORAGE_MIGRATED_TO_R2',
          ])
        )
        .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
        .limit(50),
      db
        .select({
          id: users.id,
          username: users.username,
          fullName: users.fullName,
          role: users.role,
          assignedShopId: users.assignedShopId,
          assignedShopName: shops.name,
          assignedShopCode: shops.code,
          isActive: users.isActive,
          mustChangePassword: users.mustChangePassword,
          failedLoginAttempts: users.failedLoginAttempts,
          lockedUntil: users.lockedUntil,
          lastLoginAt: users.lastLoginAt,
        })
        .from(users)
        .leftJoin(shops, eq(users.assignedShopId, shops.id))
        .orderBy(desc(users.lastLoginAt), users.id),
      db
        .select({ count: sqlCountAllInt() })
        .from(users)
        .where(and(isNotNull(users.lockedUntil), gt(users.lockedUntil, new Date()))),
    ]);

    return jsonOk({
      success: true,
      policy: {
        sessionTimeoutMinutes: platformRow?.sessionTimeoutMinutes ?? 720,
        maxLoginAttempts: platformRow?.maxLoginAttempts ?? 5,
        csrfProtectionEnabled: true,
        httpOnlyCookiesEnforced: true,
        passwordHashingAlgorithm: 'Argon2id',
      },
      summary: {
        activeSessionsCount: sessionsList.length,
        lockedAccountsCount: lockedUsersRow[0]?.count ?? 0,
      },
      sessions: sessionsList,
      userAccounts: userActivityRows,
      recentSecurityLogs,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/owner/security error:', error, {
      fallbackMessage: 'Failed to load security overview',
    });
  }
}
