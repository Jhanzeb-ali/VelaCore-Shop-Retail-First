import { z } from 'zod';
import { isValidYmd } from '../../format.ts';

export const ANALYTICS_PRESETS = [
  'today',
  'yesterday',
  'last7days',
  'last30days',
  'this_week',
  'current_week',
  'previous_week',
  'this_month',
  'current_month',
  'previous_month',
  'this_year',
  'current_year',
  'previous_year',
  'custom',
] as const;

export const baseAnalyticsQuerySchema = z
  .object({
    preset: z.enum(ANALYTICS_PRESETS).default('last30days'),
    start: z.string().trim().optional(),
    end: z.string().trim().optional(),
    viewMode: z.enum(['transaction_date', 'original_order']).default('transaction_date'),
    granularity: z.enum(['daily', 'weekly', 'monthly']).default('daily'),
    sellerId: z.coerce.number().int().positive().optional(),
    categoryId: z.coerce.number().int().positive().optional(),
    paymentMethod: z.string().trim().max(60).optional(),
    transactionStatus: z.enum(['all', 'paid', 'partial', 'unpaid']).default('all'),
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
      }
    }
  });

export const productPerformanceQuerySchema = baseAnalyticsQuerySchema.safeExtend({
  metric: z.enum(['revenue', 'units', 'returns']).default('revenue'),
  productStatus: z.enum(['all', 'active', 'archived']).default('all'),
  brand: z.string().trim().max(100).optional(),
  q: z.string().trim().max(120).optional(),
  sortBy: z.enum(['best_selling', 'lowest_selling', 'most_returned', 'net_units']).default('best_selling'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const inventoryAnalyticsQuerySchema = baseAnalyticsQuerySchema.safeExtend({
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
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const recentActivityQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const sellerDashboardQuerySchema = z
  .object({
    preset: z.enum(ANALYTICS_PRESETS).default('last30days'),
    start: z.string().trim().optional(),
    end: z.string().trim().optional(),
    granularity: z.enum(['daily', 'weekly', 'monthly']).default('daily'),
    sellerId: z.coerce.number().int().positive().optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(15),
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
      }
    }
  });
