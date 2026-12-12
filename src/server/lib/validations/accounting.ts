import { z } from 'zod';
import { parsePkrToPaisaStrict } from '../../../shared/catalog.ts';

export const strictPkrAmountSchema = z
  .union([z.number(), z.string()])
  .transform((val, ctx) => {
    try {
      return parsePkrToPaisaStrict(val);
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: err instanceof Error ? err.message : 'Invalid PKR amount',
      });
      return z.NEVER;
    }
  });

export const ACCOUNT_TYPES = [
  'asset',
  'liability',
  'equity',
  'income',
  'contra_revenue',
  'expense',
] as const;

export const NORMAL_BALANCES = ['debit', 'credit'] as const;

export const createAccountSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z-]{3,16}$/, 'Account code must be 3 to 16 alphanumeric characters'),
  name: z.string().trim().min(2, 'Account name is required').max(120),
  accountType: z.enum(ACCOUNT_TYPES),
  subType: z.string().trim().min(2).max(40).default('general'),
  normalBalance: z.enum(NORMAL_BALANCES).optional(),
  description: z.string().trim().max(300).optional().nullable(),
});

export const updateAccountSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  description: z.string().trim().max(300).optional().nullable(),
  isActive: z.boolean().optional(),
});

export const createExpenseCategorySchema = z.object({
  name: z.string().trim().min(2, 'Category name is required').max(80),
  accountId: z.number().int().positive('Valid expense account is required'),
  description: z.string().trim().max(240).optional().nullable(),
});

export const updateExpenseCategorySchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  accountId: z.number().int().positive().optional(),
  description: z.string().trim().max(240).optional().nullable(),
  status: z.enum(['active', 'archived']).optional(),
});

export const listExpensesQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  categoryId: z.coerce.number().int().positive().optional(),
  status: z.enum(['all', 'draft', 'posted', 'reversed']).default('all'),
  paidStatus: z.enum(['all', 'unpaid', 'partial', 'paid']).default('all'),
  paymentMethod: z.string().trim().max(60).optional(),
  preset: z.string().trim().max(40).default('all'),
  start: z.string().trim().max(30).optional(),
  end: z.string().trim().max(30).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(300).default(50),
});

export const createExpenseSchema = z.object({
  categoryId: z.number().int().positive().optional().nullable(),
  category: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().min(2, 'Expense description is required').max(200),
  amountPkr: strictPkrAmountSchema.refine((v) => v > 0, 'Expense amount must be greater than zero'),
  expenseDate: z.string().trim().max(40).optional().nullable(),
  paymentMethod: z.string().trim().min(1).max(60).default('Cash'),
  status: z.enum(['draft', 'posted']).default('posted'),
  paidAmountPkr: strictPkrAmountSchema.optional(),
  referenceNumber: z.string().trim().max(100).optional().nullable(),
  attachmentUrl: z.string().trim().max(500).optional().nullable(),
  attachmentStorageKey: z.string().trim().max(140).optional().nullable(),
  attachmentName: z.string().trim().max(140).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
});

export const updateDraftExpenseSchema = z.object({
  categoryId: z.number().int().positive().optional(),
  category: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().min(2).max(200).optional(),
  amountPkr: strictPkrAmountSchema.refine((v) => v > 0, 'Expense amount must be greater than zero').optional(),
  expenseDate: z.string().trim().max(40).optional().nullable(),
  paymentMethod: z.string().trim().min(1).max(60).optional(),
  referenceNumber: z.string().trim().max(100).optional().nullable(),
  attachmentUrl: z.string().trim().max(500).optional().nullable(),
  attachmentStorageKey: z.string().trim().max(140).optional().nullable(),
  attachmentName: z.string().trim().max(140).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const postDraftExpenseSchema = z.object({
  paidAmountPkr: strictPkrAmountSchema.optional(),
  paymentMethod: z.string().trim().min(1).max(60).optional(),
  referenceNumber: z.string().trim().max(100).optional().nullable(),
  paidAt: z.string().trim().max(40).optional().nullable(),
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
});

export const recordExpensePaymentSchema = z.object({
  amountPkr: strictPkrAmountSchema.refine((v) => v > 0, 'Payment amount must be greater than zero'),
  paymentMethod: z.string().trim().min(1).max(60).default('Cash'),
  referenceNumber: z.string().trim().max(100).optional().nullable(),
  notes: z.string().trim().max(400).optional().nullable(),
  paidAt: z.string().trim().max(40).optional().nullable(),
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
});

export const reverseExpenseSchema = z.object({
  reason: z.string().trim().min(3, 'Reversal reason is required').max(300),
});

export const uploadExpenseAttachmentSchema = z.object({
  fileName: z.string().trim().min(1).max(120),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
  dataBase64: z.string().min(10).max(4_000_000),
});

export const cashMovementSchema = z.object({
  movementType: z.enum([
    'opening_balance',
    'owner_capital',
    'owner_drawings',
    'manual_adjustment',
    'account_transfer',
  ]),
  accountCode: z.enum(['1000', '1010', '1020']),
  counterAccountCode: z.enum(['1000', '1010', '1020']).optional(),
  direction: z.enum(['inflow', 'outflow']).default('inflow'),
  amountPkr: strictPkrAmountSchema.refine((v) => v > 0, 'Amount must be greater than zero'),
  movementDate: z.string().trim().max(40).optional().nullable(),
  referenceNumber: z.string().trim().max(100).optional().nullable(),
  reason: z.string().trim().min(3, 'Reason is required for cash/bank entries').max(250),
  notes: z.string().trim().max(500).optional().nullable(),
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
});

export const accountingReportQuerySchema = z.object({
  preset: z.string().trim().max(40).default('this_month'),
  start: z.string().trim().max(30).optional(),
  end: z.string().trim().max(30).optional(),
  granularity: z.enum(['daily', 'weekly', 'monthly']).default('daily'),
});

export const listJournalEntriesQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  sourceType: z.string().trim().max(50).default('all'),
  accountId: z.coerce.number().int().positive().optional(),
  status: z.enum(['all', 'posted', 'reversed']).default('all'),
  preset: z.string().trim().max(40).default('all'),
  start: z.string().trim().max(30).optional(),
  end: z.string().trim().max(30).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(40),
});
