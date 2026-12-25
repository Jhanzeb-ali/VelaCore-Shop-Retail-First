import type { NextRequest } from 'next/server';
import { and, eq, ne } from 'drizzle-orm';
import { z } from 'zod';
import { getRuntimeDb, getRuntimeTables } from '@velacore/db/runtime.ts';
import { ensurePlatformDefaults, ensureShopDefaults } from '@velacore/server/format.ts';
import { writeAuditLog } from '@velacore/server/security.ts';
import { sanitizeAuditPayload } from '@velacore/server/services/settings.service.ts';
import { assertShopActiveForWrite } from '@velacore/server/services/shop-scope.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseRawJson,
  resolveRouteShopScope,
} from '../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const updateSettingsSchema = z.object({
  shopId: z.coerce.number().int().positive().optional(),
  shopName: z.string().trim().min(2).max(120).optional(),
  shopLogoUrl: z.string().trim().max(500).optional().nullable(),
  contactNumber: z.string().trim().min(3).max(40).optional(),
  shopEmail: z
    .union([z.string().trim().email().max(120), z.literal('')])
    .optional()
    .nullable()
    .transform((v) => (v === '' ? null : v)),
  shopAddress: z.string().trim().min(3).max(250).optional(),
  invoiceFooter: z.string().trim().max(300).optional(),
  returnPolicy: z.string().trim().max(500).optional(),
  thankYouMessage: z.string().trim().max(250).optional(),
  defaultInvoiceLayout: z.enum(['classic', 'compact', 'modern']).optional(),
  thermalPaperWidth: z.enum(['58mm', '80mm', 'A4']).optional(),
  showSkuOnInvoice: z.boolean().optional(),
  showSellerOnInvoice: z.boolean().optional(),
  defaultLowStockLevel: z.number().int().min(0).max(1000).optional(),
  sellerMaxDiscountPercent: z.number().int().min(0).max(100).optional(),
  allowSellerPriceOverride: z.boolean().optional(),
  paymentMethods: z.array(z.string().trim().min(1).max(40)).min(1).optional(),
});

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'settings:shop_receipt',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);
    const db = getRuntimeDb();
    const { platformSettings, shopSettings } = getRuntimeTables();

    const targetShopId: number | null = scope.mode === 'single' ? scope.shopId : null;
    await ensurePlatformDefaults();
    const [platformRows] = await Promise.all([db.select().from(platformSettings).limit(1)]);
    const p = platformRows[0];

    if (!targetShopId) {
      return jsonOk({
        shopId: null,
        scopeMode: 'all',
        settings: p
          ? {
              id: p.id,
              shopId: null,
              appName: p.appName,
              loginWelcomeSubtitle: p.loginWelcomeSubtitle,
              shopName: `${p.appName || 'VelaCore'} (All Branches)`,
              shopLogoUrl: null,
              contactNumber: '',
              shopEmail: null,
              shopAddress: '',
              currency: p.currency,
              timezone: p.timezone,
              currencyDisplayFormat: p.currencyDisplayFormat,
              dateFormat: p.dateFormat,
              themePreference: p.themePreference,
              defaultDashboardPreset: p.defaultDashboardPreset,
              sessionTimeoutMinutes: p.sessionTimeoutMinutes,
              maxLoginAttempts: p.maxLoginAttempts,
              autoBackupEnabled: p.autoBackupEnabled,
              autoBackupFrequency: p.autoBackupFrequency,
              backupRetentionDays: p.backupRetentionDays,
              udharLateChargeEnabled: p.udharLateChargeEnabled,
              udharGraceDays: p.udharGraceDays,
              udharChargeFrequency: p.udharChargeFrequency,
              udharChargeRateBps: p.udharChargeRateBps,
              udharChargePercent: Number(((p.udharChargeRateBps ?? 500) / 100).toFixed(2)),
              invoiceFooter: 'Thank you for shopping with VelaCore!',
              returnPolicy: 'Valid returns accepted within 7 days with original invoice.',
              thankYouMessage: 'Thank you for shopping with VelaCore!',
              defaultInvoiceLayout: 'classic',
              thermalPaperWidth: '80mm',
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
              posSearchMode: 'instant',
              supportedRefundMethods: [
                'cash',
                'bank_transfer',
                'digital_payment',
                'store_credit',
                'balance_adjustment',
              ],
              refundReminderHours: 24,
              updatedAt: p.updatedAt,
            }
          : null,
      });
    }

    await ensureShopDefaults(targetShopId);
    const rows = await db
      .select()
      .from(shopSettings)
      .where(eq(shopSettings.shopId, targetShopId))
      .limit(1);
    const s = rows[0];
    if (!s) {
      return apiError(404, 'NOT_FOUND', 'Shop settings not found', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const merged = p
      ? {
          ...s,
          appName: p.appName,
          loginWelcomeSubtitle: p.loginWelcomeSubtitle,
          currency: p.currency,
          timezone: p.timezone,
          currencyDisplayFormat: p.currencyDisplayFormat,
          dateFormat: p.dateFormat,
          themePreference: p.themePreference,
          defaultDashboardPreset: p.defaultDashboardPreset,
          sessionTimeoutMinutes: p.sessionTimeoutMinutes,
          maxLoginAttempts: p.maxLoginAttempts,
          autoBackupEnabled: p.autoBackupEnabled,
          autoBackupFrequency: p.autoBackupFrequency,
          backupRetentionDays: p.backupRetentionDays,
          udharLateChargeEnabled: p.udharLateChargeEnabled,
          udharGraceDays: p.udharGraceDays,
          udharChargeFrequency: p.udharChargeFrequency,
          udharChargeRateBps: p.udharChargeRateBps,
          udharChargePercent: Number(((p.udharChargeRateBps ?? 500) / 100).toFixed(2)),
        }
      : s;

    if (auth.auth.user.role === 'owner') {
      return jsonOk({ shopId: targetShopId, scopeMode: 'single', settings: merged });
    }

    return jsonOk({
      shopId: targetShopId,
      settings: {
        id: merged.id,
        shopId: merged.shopId,
        appName: merged.appName,
        loginWelcomeSubtitle: merged.loginWelcomeSubtitle ?? null,
        shopName: merged.shopName,
        shopLogoUrl: merged.shopLogoUrl,
        contactNumber: merged.contactNumber,
        shopEmail: merged.shopEmail,
        shopAddress: merged.shopAddress,
        currency: merged.currency,
        timezone: merged.timezone,
        invoiceFooter: merged.invoiceFooter,
        returnPolicy: merged.returnPolicy,
        thankYouMessage: merged.thankYouMessage,
        defaultInvoiceLayout: merged.defaultInvoiceLayout,
        thermalPaperWidth: merged.thermalPaperWidth,
        showSkuOnInvoice: merged.showSkuOnInvoice,
        showSellerOnInvoice: merged.showSellerOnInvoice,
        showReturnPolicyOnInvoice: merged.showReturnPolicyOnInvoice,
        defaultLowStockLevel: merged.defaultLowStockLevel,
        sellerMaxDiscountPercent: merged.sellerMaxDiscountPercent,
        allowSellerPriceOverride: merged.allowSellerPriceOverride,
        paymentMethods: merged.paymentMethods,
        defaultPaymentMethod: merged.defaultPaymentMethod,
        customerSelectionOptional: merged.customerSelectionOptional,
        defaultWalkInCustomerEnabled: merged.defaultWalkInCustomerEnabled,
        autoPrintReceipt: merged.autoPrintReceipt,
        posSearchMode: merged.posSearchMode,
        supportedRefundMethods: merged.supportedRefundMethods,
        defaultDashboardPreset: merged.defaultDashboardPreset,
        themePreference: merged.themePreference,
        currencyDisplayFormat: merged.currencyDisplayFormat,
        dateFormat: merged.dateFormat,
        udharLateChargeEnabled: p?.udharLateChargeEnabled ?? true,
        udharGraceDays: p?.udharGraceDays ?? 15,
        udharChargeFrequency: p?.udharChargeFrequency ?? 'weekly',
        udharChargeRateBps: p?.udharChargeRateBps ?? 500,
        udharChargePercent: Number((((p?.udharChargeRateBps ?? 500) as number) / 100).toFixed(2)),
        updatedAt: merged.updatedAt,
      },
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/settings error:', error, {
      fallbackMessage: 'Failed to load shop settings',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'settings:manage',
    });
    if (!auth.ok) return auth.response;

    const rawRes = await parseRawJson(req, { style: 'legacy', omitCodeInLegacy: true });
    if (!rawRes.ok) return rawRes.response;

    const rawObj =
      rawRes.data && typeof rawRes.data === 'object'
        ? (rawRes.data as Record<string, unknown>)
        : null;
    const GLOBAL_ONLY_KEYS = [
      'appName',
      'loginWelcomeSubtitle',
      'currency',
      'timezone',
      'currencyDisplayFormat',
      'dateFormat',
      'themePreference',
      'defaultDashboardPreset',
      'sessionTimeoutMinutes',
      'maxLoginAttempts',
      'autoBackupEnabled',
      'autoBackupFrequency',
      'backupRetentionDays',
      'udharLateChargeEnabled',
      'udharGraceDays',
      'udharChargeFrequency',
      'udharChargePercent',
      'udharChargeRateBps',
    ];
    if (rawObj && GLOBAL_ONLY_KEYS.some((key) => rawObj[key] !== undefined)) {
      return apiError(
        400,
        'MIXED_SETTINGS_SCOPE',
        'Global platform settings must be saved via /api/owner/settings rather than branch settings.',
        'legacy',
        { omitCodeInLegacy: true }
      );
    }

    const parsed = updateSettingsSchema.safeParse(rawRes.data);
    if (!parsed.success) {
      return apiError(
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid settings',
        'legacy',
        { omitCodeInLegacy: true }
      );
    }

    const scope = await resolveRouteShopScope(req, auth.auth, {
      body: rawObj,
      requireSingleShopForWrite: true,
    });
    if (scope.mode !== 'single') {
      return apiError(
        400,
        'SHOP_REQUIRED_FOR_WRITE',
        'Please select a specific shop to update settings.',
        'legacy',
        { omitCodeInLegacy: true }
      );
    }

    const targetShopId = scope.shopId;
    const db = getRuntimeDb();
    await assertShopActiveForWrite(db, targetShopId, auth.auth.user);
    await ensureShopDefaults(targetShopId);
    const { shopSettings, shops } = getRuntimeTables();
    const currentRows = await db
      .select()
      .from(shopSettings)
      .where(eq(shopSettings.shopId, targetShopId))
      .limit(1);
    const current = currentRows[0];
    if (!current) {
      return apiError(404, 'SHOP_NOT_FOUND', `Shop settings for shop #${targetShopId} not found`, 'legacy', {
        omitCodeInLegacy: true,
      });
    }
    const d = parsed.data;
    const cleanNextName =
      d.shopName !== undefined ? d.shopName.trim().replace(/\s+/g, ' ') : undefined;

    if (cleanNextName !== undefined) {
      const normalized = cleanNextName.toLowerCase();
      const [dup] = await db
        .select({ id: shops.id })
        .from(shops)
        .where(and(eq(shops.normalizedName, normalized), ne(shops.id, targetShopId)))
        .limit(1);
      if (dup) {
        return apiError(
          409,
          'DUPLICATE_SHOP_NAME',
          `Another shop named "${cleanNextName}" already exists.`,
          'legacy',
          { omitCodeInLegacy: true }
        );
      }
    }

    const [updated] = await db
      .update(shopSettings)
      .set({
        shopName: cleanNextName ?? current.shopName,
        shopLogoUrl: d.shopLogoUrl !== undefined ? d.shopLogoUrl : current.shopLogoUrl,
        contactNumber: d.contactNumber ?? current.contactNumber,
        shopEmail: d.shopEmail !== undefined ? d.shopEmail : current.shopEmail,
        shopAddress: d.shopAddress ?? current.shopAddress,
        invoiceFooter: d.invoiceFooter ?? current.invoiceFooter,
        returnPolicy: d.returnPolicy ?? current.returnPolicy,
        thankYouMessage: d.thankYouMessage ?? current.thankYouMessage,
        defaultInvoiceLayout: d.defaultInvoiceLayout ?? current.defaultInvoiceLayout,
        thermalPaperWidth: d.thermalPaperWidth ?? current.thermalPaperWidth,
        showSkuOnInvoice: d.showSkuOnInvoice ?? current.showSkuOnInvoice,
        showSellerOnInvoice: d.showSellerOnInvoice ?? current.showSellerOnInvoice,
        defaultLowStockLevel: d.defaultLowStockLevel ?? current.defaultLowStockLevel,
        sellerMaxDiscountPercent: d.sellerMaxDiscountPercent ?? current.sellerMaxDiscountPercent,
        allowSellerPriceOverride: d.allowSellerPriceOverride ?? current.allowSellerPriceOverride,
        paymentMethods: d.paymentMethods ?? current.paymentMethods,
        updatedAt: new Date(),
      })
      .where(eq(shopSettings.id, current.id))
      .returning();

    if (
      cleanNextName !== undefined ||
      d.contactNumber !== undefined ||
      d.shopEmail !== undefined ||
      d.shopAddress !== undefined
    ) {
      await db
        .update(shops)
        .set({
          ...(cleanNextName
            ? { name: cleanNextName, normalizedName: cleanNextName.toLowerCase() }
            : {}),
          ...(d.contactNumber !== undefined ? { phone: d.contactNumber } : {}),
          ...(d.shopEmail !== undefined ? { email: d.shopEmail } : {}),
          ...(d.shopAddress !== undefined ? { address: d.shopAddress } : {}),
          updatedAt: new Date(),
        })
        .where(eq(shops.id, targetShopId));
    }

    await writeAuditLog({
      shopId: targetShopId,
      userId: auth.auth.user.id,
      userRole: auth.auth.user.role,
      action: 'SETTINGS_UPDATED',
      entityType: 'shop_settings',
      entityId: current.id,
      previousValues: sanitizeAuditPayload(current as unknown as Record<string, unknown>),
      newValues: sanitizeAuditPayload(updated as unknown as Record<string, unknown>),
      ipAddress: getClientIp(req),
    });

    return jsonOk({ shopId: targetShopId, settings: updated });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/settings error:', error, {
      fallbackMessage: 'Failed to update settings',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
