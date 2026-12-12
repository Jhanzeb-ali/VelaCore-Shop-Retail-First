import { desc, eq, inArray } from 'drizzle-orm';
import {
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
  type RuntimeDb,
} from '../../db/runtime.ts';
import { ensureShopDefaults } from '../format.ts';
import { writeAuditLog } from '../security.ts';
import { ensureShopNotificationDefaults } from './notification.service.ts';
import type { UpdateOwnerSettingsInput } from '../lib/validations/settings.ts';

const SENSITIVE_AUDIT_KEYS = new Set([
  'password',
  'passwordHash',
  'token',
  'tokenHash',
  'secret',
  'apiKey',
  'secretAccessKey',
  'cronSecret',
  'backupEncryptionKey',
]);

export function sanitizeAuditPayload(obj: Record<string, unknown> | null | undefined) {
  if (!obj || typeof obj !== 'object') return obj ?? null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SENSITIVE_AUDIT_KEYS.has(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = v;
    }
  }
  return out;
}

export async function getOwnerSettingsHub() {
  await ensureShopDefaults();
  const db = getRuntimeDb();
  const { auditLogs, shopSettings, users } = getRuntimeTables();
  const [notifSettings, [settingsRow], recentSettingsLogs] = await Promise.all([
    ensureShopNotificationDefaults(),
    db.select().from(shopSettings).limit(1),
    db
      .select({
        id: auditLogs.id,
        action: auditLogs.action,
        entityType: auditLogs.entityType,
        previousValues: auditLogs.previousValues,
        newValues: auditLogs.newValues,
        ipAddress: auditLogs.ipAddress,
        createdAt: auditLogs.createdAt,
        userName: users.fullName,
      })
      .from(auditLogs)
      .leftJoin(users, eq(auditLogs.userId, users.id))
      .where(
        inArray(auditLogs.action, [
          'SETTINGS_UPDATED',
          'INVOICE_SETTINGS_UPDATED',
          'NOTIFICATION_SETTINGS_UPDATED',
        ])
      )
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(20),
  ]);

  return {
    settings: settingsRow,
    notificationSettings: notifSettings,
    lockedPolicies: {
      currency: 'PKR',
      timezone: 'Asia/Karachi',
      negativeStockAllowed: false,
      historicalInvoicesImmutable: true,
      sellerReturnApprovalNotRequired: true,
    },
    recentSettingsAuditLogs: recentSettingsLogs,
  };
}

export async function updateOwnerSettings(
  actor: { id: number; role: string },
  input: UpdateOwnerSettingsInput,
  ipAddress?: string | null
) {
  if (actor.role !== 'owner') {
    return {
      ok: false as const,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Forbidden: Only the Shop Owner can modify system settings',
    };
  }

  // Forward-only / invariant integrity guards
  if (input.currency && input.currency.toUpperCase() !== 'PKR') {
    return {
      ok: false as const,
      status: 400,
      code: 'CURRENCY_LOCKED',
      error: 'Base ledger currency is locked to PKR to protect historical financial records.',
    };
  }

  if (input.timezone && input.timezone !== 'Asia/Karachi') {
    return {
      ok: false as const,
      status: 400,
      code: 'TIMEZONE_LOCKED',
      error: 'Business reporting timezone is locked to Asia/Karachi.',
    };
  }

  if (input.allowNegativeStock === true) {
    return {
      ok: false as const,
      status: 400,
      code: 'NEGATIVE_STOCK_DISALLOWED',
      error:
        'Negative stock cannot be enabled because VelaCore batch & WAC inventory rules enforce strict stock availability.',
    };
  }

  await ensureShopDefaults();
  await ensureShopNotificationDefaults();
  const db = getRuntimeDb();
  const { shopNotificationSettings, shopSettings } = getRuntimeTables();
  const [current] = await db.select().from(shopSettings).limit(1);

  const nextPaymentMethods = input.paymentMethods
    ? Array.from(new Set(input.paymentMethods.map((m) => m.trim()).filter(Boolean)))
    : current.paymentMethods;

  if (nextPaymentMethods.length === 0) {
    return {
      ok: false as const,
      status: 400,
      code: 'INVALID_PAYMENT_METHODS',
      error: 'At least one active payment method is required',
    };
  }

  const nextDefaultPaymentMethod =
    input.defaultPaymentMethod ??
    (nextPaymentMethods.includes(current.defaultPaymentMethod)
      ? current.defaultPaymentMethod
      : nextPaymentMethods[0]);

  if (!nextPaymentMethods.includes(nextDefaultPaymentMethod)) {
    return {
      ok: false as const,
      status: 400,
      code: 'INVALID_DEFAULT_PAYMENT_METHOD',
      error: `Default payment method "${nextDefaultPaymentMethod}" must be included in enabled payment methods.`,
    };
  }

  const nextRefundMethods = input.supportedRefundMethods
    ? Array.from(new Set(input.supportedRefundMethods))
    : current.supportedRefundMethods;

  const [updated] = await runInRuntimeTransaction(async (tx) => {
    const [row] = await tx
      .update(shopSettings)
      .set({
        appName: input.appName ?? current.appName,
        defaultDashboardPreset: input.defaultDashboardPreset ?? current.defaultDashboardPreset,
        shopName: input.shopName ?? current.shopName,
        shopLogoUrl: input.shopLogoUrl !== undefined ? input.shopLogoUrl : current.shopLogoUrl,
        contactNumber: input.contactNumber ?? current.contactNumber,
        shopEmail: input.shopEmail !== undefined ? input.shopEmail : current.shopEmail,
        shopAddress: input.shopAddress ?? current.shopAddress,
        loginWelcomeSubtitle:
          input.loginWelcomeSubtitle !== undefined
            ? input.loginWelcomeSubtitle
            : current.loginWelcomeSubtitle,
        themePreference: input.themePreference ?? current.themePreference,
        currencyDisplayFormat: input.currencyDisplayFormat ?? current.currencyDisplayFormat,
        dateFormat: input.dateFormat ?? current.dateFormat,
        defaultInvoiceLayout: input.defaultInvoiceLayout ?? current.defaultInvoiceLayout,
        thermalPaperWidth: input.thermalPaperWidth ?? current.thermalPaperWidth,
        thankYouMessage: input.thankYouMessage ?? current.thankYouMessage,
        invoiceFooter: input.invoiceFooter ?? current.invoiceFooter,
        returnPolicy: input.returnPolicy ?? current.returnPolicy,
        showSkuOnInvoice: input.showSkuOnInvoice ?? current.showSkuOnInvoice,
        showSellerOnInvoice: input.showSellerOnInvoice ?? current.showSellerOnInvoice,
        showReturnPolicyOnInvoice:
          input.showReturnPolicyOnInvoice ?? current.showReturnPolicyOnInvoice,
        defaultLowStockLevel: input.defaultLowStockLevel ?? current.defaultLowStockLevel,
        allowNegativeStock: false,
        batchTrackingDefault: input.batchTrackingDefault ?? current.batchTrackingDefault,
        expiryTrackingDefault: input.expiryTrackingDefault ?? current.expiryTrackingDefault,
        stockCountDiscrepancyNoteRequired:
          input.stockCountDiscrepancyNoteRequired ?? current.stockCountDiscrepancyNoteRequired,
        sellerMaxDiscountPercent:
          input.sellerMaxDiscountPercent ?? current.sellerMaxDiscountPercent,
        allowSellerPriceOverride:
          input.allowSellerPriceOverride ?? current.allowSellerPriceOverride,
        paymentMethods: nextPaymentMethods,
        defaultPaymentMethod: nextDefaultPaymentMethod,
        customerSelectionOptional:
          input.customerSelectionOptional ?? current.customerSelectionOptional,
        defaultWalkInCustomerEnabled:
          input.defaultWalkInCustomerEnabled ?? current.defaultWalkInCustomerEnabled,
        autoPrintReceipt: input.autoPrintReceipt ?? current.autoPrintReceipt,
        posSearchMode: input.posSearchMode ?? current.posSearchMode,
        supportedRefundMethods: nextRefundMethods,
        refundReminderHours: input.refundReminderHours ?? current.refundReminderHours,
        sessionTimeoutMinutes: input.sessionTimeoutMinutes ?? current.sessionTimeoutMinutes,
        maxLoginAttempts: input.maxLoginAttempts ?? current.maxLoginAttempts,
        autoBackupEnabled: input.autoBackupEnabled ?? current.autoBackupEnabled,
        autoBackupFrequency: input.autoBackupFrequency ?? current.autoBackupFrequency,
        backupRetentionDays: input.backupRetentionDays ?? current.backupRetentionDays,
        updatedAt: new Date(),
      })
      .where(eq(shopSettings.id, current.id))
      .returning();

    // Synchronize pending refund reminder hours with Phase 12 shop_notification_settings
    if (input.refundReminderHours !== undefined) {
      await tx
        .update(shopNotificationSettings)
        .set({
          pendingRefundAlertHours: input.refundReminderHours,
          updatedBy: actor.id,
          updatedAt: new Date(),
        });
    }

    await writeAuditLog(
      {
        userId: actor.id,
        userRole: actor.role,
        action: 'SETTINGS_UPDATED',
        entityType: 'shop_settings',
        entityId: current.id,
        previousValues: sanitizeAuditPayload({
          category: input.category || 'all',
          ...(current as unknown as Record<string, unknown>),
        }),
        newValues: sanitizeAuditPayload({
          category: input.category || 'all',
          ...(row as unknown as Record<string, unknown>),
        }),
        ipAddress: ipAddress || null,
      },
      tx as unknown as RuntimeDb
    );

    return [row];
  });

  return {
    ok: true as const,
    settings: updated,
  };
}
