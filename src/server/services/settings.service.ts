import { and, asc, desc, eq, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import {
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
  type RuntimeDb,
} from '../../db/runtime.ts';
import { ensurePlatformDefaults, ensureShopDefaults } from '../format.ts';
import { writeAuditLog } from '../security.ts';
import { ensureShopNotificationDefaults } from './notification.service.ts';
import { assertShopActiveForWrite, ShopAccessError } from './shop-scope.service.ts';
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

const SELLER_REDACTED_AUDIT_KEYS = new Set([
  ...SENSITIVE_AUDIT_KEYS,
  'purchasePricePaisa',
  'purchasePricePkr',
  'unitCostSnapshotPaisa',
  'unitCostPaisa',
  'totalCostPaisa',
  'totalCostSnapshotPaisa',
  'weightedAverageCostPaisa',
  'wacPaisa',
  'estimatedOrderCostPaisa',
  'estimatedLineCostPaisa',
  'referenceUnitCostPaisa',
  'lastPurchasePricePaisa',
  'remainingCostValuePaisa',
  'unitPurchaseCostPaisa',
  'cogsPaisa',
  'grossProfitPaisa',
  'profitPaisa',
  'totalPurchaseAmountPaisa',
  'supplierId',
  'supplierName',
  'purchaseId',
  'purchaseNumber',
  'ipAddress',
  'userAgent',
  'passwordMustChange',
]);

const SELLER_ALLOWED_AUDIT_ENTITIES = [
  'order',
  'return',
  'refund',
  'invoice',
  'payment',
  'payment_receipt',
  'customer',
  'product',
  'category',
  'stock_count',
  'inventory_movement',
] as const;

const SELLER_BLOCKED_AUDIT_ACTIONS = [
  'CROSS_SHOP_ACCESS_DENIED',
  'SETTINGS_UPDATED',
  'INVOICE_SETTINGS_UPDATED',
  'NOTIFICATION_SETTINGS_UPDATED',
  'SHOP_NOTIFICATION_SETTINGS_UPDATED',
  'SHOP_CREATED',
  'SHOP_UPDATED',
  'SHOP_STATUS_UPDATED',
  'BACKUP_CREATED',
  'BACKUP_EXPORTED',
  'BACKUP_RESTORED',
  'BACKUP_VERIFIED',
  'RESTORE_VERIFIED',
  'CRM_EXPORT_GENERATED',
  'REPORT_EXPORTED',
  'OWNER_REAUTH_FAILED',
  'OWNER_ACTION_CONFIRMED',
  'LOGIN_SUCCESS',
  'LOGIN_FAILED',
  'LOGIN_LOCKED',
  'LOGOUT',
  'LOGOUT_ALL',
  'USER_CREATED',
  'SELLER_CREATED',
  'SELLER_UPDATED',
  'SELLER_PASSWORD_RESET',
  'PURCHASE_CREATED',
  'PURCHASE_RECEIVED',
  'PURCHASE_CANCELLED',
  'PURCHASE_PAYMENT_RECORDED',
  'EXPENSE_CREATED',
  'EXPENSE_PAYMENT_RECORDED',
  'JOURNAL_ENTRY_POSTED',
  'SCHEDULED_JOB_STARTED',
  'SCHEDULED_JOB_COMPLETED',
  'SCHEDULED_JOB_FAILED',
] as const;

function redactSellerAuditPayload(value: unknown): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (Array.isArray(value)) {
    return value.map((item) => redactSellerAuditPayload(item));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SELLER_REDACTED_AUDIT_KEYS.has(k)) {
        continue;
      }
      out[k] = redactSellerAuditPayload(v);
    }
    return out;
  }
  return value;
}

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

export async function getOwnerSettingsHub(shopId?: number | null) {
  const db = getRuntimeDb();
  const { auditLogs, platformSettings, shopSettings, shops, users } = getRuntimeTables();

  const targetShopId: number | null =
    shopId && Number.isInteger(shopId) && shopId > 0 ? shopId : null;

  await ensurePlatformDefaults();
  if (targetShopId) {
    await ensureShopDefaults(targetShopId);
  }

  const [notifSettings, [platformRow], settingsRows, shopRows, allShops, recentSettingsLogs] =
    await Promise.all([
      targetShopId ? ensureShopNotificationDefaults(undefined, targetShopId) : Promise.resolve(null),
      db.select().from(platformSettings).limit(1),
      targetShopId
        ? db.select().from(shopSettings).where(eq(shopSettings.shopId, targetShopId)).limit(1)
        : Promise.resolve([]),
      targetShopId
        ? db.select().from(shops).where(eq(shops.id, targetShopId)).limit(1)
        : Promise.resolve([]),
      db
        .select({
          id: shops.id,
          code: shops.code,
          name: shops.name,
          status: shops.status,
          city: shops.city,
          area: shops.area,
          isPrimary: shops.isPrimary,
        })
        .from(shops)
        .where(ne(shops.status, 'archived')),
      db
        .select({
          id: auditLogs.id,
          shopId: auditLogs.shopId,
          shopCode: shops.code,
          shopName: shops.name,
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
        .leftJoin(shops, eq(auditLogs.shopId, shops.id))
        .where(
          and(
            inArray(auditLogs.action, [
              'SETTINGS_UPDATED',
              'INVOICE_SETTINGS_UPDATED',
              'NOTIFICATION_SETTINGS_UPDATED',
              'SHOP_NOTIFICATION_SETTINGS_UPDATED',
            ]),
            targetShopId
              ? or(eq(auditLogs.shopId, targetShopId), isNull(auditLogs.shopId))
              : isNull(auditLogs.shopId)
          )
        )
        .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
        .limit(20),
    ]);

  const settingsRow = settingsRows[0] ?? null;
  const shopRow = shopRows[0] ?? null;

  const platformSummary = platformRow
    ? {
        id: platformRow.id,
        shopId: null,
        appName: platformRow.appName,
        loginWelcomeSubtitle: platformRow.loginWelcomeSubtitle,
        shopName: '',
        shopLogoUrl: null,
        contactNumber: '',
        shopEmail: null,
        shopAddress: '',
        currency: platformRow.currency,
        timezone: platformRow.timezone,
        currencyDisplayFormat: platformRow.currencyDisplayFormat,
        dateFormat: platformRow.dateFormat,
        themePreference: platformRow.themePreference,
        defaultDashboardPreset: platformRow.defaultDashboardPreset,
        sessionTimeoutMinutes: platformRow.sessionTimeoutMinutes,
        maxLoginAttempts: platformRow.maxLoginAttempts,
        autoBackupEnabled: platformRow.autoBackupEnabled,
        autoBackupFrequency: platformRow.autoBackupFrequency,
        backupRetentionDays: platformRow.backupRetentionDays,
        udharLateChargeEnabled: platformRow.udharLateChargeEnabled,
        udharGraceDays: platformRow.udharGraceDays,
        udharChargeFrequency: platformRow.udharChargeFrequency,
        udharChargeRateBps: platformRow.udharChargeRateBps,
        udharChargePercent: Number(((platformRow.udharChargeRateBps ?? 500) / 100).toFixed(2)),
        invoiceFooter: 'Thank you for shopping with VelaCore!',
        returnPolicy: 'Valid returns accepted within 7 days with original invoice.',
        thankYouMessage: 'Thank you for shopping with VelaCore!',
        defaultInvoiceLayout: 'classic' as const,
        thermalPaperWidth: '80mm' as const,
        showSkuOnInvoice: true,
        showSellerOnInvoice: true,
        showReturnPolicyOnInvoice: true,
        defaultLowStockLevel: 5,
        allowNegativeStock: false,
        batchTrackingDefault: true,
        expiryTrackingDefault: true,
        stockCountDiscrepancyNoteRequired: true,
        sellerMaxDiscountPercent: 0,
        allowSellerPriceOverride: false,
        paymentMethods: ['Cash', 'Bank Transfer', 'Digital Payment'],
        defaultPaymentMethod: 'Cash',
        customerSelectionOptional: true,
        defaultWalkInCustomerEnabled: true,
        autoPrintReceipt: false,
        posSearchMode: 'instant' as const,
        supportedRefundMethods: [
          'cash',
          'bank_transfer',
          'digital_payment',
          'store_credit',
          'balance_adjustment',
        ],
        refundReminderHours: 24,
        updatedAt: platformRow.updatedAt,
      }
    : null;

  const mergedSettings = settingsRow
    ? {
        ...settingsRow,
        ...(platformRow
          ? {
              appName: platformRow.appName,
              loginWelcomeSubtitle: platformRow.loginWelcomeSubtitle,
              currency: platformRow.currency,
              timezone: platformRow.timezone,
              currencyDisplayFormat: platformRow.currencyDisplayFormat,
              dateFormat: platformRow.dateFormat,
              themePreference: platformRow.themePreference,
              defaultDashboardPreset: platformRow.defaultDashboardPreset,
              sessionTimeoutMinutes: platformRow.sessionTimeoutMinutes,
              maxLoginAttempts: platformRow.maxLoginAttempts,
              autoBackupEnabled: platformRow.autoBackupEnabled,
              autoBackupFrequency: platformRow.autoBackupFrequency,
              backupRetentionDays: platformRow.backupRetentionDays,
              udharLateChargeEnabled: platformRow.udharLateChargeEnabled,
              udharGraceDays: platformRow.udharGraceDays,
              udharChargeFrequency: platformRow.udharChargeFrequency,
              udharChargeRateBps: platformRow.udharChargeRateBps,
              udharChargePercent: Number(((platformRow.udharChargeRateBps ?? 500) / 100).toFixed(2)),
            }
          : {}),
      }
    : platformSummary;

  return {
    shopId: targetShopId ? (shopRow?.id ?? settingsRow?.shopId ?? targetShopId) : null,
    scopeMode: targetShopId ? ('single' as const) : ('all' as const),
    shop: shopRow ?? null,
    shops: allShops,
    platformSettings: platformRow ?? null,
    shopSettings: settingsRow,
    settings: mergedSettings,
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
  ipAddress?: string | null,
  shopId?: number | null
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

  const GLOBAL_ONLY_CATEGORIES = new Set(['general', 'regional', 'udhar', 'security', 'backup']);
  const SHOP_SCOPED_CATEGORIES = new Set([
    'shop_info',
    'invoice',
    'inventory',
    'pos',
    'returns',
  ]);

  const hasGlobalPlatformFields =
    input.appName !== undefined ||
    input.loginWelcomeSubtitle !== undefined ||
    input.currencyDisplayFormat !== undefined ||
    input.dateFormat !== undefined ||
    input.themePreference !== undefined ||
    input.defaultDashboardPreset !== undefined ||
    input.sessionTimeoutMinutes !== undefined ||
    input.maxLoginAttempts !== undefined ||
    input.autoBackupEnabled !== undefined ||
    input.autoBackupFrequency !== undefined ||
    input.backupRetentionDays !== undefined ||
    input.udharLateChargeEnabled !== undefined ||
    input.udharGraceDays !== undefined ||
    input.udharChargeFrequency !== undefined ||
    input.udharChargePercent !== undefined;

  const hasShopScopedFields =
    input.shopName !== undefined ||
    input.contactNumber !== undefined ||
    input.shopEmail !== undefined ||
    input.shopAddress !== undefined ||
    input.shopLogoUrl !== undefined ||
    input.defaultInvoiceLayout !== undefined ||
    input.thermalPaperWidth !== undefined ||
    input.thankYouMessage !== undefined ||
    input.invoiceFooter !== undefined ||
    input.returnPolicy !== undefined ||
    input.showSkuOnInvoice !== undefined ||
    input.showSellerOnInvoice !== undefined ||
    input.showReturnPolicyOnInvoice !== undefined ||
    input.defaultLowStockLevel !== undefined ||
    input.batchTrackingDefault !== undefined ||
    input.expiryTrackingDefault !== undefined ||
    input.stockCountDiscrepancyNoteRequired !== undefined ||
    input.sellerMaxDiscountPercent !== undefined ||
    input.allowSellerPriceOverride !== undefined ||
    input.paymentMethods !== undefined ||
    input.defaultPaymentMethod !== undefined ||
    input.customerSelectionOptional !== undefined ||
    input.defaultWalkInCustomerEnabled !== undefined ||
    input.autoPrintReceipt !== undefined ||
    input.posSearchMode !== undefined ||
    input.supportedRefundMethods !== undefined ||
    input.refundReminderHours !== undefined;

  if (input.category && GLOBAL_ONLY_CATEGORIES.has(input.category) && hasShopScopedFields) {
    return {
      ok: false as const,
      status: 400,
      code: 'MIXED_SETTINGS_SCOPE',
      error: `Global settings category "${input.category}" cannot modify branch-specific shop fields.`,
    };
  }

  if (input.category && SHOP_SCOPED_CATEGORIES.has(input.category) && hasGlobalPlatformFields) {
    return {
      ok: false as const,
      status: 400,
      code: 'MIXED_SETTINGS_SCOPE',
      error: `Branch settings category "${input.category}" cannot modify global platform settings.`,
    };
  }

  const isShopScopedUpdate =
    hasShopScopedFields ||
    (input.category !== undefined && SHOP_SCOPED_CATEGORIES.has(input.category)) ||
    (input.category === 'all' && !hasGlobalPlatformFields) ||
    (input.category === 'branding' && input.shopLogoUrl !== undefined);

  const db = getRuntimeDb();
  const { platformSettings, shopNotificationSettings, shopSettings, shops } = getRuntimeTables();

  if (!isShopScopedUpdate) {
    await ensurePlatformDefaults();
    const [currentPlatform] = await db.select().from(platformSettings).limit(1);
    if (!currentPlatform) {
      return {
        ok: false as const,
        status: 500,
        code: 'PLATFORM_SETTINGS_MISSING',
        error: 'Platform settings could not be initialized.',
      };
    }

    const updatedPlatform = await runInRuntimeTransaction(async (tx) => {
      const now = new Date();
      const [pRow] = await tx
        .update(platformSettings)
        .set({
          appName: input.appName ?? currentPlatform.appName,
          loginWelcomeSubtitle:
            input.loginWelcomeSubtitle !== undefined
              ? input.loginWelcomeSubtitle
              : currentPlatform.loginWelcomeSubtitle,
          themePreference: input.themePreference ?? currentPlatform.themePreference,
          currencyDisplayFormat:
            input.currencyDisplayFormat ?? currentPlatform.currencyDisplayFormat,
          dateFormat: input.dateFormat ?? currentPlatform.dateFormat,
          defaultDashboardPreset:
            input.defaultDashboardPreset ?? currentPlatform.defaultDashboardPreset,
          sessionTimeoutMinutes:
            input.sessionTimeoutMinutes ?? currentPlatform.sessionTimeoutMinutes,
          maxLoginAttempts: input.maxLoginAttempts ?? currentPlatform.maxLoginAttempts,
          autoBackupEnabled: input.autoBackupEnabled ?? currentPlatform.autoBackupEnabled,
          autoBackupFrequency: input.autoBackupFrequency ?? currentPlatform.autoBackupFrequency,
          backupRetentionDays: input.backupRetentionDays ?? currentPlatform.backupRetentionDays,
          udharLateChargeEnabled:
            input.udharLateChargeEnabled ?? currentPlatform.udharLateChargeEnabled,
          udharGraceDays: input.udharGraceDays ?? currentPlatform.udharGraceDays,
          udharChargeFrequency:
            input.udharChargeFrequency ?? currentPlatform.udharChargeFrequency,
          udharChargeRateBps:
            input.udharChargePercent !== undefined
              ? Math.round(input.udharChargePercent * 100)
              : currentPlatform.udharChargeRateBps,
          updatedAt: now,
        })
        .where(eq(platformSettings.id, currentPlatform.id))
        .returning();

      await writeAuditLog(
        {
          shopId: null,
          userId: actor.id,
          userRole: actor.role,
          action: 'SETTINGS_UPDATED',
          entityType: 'platform_settings',
          entityId: currentPlatform.id,
          previousValues: sanitizeAuditPayload({
            shopId: null,
            category: input.category || 'platform',
            ...(currentPlatform as unknown as Record<string, unknown>),
          }),
          newValues: sanitizeAuditPayload({
            shopId: null,
            category: input.category || 'platform',
            ...(pRow as unknown as Record<string, unknown>),
          }),
          ipAddress: ipAddress || null,
        },
        tx as unknown as RuntimeDb
      );

      return pRow;
    });

    const explicitHubShopId =
      input.shopId && input.shopId > 0
        ? input.shopId
        : shopId && Number.isInteger(shopId) && shopId > 0
          ? shopId
          : null;
    let displayShopSettings = null;
    if (explicitHubShopId) {
      const [sRow] = await db
        .select()
        .from(shopSettings)
        .where(eq(shopSettings.shopId, explicitHubShopId))
        .limit(1);
      displayShopSettings = sRow ?? null;
    }

    const mergedSettings = displayShopSettings
      ? {
          ...displayShopSettings,
          appName: updatedPlatform.appName,
          loginWelcomeSubtitle: updatedPlatform.loginWelcomeSubtitle,
          currency: updatedPlatform.currency,
          timezone: updatedPlatform.timezone,
          currencyDisplayFormat: updatedPlatform.currencyDisplayFormat,
          dateFormat: updatedPlatform.dateFormat,
          themePreference: updatedPlatform.themePreference,
          defaultDashboardPreset: updatedPlatform.defaultDashboardPreset,
          sessionTimeoutMinutes: updatedPlatform.sessionTimeoutMinutes,
          maxLoginAttempts: updatedPlatform.maxLoginAttempts,
          autoBackupEnabled: updatedPlatform.autoBackupEnabled,
          autoBackupFrequency: updatedPlatform.autoBackupFrequency,
          backupRetentionDays: updatedPlatform.backupRetentionDays,
          udharLateChargeEnabled: updatedPlatform.udharLateChargeEnabled,
          udharGraceDays: updatedPlatform.udharGraceDays,
          udharChargeFrequency: updatedPlatform.udharChargeFrequency,
          udharChargeRateBps: updatedPlatform.udharChargeRateBps,
          udharChargePercent: Number(
            ((updatedPlatform.udharChargeRateBps ?? 500) / 100).toFixed(2)
          ),
        }
      : {
          ...updatedPlatform,
          udharChargePercent: Number(
            ((updatedPlatform.udharChargeRateBps ?? 500) / 100).toFixed(2)
          ),
          shopId: null,
          shopName: '',
          contactNumber: '',
          shopAddress: '',
          shopLogoUrl: null,
        };

    return {
      ok: true as const,
      shopId: explicitHubShopId,
      settings: mergedSettings,
      platformSettings: updatedPlatform,
      shopSettings: displayShopSettings,
    };
  }

  const targetShopId =
    input.shopId && input.shopId > 0
      ? input.shopId
      : shopId && Number.isInteger(shopId) && shopId > 0
        ? shopId
        : null;

  if (!targetShopId) {
    return {
      ok: false as const,
      status: 400,
      code: 'SHOP_REQUIRED_FOR_WRITE',
      error: 'Please select a specific active branch before modifying branch settings.',
    };
  }

  if (hasGlobalPlatformFields) {
    return {
      ok: false as const,
      status: 400,
      code: 'MIXED_SETTINGS_SCOPE',
      error:
        'Branch settings updates cannot modify global platform settings. Save global and branch settings separately.',
    };
  }

  try {
    await assertShopActiveForWrite(db, targetShopId, actor);
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.status, code: err.code, error: err.message };
    }
    throw err;
  }

  await ensureShopDefaults(targetShopId);
  await ensureShopNotificationDefaults(undefined, targetShopId);

  const [[currentShop], [current], [currentPlatform]] = await Promise.all([
    db.select().from(shops).where(eq(shops.id, targetShopId)).limit(1),
    db.select().from(shopSettings).where(eq(shopSettings.shopId, targetShopId)).limit(1),
    db.select().from(platformSettings).limit(1),
  ]);

  if (!currentShop || !current) {
    return {
      ok: false as const,
      status: 404,
      code: 'SHOP_NOT_FOUND',
      error: `Shop #${targetShopId} settings were not found.`,
    };
  }

  const cleanInputShopName =
    input.shopName !== undefined ? input.shopName.trim().replace(/\s+/g, ' ') : undefined;

  if (cleanInputShopName !== undefined) {
    const norm = cleanInputShopName.toLowerCase();
    const [dup] = await db
      .select({ id: shops.id })
      .from(shops)
      .where(and(eq(shops.normalizedName, norm), ne(shops.id, targetShopId)))
      .limit(1);
    if (dup) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SHOP_NAME',
        error: `Another shop named "${cleanInputShopName}" already exists.`,
      };
    }
  }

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

  const updatedShopSettings = await runInRuntimeTransaction(async (tx) => {
    const now = new Date();
    const [row] = await tx
      .update(shopSettings)
      .set({
        shopName: cleanInputShopName ?? current.shopName,
        shopLogoUrl: input.shopLogoUrl !== undefined ? input.shopLogoUrl : current.shopLogoUrl,
        contactNumber: input.contactNumber ?? current.contactNumber,
        shopEmail: input.shopEmail !== undefined ? input.shopEmail : current.shopEmail,
        shopAddress: input.shopAddress ?? current.shopAddress,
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
        updatedAt: now,
      })
      .where(eq(shopSettings.id, current.id))
      .returning();

    if (
      cleanInputShopName !== undefined ||
      input.contactNumber !== undefined ||
      input.shopEmail !== undefined ||
      input.shopAddress !== undefined
    ) {
      const nextShopName = cleanInputShopName || currentShop.name;
      await tx
        .update(shops)
        .set({
          name: nextShopName,
          normalizedName: nextShopName.toLowerCase(),
          phone: input.contactNumber ?? currentShop.phone,
          email: input.shopEmail !== undefined ? input.shopEmail : currentShop.email,
          address: input.shopAddress ?? currentShop.address,
          updatedAt: now,
        })
        .where(eq(shops.id, targetShopId));
    }

    // Synchronize pending refund reminder hours with shop_notification_settings for this shop ONLY
    if (input.refundReminderHours !== undefined) {
      await tx
        .update(shopNotificationSettings)
        .set({
          pendingRefundAlertHours: input.refundReminderHours,
          updatedBy: actor.id,
          updatedAt: now,
        })
        .where(eq(shopNotificationSettings.shopId, targetShopId));
    }

    await writeAuditLog(
      {
        shopId: targetShopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'SETTINGS_UPDATED',
        entityType: 'shop_settings',
        entityId: current.id,
        previousValues: sanitizeAuditPayload({
          shopId: targetShopId,
          category: input.category || 'branch',
          ...(current as unknown as Record<string, unknown>),
        }),
        newValues: sanitizeAuditPayload({
          shopId: targetShopId,
          category: input.category || 'branch',
          ...(row as unknown as Record<string, unknown>),
        }),
        ipAddress: ipAddress || null,
      },
      tx as unknown as RuntimeDb
    );

    return row;
  });

  const mergedSettings = currentPlatform
    ? {
        ...updatedShopSettings,
        appName: currentPlatform.appName,
        loginWelcomeSubtitle: currentPlatform.loginWelcomeSubtitle,
        currency: currentPlatform.currency,
        timezone: currentPlatform.timezone,
        currencyDisplayFormat: currentPlatform.currencyDisplayFormat,
        dateFormat: currentPlatform.dateFormat,
        themePreference: currentPlatform.themePreference,
        defaultDashboardPreset: currentPlatform.defaultDashboardPreset,
        sessionTimeoutMinutes: currentPlatform.sessionTimeoutMinutes,
        maxLoginAttempts: currentPlatform.maxLoginAttempts,
        autoBackupEnabled: currentPlatform.autoBackupEnabled,
        autoBackupFrequency: currentPlatform.autoBackupFrequency,
        backupRetentionDays: currentPlatform.backupRetentionDays,
        udharLateChargeEnabled: currentPlatform.udharLateChargeEnabled,
        udharGraceDays: currentPlatform.udharGraceDays,
        udharChargeFrequency: currentPlatform.udharChargeFrequency,
        udharChargeRateBps: currentPlatform.udharChargeRateBps,
        udharChargePercent: Number(
          ((currentPlatform.udharChargeRateBps ?? 500) / 100).toFixed(2)
        ),
      }
    : updatedShopSettings;

  return {
    ok: true as const,
    shopId: targetShopId,
    settings: mergedSettings,
    platformSettings: currentPlatform ?? null,
    shopSettings: updatedShopSettings,
  };
}

export async function listAuditLogs(params: {
  actor: { id: number; role: 'owner' | 'seller'; assignedShopId?: number | null };
  shopId?: number | null;
  shopIds?: number[] | null;
  entityType?: string;
  action?: string;
  q?: string;
  limit?: number;
  ipAddress?: string | null;
}) {
  const db = getRuntimeDb();
  const { auditLogs, shops, users } = getRuntimeTables();
  const conditions: SQL[] = [];
  const isSeller = params.actor.role === 'seller';

  if (isSeller) {
    const assignedShopId = params.actor.assignedShopId ?? null;
    if (!assignedShopId || !Number.isInteger(assignedShopId) || assignedShopId <= 0) {
      throw new ShopAccessError(
        403,
        'SHOP_NOT_ASSIGNED',
        'No active shop is assigned to this shopkeeper account.'
      );
    }
    if (params.shopId && params.shopId !== assignedShopId) {
      await writeAuditLog({
        shopId: assignedShopId,
        userId: params.actor.id,
        userRole: params.actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'audit_log',
        entityId: 'list',
        newValues: { requestedShopId: params.shopId, actorShopId: assignedShopId },
        ipAddress: params.ipAddress ?? null,
      }).catch(() => {});
      throw new ShopAccessError(
        403,
        'CROSS_SHOP_ACCESS_DENIED',
        'Access denied: Shopkeepers can only view activity logs for their assigned shop.'
      );
    }
    conditions.push(eq(auditLogs.shopId, assignedShopId));
    conditions.push(inArray(auditLogs.entityType, [...SELLER_ALLOWED_AUDIT_ENTITIES]));
    conditions.push(
      sql`${auditLogs.action} NOT IN (${sql.join(
        SELLER_BLOCKED_AUDIT_ACTIONS.map((a) => sql`${a}`),
        sql`, `
      )})`
    );

    if (
      params.entityType &&
      params.entityType !== 'all' &&
      !(SELLER_ALLOWED_AUDIT_ENTITIES as readonly string[]).includes(params.entityType)
    ) {
      throw new ShopAccessError(
        403,
        'FORBIDDEN_AUDIT_SCOPE',
        'Access denied: Shopkeepers cannot view administrative, purchase, expense, or security audit logs.'
      );
    }
    if (
      params.action &&
      params.action !== 'all' &&
      (SELLER_BLOCKED_AUDIT_ACTIONS as readonly string[]).includes(params.action)
    ) {
      throw new ShopAccessError(
        403,
        'FORBIDDEN_AUDIT_SCOPE',
        'Access denied: Shopkeepers cannot query restricted administrative audit actions.'
      );
    }
  } else if (params.shopId && params.shopId > 0) {
    conditions.push(eq(auditLogs.shopId, params.shopId));
  } else if (params.shopIds && params.shopIds.length > 0) {
    conditions.push(or(inArray(auditLogs.shopId, params.shopIds), isNull(auditLogs.shopId))!);
  }

  if (params.entityType && params.entityType !== 'all') {
    conditions.push(eq(auditLogs.entityType, params.entityType));
  }
  if (params.action && params.action !== 'all') {
    conditions.push(eq(auditLogs.action, params.action));
  }

  const maxRows = Math.min(1000, Math.max(1, params.limit ?? 400));
  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const rows = await db
    .select({
      id: auditLogs.id,
      shopId: auditLogs.shopId,
      shopCode: shops.code,
      shopName: shops.name,
      userId: auditLogs.userId,
      userName: users.fullName,
      userRole: auditLogs.userRole,
      action: auditLogs.action,
      actionResult: auditLogs.actionResult,
      entityType: auditLogs.entityType,
      entityId: auditLogs.entityId,
      previousValues: auditLogs.previousValues,
      newValues: auditLogs.newValues,
      ipAddress: auditLogs.ipAddress,
      createdAt: auditLogs.createdAt,
    })
    .from(auditLogs)
    .leftJoin(users, eq(auditLogs.userId, users.id))
    .leftJoin(shops, eq(auditLogs.shopId, shops.id))
    .where(whereClause)
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
    .limit(maxRows);

  const sanitizedRows = isSeller
    ? rows.map((r) => ({
        ...r,
        ipAddress: null,
        previousValues: redactSellerAuditPayload(r.previousValues),
        newValues: redactSellerAuditPayload(r.newValues),
      }))
    : rows;

  const q = (params.q || '').trim().toLowerCase();
  const filtered = q
    ? sanitizedRows.filter((r) => {
        const hay = `${r.action} ${r.entityType} ${r.userName || ''} ${r.entityId || ''} ${r.shopName || ''} ${r.shopCode || ''}`.toLowerCase();
        return hay.includes(q);
      })
    : sanitizedRows;

  return {
    logs: filtered,
  };
}

