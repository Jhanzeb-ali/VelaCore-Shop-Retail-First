import { z } from 'zod';
import {
  AUTOMATION_JOB_NAMES,
  NOTIFICATION_SEVERITIES,
  NOTIFICATION_TYPES,
} from '../../../shared/catalog.ts';
import { pkrAmountSchema } from './sales.ts';

export const listNotificationsQuerySchema = z.object({
  type: z.enum(['all', ...NOTIFICATION_TYPES]).default('all'),
  isRead: z.enum(['all', 'unread', 'read']).default('all'),
  severity: z.enum(['all', ...NOTIFICATION_SEVERITIES]).default('all'),
  q: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const markNotificationReadSchema = z.object({
  isRead: z.boolean().default(true),
});

export const cleanupNotificationsSchema = z.object({
  mode: z.enum(['expired', 'read_older']).default('expired'),
  scope: z.enum(['global', 'mine']).default('global'),
  olderThanDays: z.coerce.number().int().min(0).max(3650).optional(),
});

export const updateUserNotificationPreferencesSchema = z
  .object({
    inventoryEnabled: z.boolean().optional(),
    expiryEnabled: z.boolean().optional(),
    salesEnabled: z.boolean().optional(),
    returnsEnabled: z.boolean().optional(),
    refundsEnabled: z.boolean().optional(),
    customersEnabled: z.boolean().optional(),
    suppliersEnabled: z.boolean().optional(),
    accountingEnabled: z.boolean().optional(),
    systemEnabled: z.boolean().optional(),
    securityEnabled: z.boolean().optional(),
    dailySummaryEnabled: z.boolean().optional(),
    weeklySummaryEnabled: z.boolean().optional(),
  })
  .refine((val) => val.securityEnabled !== false, {
    message: 'Security notifications are mandatory and cannot be disabled',
    path: ['securityEnabled'],
  });

export const updateShopNotificationSettingsSchema = z.object({
  lowStockAlertEnabled: z.boolean().optional(),
  lowStockThresholdOverride: z.number().int().min(0).max(10000).nullable().optional(),
  expiryAlertDaysJson: z
    .array(z.number().int().min(1).max(365))
    .min(1, 'At least one expiry alert window is required')
    .max(8, 'Maximum 8 expiry alert windows allowed')
    .optional(),
  expiryAlertsEnabled: z.boolean().optional(),
  pendingRefundAlertHours: z.number().int().min(1).max(720).optional(),
  pendingRefundAlertsEnabled: z.boolean().optional(),
  customerBalanceThresholdPkr: pkrAmountSchema
    .refine((v) => v >= 0, 'Customer balance threshold cannot be negative')
    .optional(),
  customerOverdueDays: z.number().int().min(1).max(365).optional(),
  customerBalanceAlertsEnabled: z.boolean().optional(),
  supplierPaymentAlertDays: z.number().int().min(1).max(365).optional(),
  supplierBalanceThresholdPkr: pkrAmountSchema
    .refine((v) => v >= 0, 'Supplier balance threshold cannot be negative')
    .optional(),
  supplierAlertsEnabled: z.boolean().optional(),
  largeAdjustmentThresholdUnits: z.number().int().min(1).max(100000).optional(),
  largeStockLossThresholdPkr: pkrAmountSchema
    .refine((v) => v >= 0, 'Large stock loss threshold cannot be negative')
    .optional(),
  dailySummaryEnabled: z.boolean().optional(),
  weeklySummaryEnabled: z.boolean().optional(),
  dailySummaryTimeKarachi: z
    .string()
    .trim()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be in HH:MM 24-hour format')
    .optional(),
  weeklySummaryDayOfWeek: z.number().int().min(0).max(6).optional(),
  retentionDays: z.number().int().min(1).max(3650).optional(),
  optionalChannelsJson: z
    .object({
      emailEnabled: z.boolean(),
      smsEnabled: z.boolean(),
      whatsappEnabled: z.boolean(),
    })
    .optional(),
});

export const automationJobParamSchema = z.enum(AUTOMATION_JOB_NAMES);

export const runAutomationJobBodySchema = z.object({
  force: z.boolean().default(false),
});
