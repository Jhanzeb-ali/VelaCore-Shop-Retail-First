import { Router } from 'express';
import { requireAuth, requireOwner, type AuthRequest } from '../auth-middleware.ts';
import { requirePermission } from '../lib/auth/permissions.ts';
import {
  automationJobParamSchema,
  cleanupNotificationsSchema,
  listNotificationsQuerySchema,
  markNotificationReadSchema,
  runAutomationJobBodySchema,
  updateShopNotificationSettingsSchema,
  updateUserNotificationPreferencesSchema,
} from '../lib/validations/notifications.ts';
import {
  cleanupNotifications,
  getShopNotificationSettings,
  getUnreadNotificationCount,
  getUserNotificationPreferences,
  listUserNotifications,
  markAllNotificationsAsRead,
  markNotificationAsRead,
  updateShopNotificationSettings,
  updateUserNotificationPreferences,
} from '../services/notification.service.ts';
import {
  listScheduledJobRuns,
  runScheduledJob,
  verifyCronRequestSecret,
} from '../services/automation.service.ts';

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

function requireCronSecret(
  req: import('express').Request,
  res: import('express').Response,
  next: import('express').NextFunction
) {
  const check = verifyCronRequestSecret({
    authorization: req.header('authorization'),
    xCronSecret: req.header('x-cron-secret'),
  });
  if (!check.ok) {
    sendError(res, check.status, check.code, check.error);
    return;
  }
  next();
}

// ---------------------------------------------------------------------------
// Authenticated User Notifications (Role-Scoped)
// ---------------------------------------------------------------------------

router.get(
  '/notifications',
  requireAuth,
  requirePermission('notifications:read'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = listNotificationsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message || 'Invalid notification query'
        );
        return;
      }

      const result = await listUserNotifications(
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data
      );
      res.json({
        success: true,
        ...result,
      });
    } catch (error) {
      console.error('List notifications error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load notifications');
    }
  }
);

router.get(
  '/notifications/unread-count',
  requireAuth,
  requirePermission('notifications:read'),
  async (req: AuthRequest, res) => {
    try {
      const unreadCount = await getUnreadNotificationCount({
        id: req.authUser!.id,
        role: req.authUser!.role,
      });
      res.json({
        success: true,
        unreadCount,
      });
    } catch (error) {
      console.error('Unread count error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load unread notification count');
    }
  }
);

router.patch(
  '/notifications/:id/read',
  requireAuth,
  requirePermission('notifications:read'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid notification ID');
        return;
      }

      const parsed = markNotificationReadSchema.safeParse(req.body || {});
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid payload');
        return;
      }

      const result = await markNotificationAsRead(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        parsed.data.isRead
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }

      res.json({
        success: true,
        notification: result.notification,
        unreadCount: result.unreadCount,
      });
    } catch (error) {
      console.error('Mark notification read error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to update notification read status');
    }
  }
);

router.post(
  '/notifications/mark-all-read',
  requireAuth,
  requirePermission('notifications:read'),
  async (req: AuthRequest, res) => {
    try {
      const result = await markAllNotificationsAsRead({
        id: req.authUser!.id,
        role: req.authUser!.role,
      });
      res.json({
        success: true,
        ...result,
      });
    } catch (error) {
      console.error('Mark all notifications read error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to mark notifications as read');
    }
  }
);

router.post(
  '/notifications/cleanup',
  requireAuth,
  requirePermission('notifications:read'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = cleanupNotificationsSchema.safeParse(req.body || {});
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message || 'Invalid cleanup payload'
        );
        return;
      }

      if (req.authUser!.role !== 'owner' && parsed.data.scope === 'global') {
        sendError(
          res,
          403,
          'FORBIDDEN',
          'Forbidden: Only the Shop Owner can clean up shop-wide notifications'
        );
        return;
      }

      const result = await cleanupNotifications({
        actor: { id: req.authUser!.id, role: req.authUser!.role },
        mode: parsed.data.mode,
        scope: req.authUser!.role === 'owner' ? parsed.data.scope : 'mine',
        olderThanDays: parsed.data.olderThanDays,
        ipAddress: req.ip || null,
        triggeredBy: 'manual',
      });

      res.json({
        success: true,
        ...result,
      });
    } catch (error) {
      console.error('Cleanup notifications error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to clean up notifications');
    }
  }
);

// ---------------------------------------------------------------------------
// Per-User Notification Preferences
// ---------------------------------------------------------------------------

router.get(
  '/user/notification-preferences',
  requireAuth,
  requirePermission('notifications:preferences'),
  async (req: AuthRequest, res) => {
    try {
      const preferences = await getUserNotificationPreferences(
        req.authUser!.id,
        req.authUser!.role
      );
      res.json({
        success: true,
        preferences,
      });
    } catch (error) {
      console.error('Get user notification preferences error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load notification preferences');
    }
  }
);

router.patch(
  '/user/notification-preferences',
  requireAuth,
  requirePermission('notifications:preferences'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = updateUserNotificationPreferencesSchema.safeParse(req.body || {});
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message || 'Invalid preferences update'
        );
        return;
      }

      const preferences = await updateUserNotificationPreferences(
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data,
        req.ip || null
      );
      res.json({
        success: true,
        preferences,
      });
    } catch (error) {
      console.error('Update user notification preferences error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to update notification preferences');
    }
  }
);

// ---------------------------------------------------------------------------
// Owner Business Alert Thresholds & Manual Automation Operations
// ---------------------------------------------------------------------------

router.get(
  '/owner/notification-settings',
  requireAuth,
  requireOwner,
  requirePermission('notifications:manage_business'),
  async (_req, res) => {
    try {
      const result = await getShopNotificationSettings();
      res.json({
        success: true,
        ...result,
      });
    } catch (error) {
      console.error('Get owner notification settings error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load shop notification settings');
    }
  }
);

router.patch(
  '/owner/notification-settings',
  requireAuth,
  requireOwner,
  requirePermission('notifications:manage_business'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = updateShopNotificationSettingsSchema.safeParse(req.body || {});
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message || 'Invalid notification settings payload'
        );
        return;
      }

      const result = await updateShopNotificationSettings(
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data,
        req.ip || null
      );
      res.json({
        success: true,
        ...result,
      });
    } catch (error) {
      console.error('Update owner notification settings error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to update shop notification settings');
    }
  }
);

router.get(
  '/owner/automation/jobs',
  requireAuth,
  requireOwner,
  requirePermission('automation:run'),
  async (req, res) => {
    try {
      const limit = req.query.limit ? Number(req.query.limit) : 30;
      const result = await listScheduledJobRuns(Number.isFinite(limit) ? limit : 30);
      res.json({
        success: true,
        ...result,
      });
    } catch (error) {
      console.error('List automation jobs error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load scheduled job history');
    }
  }
);

router.post(
  '/owner/automation/jobs/:jobName/run',
  requireAuth,
  requireOwner,
  requirePermission('automation:run'),
  async (req: AuthRequest, res) => {
    try {
      const jobParsed = automationJobParamSchema.safeParse(req.params.jobName);
      if (!jobParsed.success) {
        sendError(res, 400, 'INVALID_JOB_NAME', 'Unsupported automation job name');
        return;
      }

      const bodyParsed = runAutomationJobBodySchema.safeParse(req.body || {});
      if (!bodyParsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid job options');
        return;
      }

      const result = await runScheduledJob(jobParsed.data, {
        triggeredBy: 'manual',
        triggeredByUserId: req.authUser!.id,
        ipAddress: req.ip || null,
        force: bodyParsed.data.force,
      });

      if (!result.ok) {
        res.status(result.status).json({
          success: false,
          error: { code: result.code, message: result.error },
          message: result.error,
          jobRun: result.jobRun,
        });
        return;
      }

      res.json({
        success: true,
        ...result,
      });
    } catch (error) {
      console.error('Manual automation job error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to run automation job');
    }
  }
);

// ---------------------------------------------------------------------------
// Serverless Cron-Protected Scheduled Automation Endpoints
// ---------------------------------------------------------------------------

function createCronJobHandler(jobName: import('../../shared/catalog.ts').AutomationJobName) {
  return async (req: import('express').Request, res: import('express').Response) => {
    try {
      const result = await runScheduledJob(jobName, {
        triggeredBy: 'cron',
        ipAddress: req.ip || null,
      });

      if (!result.ok) {
        res.status(result.status).json({
          success: false,
          error: { code: result.code, message: result.error },
          message: result.error,
          jobRun: result.jobRun,
        });
        return;
      }

      res.json({
        success: true,
        ...result,
      });
    } catch (error) {
      console.error(`Cron job ${jobName} failed:`, error);
      sendError(res, 500, 'INTERNAL_ERROR', `Failed to execute cron job ${jobName}`);
    }
  };
}

router.post('/internal/jobs/daily-scan', requireCronSecret, createCronJobHandler('daily-scan'));
router.post('/internal/jobs/weekly-summary', requireCronSecret, createCronJobHandler('weekly-summary'));
router.post('/internal/jobs/expiry-scan', requireCronSecret, createCronJobHandler('expiry-scan'));
router.post(
  '/internal/jobs/outstanding-balances',
  requireCronSecret,
  createCronJobHandler('outstanding-balances')
);
router.post(
  '/internal/jobs/notification-cleanup',
  requireCronSecret,
  createCronJobHandler('notification-cleanup')
);
router.post('/internal/jobs/daily-backup', requireCronSecret, createCronJobHandler('daily-backup'));
router.post('/internal/jobs/weekly-backup', requireCronSecret, createCronJobHandler('weekly-backup'));
router.post(
  '/internal/jobs/backup-cleanup',
  requireCronSecret,
  createCronJobHandler('backup-cleanup')
);

export default router;
