import { z } from 'zod';
import { diffKarachiDays, isValidYmd } from '../../format.ts';
import { ANALYTICS_PRESETS } from './analytics.ts';

export const MAX_CUSTOM_RANGE_DAYS = 730;
export const MAX_EXPORT_ROWS = 10000;

export const REPORT_TYPES = [
  'sales',
  'returns',
  'refunds',
  'profit-loss',
  'inventory',
  'inventory-movements',
  'expiry',
  'products',
  'categories',
  'sellers',
  'customers',
  'suppliers',
  'purchases',
  'expenses',
  'payments',
  'receivables',
  'payables',
  'tax',
] as const;

export type ReportType = (typeof REPORT_TYPES)[number];

export const EXPORT_TYPES = [
  ...REPORT_TYPES,
  'sales_workbook',
  'inventory_workbook',
  'accounting_workbook',
] as const;

export type ExportType = (typeof EXPORT_TYPES)[number];

export const SELLER_ALLOWED_REPORT_TYPES = new Set<ExportType>([
  'sales',
  'returns',
  'refunds',
  'products',
  'customers',
]);

export const OWNER_ONLY_EXPORT_TYPES = new Set<ExportType>([
  'profit-loss',
  'inventory',
  'inventory-movements',
  'expiry',
  'categories',
  'sellers',
  'suppliers',
  'purchases',
  'expenses',
  'payments',
  'receivables',
  'payables',
  'tax',
  'sales_workbook',
  'inventory_workbook',
  'accounting_workbook',
]);

export const reportFilterSchema = z
  .object({
    preset: z.enum(ANALYTICS_PRESETS).default('last30days'),
    start: z.string().trim().optional(),
    end: z.string().trim().optional(),
    viewMode: z.enum(['transaction_date', 'original_order']).default('transaction_date'),
    granularity: z.enum(['daily', 'weekly', 'monthly']).default('daily'),
    shopId: z.coerce.number().int().positive().optional(),
    sellerId: z.coerce.number().int().positive().optional(),
    productId: z.coerce.number().int().positive().optional(),
    categoryId: z.coerce.number().int().positive().optional(),
    customerId: z.coerce.number().int().positive().optional(),
    supplierId: z.coerce.number().int().positive().optional(),
    paymentMethod: z.string().trim().max(60).optional(),
    orderStatus: z
      .enum(['all', 'completed', 'partial', 'partially_returned', 'returned', 'cancelled'])
      .default('all'),
    paymentStatus: z.enum(['all', 'paid', 'partial', 'unpaid']).default('all'),
    returnStatus: z.enum(['all', 'pending', 'completed', 'store_credit', 'unrefunded']).default('all'),
    refundStatus: z.enum(['all', 'completed', 'pending', 'voided']).default('all'),
    purchaseStatus: z.enum(['all', 'draft', 'received', 'cancelled']).default('all'),
    expiryWindow: z.enum(['all', 'expired', '7d', '30d', '60d', '90d', 'missing']).default('all'),
    movementType: z
      .enum([
        'all',
        'opening_stock',
        'purchase',
        'sale',
        'sale_cancellation',
        'return_restock',
        'return_damaged',
        'return_expired',
        'damaged',
        'expired',
        'stock_correction',
        'manual_adjustment',
      ])
      .default('all'),
    expenseCategory: z.string().trim().max(80).optional(),
    sortBy: z.string().trim().max(50).optional(),
    sortDir: z.enum(['asc', 'desc']).default('desc'),
    q: z.string().trim().max(120).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(200).default(25),
  })
  .superRefine((data, ctx) => {
    if (data.preset === 'custom') {
      if (!isValidYmd(data.start) || !isValidYmd(data.end)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Custom date range requires valid YYYY-MM-DD start and end dates',
        });
        return;
      }
      if (data.start > data.end) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Start date must be on or before end date',
        });
        return;
      }
      const span = diffKarachiDays(data.start, data.end) + 1;
      if (span > MAX_CUSTOM_RANGE_DAYS) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Custom range cannot exceed ${MAX_CUSTOM_RANGE_DAYS} days`,
        });
      }
    }
  });

export type ReportFilterInput = z.infer<typeof reportFilterSchema>;

export const reportExportSchema = z.object({
  reportType: z.enum(EXPORT_TYPES),
  format: z.enum(['csv', 'xlsx', 'pdf']),
  filters: reportFilterSchema.optional().default(() => reportFilterSchema.parse({})),
  paperOrientation: z.enum(['landscape', 'portrait']).optional(),
});

export type ReportExportInput = z.infer<typeof reportExportSchema>;
