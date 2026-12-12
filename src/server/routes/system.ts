import { Router } from 'express';
import { and, desc, eq, gt, inArray, isNotNull } from 'drizzle-orm';
import { sqlCountAllInt } from '../../db/dialect.ts';
import { getRuntimeDb, getRuntimeTables } from '../../db/runtime.ts';
import { requireAuth, requireOwner, type AuthRequest } from '../auth-middleware.ts';
import { requirePermission } from '../lib/auth/permissions.ts';
import {
  listActiveSessionsForSecurity,
  revokeAllOtherActiveSessionsShopWide,
  revokeSessionById,
} from '../lib/auth/session.ts';
import {
  createBackupSchema,
  restoreBackupSchema,
  revokeSessionSchema,
  updateOwnerSettingsSchema,
} from '../lib/validations/settings.ts';
import { writeAuditLog } from '../security.ts';
import {
  cleanupExpiredBackups,
  createPersistentBackup,
  deleteBackupById,
  executeBackupRestoreWorkflow,
  getBackupDownloadArtifact,
  listBackupsAndRestoreLogs,
  verifyBackupById,
} from '../services/backup.service.ts';
import {
  cleanupOrphanedAssets,
  getStorageStatusSummary,
} from '../services/image.service.ts';
import { getOwnerSettingsHub, updateOwnerSettings } from '../services/settings.service.ts';
import { getSystemHealthOverview } from '../services/system-health.service.ts';

const router = Router();

function sendError(res: import('express').Response, status: number, code: string, message: string) {
  res.status(status).json({
    success: false,
    error: { code, message },
    message,
  });
}

function parsePositiveId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// ---------------------------------------------------------------------------
// Owner System Settings Hub (All 12 Sections)
// ---------------------------------------------------------------------------

router.get(
  '/owner/settings',
  requireAuth,
  requireOwner,
  requirePermission('settings:manage'),
  async (_req, res) => {
    try {
      const hub = await getOwnerSettingsHub();
      res.json({
        success: true,
        ...hub,
      });
    } catch (error) {
      console.error('Get owner settings hub error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load system settings');
    }
  }
);

router.patch(
  '/owner/settings',
  requireAuth,
  requireOwner,
  requirePermission('settings:manage'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = updateOwnerSettingsSchema.safeParse(req.body || {});
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message || 'Invalid system settings update'
        );
        return;
      }

      const result = await updateOwnerSettings(
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data,
        req.ip || null
      );

      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }

      res.json({
        success: true,
        settings: result.settings,
      });
    } catch (error) {
      console.error('Update owner settings error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to update system settings');
    }
  }
);

// ---------------------------------------------------------------------------
// Owner Security Controls & Active Session Management
// ---------------------------------------------------------------------------

router.get(
  '/owner/security',
  requireAuth,
  requireOwner,
  requirePermission('security:manage'),
  async (req: AuthRequest, res) => {
    try {
      const db = getRuntimeDb();
      const { auditLogs, shopSettings, users } = getRuntimeTables();
      const [sessionsList, [settingsRow], recentSecurityLogs, userActivityRows, lockedUsersRow] =
        await Promise.all([
          listActiveSessionsForSecurity(req.sessionTokenHash),
          db.select().from(shopSettings).limit(1),
          db
            .select({
              id: auditLogs.id,
              action: auditLogs.action,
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
                'SELLER_PASSWORD_RESET',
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
            .limit(40),
          db
            .select({
              id: users.id,
              username: users.username,
              fullName: users.fullName,
              role: users.role,
              isActive: users.isActive,
              mustChangePassword: users.mustChangePassword,
              failedLoginAttempts: users.failedLoginAttempts,
              lockedUntil: users.lockedUntil,
              lastLoginAt: users.lastLoginAt,
            })
            .from(users)
            .orderBy(desc(users.lastLoginAt), users.id),
          db
            .select({ count: sqlCountAllInt() })
            .from(users)
            .where(and(isNotNull(users.lockedUntil), gt(users.lockedUntil, new Date()))),
        ]);

      res.json({
        success: true,
        policy: {
          sessionTimeoutMinutes: settingsRow?.sessionTimeoutMinutes ?? 720,
          maxLoginAttempts: settingsRow?.maxLoginAttempts ?? 5,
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
      console.error('Get owner security overview error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load security overview');
    }
  }
);

router.get(
  '/owner/security/sessions',
  requireAuth,
  requireOwner,
  requirePermission('security:manage'),
  async (req: AuthRequest, res) => {
    try {
      const sessionsList = await listActiveSessionsForSecurity(req.sessionTokenHash);
      res.json({
        success: true,
        sessions: sessionsList,
      });
    } catch (error) {
      console.error('List active sessions error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load active sessions');
    }
  }
);

router.post(
  '/owner/security/revoke-session',
  requireAuth,
  requireOwner,
  requirePermission('security:manage'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = revokeSessionSchema.safeParse(req.body || {});
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Valid sessionId required');
        return;
      }

      const revoked = await revokeSessionById(parsed.data.sessionId);
      if (!revoked) {
        sendError(res, 404, 'SESSION_NOT_FOUND', 'Active session not found or already revoked');
        return;
      }

      await writeAuditLog({
        userId: req.authUser!.id,
        userRole: req.authUser!.role,
        action: 'SESSION_REVOKED',
        entityType: 'session',
        entityId: revoked.id,
        newValues: { targetUserId: revoked.userId },
        ipAddress: req.ip || null,
      });

      res.json({
        success: true,
        revokedSessionId: revoked.id,
      });
    } catch (error) {
      console.error('Revoke session error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to revoke session');
    }
  }
);

router.post(
  '/owner/security/logout-all',
  requireAuth,
  requireOwner,
  requirePermission('security:manage'),
  async (req: AuthRequest, res) => {
    try {
      const revokedCount = await revokeAllOtherActiveSessionsShopWide(req.sessionTokenHash);

      await writeAuditLog({
        userId: req.authUser!.id,
        userRole: req.authUser!.role,
        action: 'LOGOUT_ALL',
        entityType: 'session',
        entityId: 'shop_wide_others',
        newValues: { revokedCount },
        ipAddress: req.ip || null,
      });

      res.json({
        success: true,
        revokedCount,
      });
    } catch (error) {
      console.error('Owner logout-all sessions error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to revoke active sessions');
    }
  }
);

// ---------------------------------------------------------------------------
// Owner Backups, Verification, Safe Restore & Retention
// ---------------------------------------------------------------------------

router.get(
  '/owner/backups',
  requireAuth,
  requireOwner,
  requirePermission('backups:export'),
  async (_req, res) => {
    try {
      const result = await listBackupsAndRestoreLogs();
      res.json({
        success: true,
        ...result,
      });
    } catch (error) {
      console.error('List backups error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load database backups');
    }
  }
);

router.post(
  '/owner/backups',
  requireAuth,
  requireOwner,
  requirePermission('backups:export'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = createBackupSchema.safeParse(req.body || {});
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid backup request');
        return;
      }

      const result = await createPersistentBackup({
        actorId: req.authUser!.id,
        actorRole: req.authUser!.role,
        actorUsername: req.authUser!.username,
        backupType: parsed.data.backupType,
        ipAddress: req.ip || null,
      });

      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }

      res.status(result.status).json({
        success: true,
        backup: result.backup,
      });
    } catch (error) {
      console.error('Create backup error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to create persistent backup');
    }
  }
);

router.post(
  '/owner/backups/cleanup-expired',
  requireAuth,
  requireOwner,
  requirePermission('backups:export'),
  async (req: AuthRequest, res) => {
    try {
      const result = await cleanupExpiredBackups({
        actorId: req.authUser!.id,
        actorRole: req.authUser!.role,
        ipAddress: req.ip || null,
      });
      res.json({
        success: true,
        ...result,
      });
    } catch (error) {
      console.error('Cleanup expired backups error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to run backup retention cleanup');
    }
  }
);

router.get(
  '/owner/backups/:id/download',
  requireAuth,
  requireOwner,
  requirePermission('backups:export'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid backup ID');
        return;
      }

      const result = await getBackupDownloadArtifact({
        backupId: id,
        actor: { id: req.authUser!.id, role: req.authUser!.role },
        ipAddress: req.ip || null,
      });

      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }

      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.setHeader('X-Backup-SHA256', result.checksumSha256);
      res.send(result.jsonStr);
    } catch (error) {
      console.error('Download backup error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to download backup artifact');
    }
  }
);

router.post(
  '/owner/backups/:id/verify',
  requireAuth,
  requireOwner,
  requirePermission('backups:export'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid backup ID');
        return;
      }

      const result = await verifyBackupById({
        backupId: id,
        actor: { id: req.authUser!.id, role: req.authUser!.role },
        ipAddress: req.ip || null,
      });

      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }

      res.json({
        success: true,
        backup: result.backup,
        verificationDetails: result.verificationDetails,
      });
    } catch (error) {
      console.error('Verify backup error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to verify backup');
    }
  }
);

router.post(
  '/owner/backups/:id/restore',
  requireAuth,
  requireOwner,
  requirePermission('backups:restore'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid backup ID');
        return;
      }

      const parsed = restoreBackupSchema.safeParse(req.body || {});
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid restore request');
        return;
      }

      const result = await executeBackupRestoreWorkflow({
        backupId: id,
        mode: parsed.data.mode,
        confirmationPhrase: parsed.data.confirmationPhrase,
        actor: { id: req.authUser!.id, role: req.authUser!.role },
        ipAddress: req.ip || null,
      });

      if (!result.ok) {
        res.status(result.status).json({
          success: false,
          error: { code: result.code, message: result.error },
          message: result.error,
          restoreLog: 'restoreLog' in result ? result.restoreLog : undefined,
        });
        return;
      }

      res.json({
        success: true,
        restoreLog: result.restoreLog,
        summary: result.summary,
      });
    } catch (error) {
      console.error('Restore backup workflow error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to execute backup restore workflow');
    }
  }
);

router.delete(
  '/owner/backups/:id',
  requireAuth,
  requireOwner,
  requirePermission('backups:export'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid backup ID');
        return;
      }

      const result = await deleteBackupById({
        backupId: id,
        actor: { id: req.authUser!.id, role: req.authUser!.role },
        ipAddress: req.ip || null,
      });

      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }

      res.json({
        success: true,
        alreadyDeleted: result.alreadyDeleted,
        backup: result.backup,
      });
    } catch (error) {
      console.error('Delete backup error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to delete backup');
    }
  }
);

// ---------------------------------------------------------------------------
// Owner Cloudflare R2 Storage Management & System Health Overview
// ---------------------------------------------------------------------------

router.get(
  '/owner/storage-status',
  requireAuth,
  requireOwner,
  requirePermission('settings:manage'),
  async (_req, res) => {
    try {
      const summary = await getStorageStatusSummary();
      res.json({
        success: true,
        ...summary,
      });
    } catch (error) {
      console.error('Storage status error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load storage status');
    }
  }
);

router.post(
  '/owner/storage/cleanup-orphans',
  requireAuth,
  requireOwner,
  requirePermission('settings:manage'),
  async (req: AuthRequest, res) => {
    try {
      const result = await cleanupOrphanedAssets(
        { id: req.authUser!.id, role: req.authUser!.role },
        req.ip || null
      );
      res.json({
        success: true,
        ...result,
      });
    } catch (error) {
      console.error('Orphaned asset cleanup error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to clean up orphaned assets');
    }
  }
);

router.get(
  '/owner/system-health',
  requireAuth,
  requireOwner,
  requirePermission('settings:manage'),
  async (_req, res) => {
    try {
      const health = await getSystemHealthOverview();
      res.json({
        success: true,
        ...health,
      });
    } catch (error) {
      console.error('System health error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load system health overview');
    }
  }
);

export default router;
