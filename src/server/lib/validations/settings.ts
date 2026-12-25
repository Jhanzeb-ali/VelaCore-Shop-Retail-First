import { z } from 'zod';
import { REFUND_METHODS } from '../../../shared/catalog.ts';

export const SETTINGS_CATEGORIES = [
  'all',
  'general',
  'shop_info',
  'branding',
  'regional',
  'invoice',
  'inventory',
  'pos',
  'returns',
  'udhar',
  'security',
  'backup',
] as const;

export const UDHAR_CHARGE_FREQUENCIES = ['weekly', 'monthly'] as const;

export const DASHBOARD_PRESETS = ['today', 'last7days', 'last30days', 'this_month'] as const;
export const THEME_PREFERENCES = ['light', 'dark', 'system'] as const;
export const CURRENCY_DISPLAY_FORMATS = ['Rs.', 'PKR'] as const;
export const DATE_FORMATS = ['DD MMM YYYY', 'YYYY-MM-DD', 'DD/MM/YYYY'] as const;
export const INVOICE_LAYOUTS = ['classic', 'compact', 'modern'] as const;
export const PAPER_SIZES = ['58mm', '80mm', 'A4'] as const;
export const POS_SEARCH_MODES = ['instant', 'barcode_priority'] as const;
export const BACKUP_FREQUENCIES = ['daily', 'weekly'] as const;

export const updateOwnerSettingsSchema = z.object({
  shopId: z.coerce.number().int().positive().optional(),
  category: z.enum(SETTINGS_CATEGORIES).optional(),

  // General & Regional (currency/timezone verified server-side as locked PKR + Asia/Karachi)
  appName: z.string().trim().min(2).max(60).optional(),
  defaultDashboardPreset: z.enum(DASHBOARD_PRESETS).optional(),
  currency: z.string().trim().optional(),
  timezone: z.string().trim().optional(),
  currencyDisplayFormat: z.enum(CURRENCY_DISPLAY_FORMATS).optional(),
  dateFormat: z.enum(DATE_FORMATS).optional(),

  // Shop Information
  shopName: z.string().trim().min(2).max(120).optional(),
  contactNumber: z.string().trim().min(3).max(40).optional(),
  shopEmail: z
    .union([z.string().trim().email().max(120), z.literal('')])
    .optional()
    .nullable()
    .transform((v) => (v === '' ? null : v)),
  shopAddress: z.string().trim().min(3).max(250).optional(),
  loginWelcomeSubtitle: z
    .union([z.string().trim().max(140), z.literal('')])
    .optional()
    .nullable()
    .transform((v) => (v === '' ? null : v)),

  // Branding & Appearance
  shopLogoUrl: z
    .union([z.string().trim().max(500), z.literal('')])
    .optional()
    .nullable()
    .transform((v) => (v === '' ? null : v)),
  themePreference: z.enum(THEME_PREFERENCES).optional(),

  // Invoice & Printing (future invoices only; past snapshots remain immutable)
  defaultInvoiceLayout: z.enum(INVOICE_LAYOUTS).optional(),
  thermalPaperWidth: z.enum(PAPER_SIZES).optional(),
  thankYouMessage: z.string().trim().max(250).optional(),
  invoiceFooter: z.string().trim().max(300).optional(),
  returnPolicy: z.string().trim().max(500).optional(),
  showSkuOnInvoice: z.boolean().optional(),
  showSellerOnInvoice: z.boolean().optional(),
  showReturnPolicyOnInvoice: z.boolean().optional(),

  // Inventory Settings
  defaultLowStockLevel: z.number().int().min(0).max(10000).optional(),
  allowNegativeStock: z.boolean().optional(),
  batchTrackingDefault: z.boolean().optional(),
  expiryTrackingDefault: z.boolean().optional(),
  stockCountDiscrepancyNoteRequired: z.boolean().optional(),

  // Sales & POS Settings
  sellerMaxDiscountPercent: z.number().int().min(0).max(100).optional(),
  allowSellerPriceOverride: z.boolean().optional(),
  paymentMethods: z.array(z.string().trim().min(1).max(40)).min(1).max(12).optional(),
  defaultPaymentMethod: z.string().trim().min(1).max(40).optional(),
  customerSelectionOptional: z.boolean().optional(),
  defaultWalkInCustomerEnabled: z.boolean().optional(),
  autoPrintReceipt: z.boolean().optional(),
  posSearchMode: z.enum(POS_SEARCH_MODES).optional(),

  // Returns & Refund Settings
  supportedRefundMethods: z
    .array(z.enum(REFUND_METHODS))
    .min(1, 'At least one refund method must remain enabled')
    .optional(),
  refundReminderHours: z.number().int().min(1).max(720).optional(),

  // User & Security Settings
  sessionTimeoutMinutes: z.number().int().min(30).max(1440).optional(),
  maxLoginAttempts: z.number().int().min(3).max(10).optional(),

  // Udhar / Credit Late Charge Rules (Owner-only global policy)
  udharLateChargeEnabled: z.boolean().optional(),
  udharGraceDays: z.number().int().min(0).max(365).optional(),
  udharChargeFrequency: z.enum(UDHAR_CHARGE_FREQUENCIES).optional(),
  udharChargePercent: z
    .number()
    .min(0, 'Charge rate cannot be negative')
    .max(100, 'Charge rate cannot exceed 100%')
    .optional(),

  // Backup Automation Settings
  autoBackupEnabled: z.boolean().optional(),
  autoBackupFrequency: z.enum(BACKUP_FREQUENCIES).optional(),
  backupRetentionDays: z.number().int().min(7).max(365).optional(),
});

export type UpdateOwnerSettingsInput = z.infer<typeof updateOwnerSettingsSchema>;

export const createBackupSchema = z.object({
  backupType: z.enum(['manual', 'daily', 'weekly']).optional().default('manual'),
});

export const restoreBackupSchema = z.object({
  mode: z.enum(['dry_run', 'isolated_schema_verify', 'controlled_apply']),
  confirmationPhrase: z.string().trim().max(120).optional(),
});

export const revokeSessionSchema = z.object({
  sessionId: z.number().int().positive(),
});
