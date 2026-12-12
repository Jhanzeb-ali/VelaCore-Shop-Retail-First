import type { NextRequest } from 'next/server';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getRuntimeDb, getRuntimeTables } from '@velacore/db/runtime.ts';
import { ensureShopDefaults } from '@velacore/server/format.ts';
import { writeAuditLog } from '@velacore/server/security.ts';
import { sanitizeAuditPayload } from '@velacore/server/services/settings.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
} from '../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const updateSettingsSchema = z.object({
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
    const auth = await authenticateRequest(req, { checkCsrf: false });
    if (!auth.ok) return auth.response;

    await ensureShopDefaults();
    const db = getRuntimeDb();
    const { shopSettings } = getRuntimeTables();
    const rows = await db.select().from(shopSettings).limit(1);
    const s = rows[0];
    if (!s) {
      return apiError(404, 'NOT_FOUND', 'Shop settings not found', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    if (auth.auth.user.role === 'owner') {
      return jsonOk({ settings: s });
    }

    return jsonOk({
      settings: {
        id: s.id,
        appName: s.appName,
        shopName: s.shopName,
        shopLogoUrl: s.shopLogoUrl,
        contactNumber: s.contactNumber,
        shopEmail: s.shopEmail,
        shopAddress: s.shopAddress,
        currency: s.currency,
        timezone: s.timezone,
        invoiceFooter: s.invoiceFooter,
        returnPolicy: s.returnPolicy,
        thankYouMessage: s.thankYouMessage,
        defaultInvoiceLayout: s.defaultInvoiceLayout,
        thermalPaperWidth: s.thermalPaperWidth,
        showSkuOnInvoice: s.showSkuOnInvoice,
        showSellerOnInvoice: s.showSellerOnInvoice,
        showReturnPolicyOnInvoice: s.showReturnPolicyOnInvoice,
        defaultLowStockLevel: s.defaultLowStockLevel,
        sellerMaxDiscountPercent: s.sellerMaxDiscountPercent,
        allowSellerPriceOverride: s.allowSellerPriceOverride,
        paymentMethods: s.paymentMethods,
        defaultPaymentMethod: s.defaultPaymentMethod,
        customerSelectionOptional: s.customerSelectionOptional,
        defaultWalkInCustomerEnabled: s.defaultWalkInCustomerEnabled,
        autoPrintReceipt: s.autoPrintReceipt,
        posSearchMode: s.posSearchMode,
        supportedRefundMethods: s.supportedRefundMethods,
        defaultDashboardPreset: s.defaultDashboardPreset,
        themePreference: s.themePreference,
        currencyDisplayFormat: s.currencyDisplayFormat,
        dateFormat: s.dateFormat,
        updatedAt: s.updatedAt,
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

    await ensureShopDefaults();
    const parsed = await parseJsonWithSchema(req, updateSettingsSchema, {
      style: 'legacy',
      omitCodeInLegacy: true,
      fallbackMessage: 'Invalid settings',
    });
    if (!parsed.ok) return parsed.response;

    const db = getRuntimeDb();
    const { shopSettings } = getRuntimeTables();
    const currentRows = await db.select().from(shopSettings).limit(1);
    const current = currentRows[0];
    const d = parsed.data;

    const [updated] = await db
      .update(shopSettings)
      .set({
        shopName: d.shopName ?? current.shopName,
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

    await writeAuditLog({
      userId: auth.auth.user.id,
      userRole: auth.auth.user.role,
      action: 'SETTINGS_UPDATED',
      entityType: 'shop_settings',
      entityId: current.id,
      previousValues: sanitizeAuditPayload(current as unknown as Record<string, unknown>),
      newValues: sanitizeAuditPayload(updated as unknown as Record<string, unknown>),
      ipAddress: getClientIp(req),
    });

    return jsonOk({ settings: updated });
  } catch (error) {
    return handleApiError('Next.js PATCH /api/settings error:', error, {
      fallbackMessage: 'Failed to update settings',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
