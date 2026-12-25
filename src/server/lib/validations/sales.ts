import { z } from 'zod';
import { parsePkrToPaisaStrict } from '../../../shared/catalog.ts';
import {
  formatCustomerCnic,
  isValidCustomerCnic,
  normalizeCustomerCnic,
} from '../../../shared/udhar.ts';

export { formatCustomerCnic, isValidCustomerCnic, normalizeCustomerCnic };

export const pkrAmountSchema = z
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

/**
 * Normalizes a customer phone number for duplicate detection.
 * Strips spaces, hyphens, and parentheses, and unifies Pakistan +92/0092/92 with local 0xxx formats.
 */
export function normalizeCustomerPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const trimmed = phone.trim();
  if (!trimmed) return null;
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return null;

  if (digits.startsWith('0092') && digits.length >= 13) {
    return `0${digits.slice(4)}`;
  }
  if (digits.startsWith('92') && digits.length === 12) {
    return `0${digits.slice(2)}`;
  }

  return hasPlus ? `+${digits}` : digits;
}

export function isValidCustomerPhone(phone: string | null | undefined): boolean {
  if (!phone || !phone.trim()) return true;
  const trimmed = phone.trim();
  if (!/^[+\d][\d\s\-()]{5,24}$/.test(trimmed)) {
    return false;
  }
  const digits = trimmed.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

const optionalEmailSchema = z
  .union([z.string().trim().email('Enter a valid email address').max(120), z.literal('')])
  .optional()
  .nullable()
  .transform((val) => (val === '' ? null : val));

const optionalPhoneSchema = z
  .string()
  .trim()
  .max(40)
  .optional()
  .nullable()
  .refine((val) => isValidCustomerPhone(val), {
    message: 'Enter a valid phone number (7 to 15 digits, e.g. 0300-1234567)',
  });

const optionalCnicSchema = z
  .string()
  .trim()
  .max(25)
  .optional()
  .nullable()
  .refine((val) => isValidCustomerCnic(val), {
    message: 'Enter a valid 13-digit CNIC number (e.g. 42101-1234567-1)',
  });

export const CUSTOMER_NOTE_TYPES = [
  'product_preference',
  'out_of_stock_request',
  'new_product_inquiry',
  'follow_up',
  'complaint',
  'general',
  'private_owner',
] as const;

export const createCustomerSchema = z.object({
  customerCode: z
    .string()
    .trim()
    .min(3, 'Customer code must be at least 3 characters')
    .max(30, 'Customer code must be 30 characters or fewer')
    .regex(/^[A-Za-z0-9_-]+$/, 'Customer code may only contain letters, numbers, hyphens, or underscores')
    .optional()
    .nullable()
    .or(z.literal(''))
    .transform((v) => (v ? v.toUpperCase() : null)),
  name: z
    .string()
    .trim()
    .min(2, 'Customer name must be at least 2 characters')
    .max(120, 'Customer name must be 120 characters or fewer'),
  phone: optionalPhoneSchema,
  alternatePhone: optionalPhoneSchema,
  cnic: optionalCnicSchema,
  email: optionalEmailSchema,
  address: z.string().trim().max(300).optional().nullable(),
  city: z.string().trim().max(80).optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
});

export const updateCustomerSchema = z
  .object({
    customerCode: z
      .string()
      .trim()
      .min(3, 'Customer code must be at least 3 characters')
      .max(30, 'Customer code must be 30 characters or fewer')
      .regex(/^[A-Za-z0-9_-]+$/, 'Customer code may only contain letters, numbers, hyphens, or underscores')
      .optional(),
    name: z
      .string()
      .trim()
      .min(2, 'Customer name must be at least 2 characters')
      .max(120, 'Customer name must be 120 characters or fewer')
      .optional(),
    phone: optionalPhoneSchema,
    alternatePhone: optionalPhoneSchema,
    cnic: optionalCnicSchema,
    email: optionalEmailSchema,
    address: z.string().trim().max(300).optional().nullable(),
    city: z.string().trim().max(80).optional().nullable(),
    notes: z.string().trim().max(1000).optional().nullable(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to update',
  });

export const listCustomersQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  status: z.enum(['active', 'inactive', 'all']).default('all'),
  city: z.string().trim().max(80).optional(),
  balanceStatus: z.enum(['all', 'has_balance', 'clear']).default('all'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export const createCustomerNoteSchema = z.object({
  noteType: z.enum(CUSTOMER_NOTE_TYPES).default('follow_up'),
  note: z
    .string()
    .trim()
    .min(2, 'Note content must be at least 2 characters')
    .max(1500, 'Note must be 1500 characters or fewer'),
  isPrivate: z.boolean().optional().default(false),
  relatedProductId: z.number().int().positive().optional().nullable(),
});

export const mergeCustomersSchema = z
  .object({
    sourceCustomerId: z.number().int().positive('Select a duplicate customer to merge from'),
    targetCustomerId: z.number().int().positive('Select a target customer to keep'),
    confirmMerge: z.literal(true, {
      message: 'Explicit confirmation is required to merge customer records',
    }),
    reason: z.string().trim().min(3).max(300).optional().nullable(),
  })
  .refine((d) => d.sourceCustomerId !== d.targetCustomerId, {
    message: 'Source and target customers must be different',
  });

export const customerReportsQuerySchema = z.object({
  preset: z.string().trim().max(40).default('this_year'),
  start: z.string().trim().max(30).optional(),
  end: z.string().trim().max(30).optional(),
  customerId: z.coerce.number().int().positive().optional(),
  city: z.string().trim().max(80).optional(),
  balanceStatus: z.enum(['all', 'has_balance', 'clear']).default('all'),
  status: z.enum(['all', 'active', 'inactive']).default('all'),
  inactiveDaysThreshold: z.coerce.number().int().min(7).max(365).default(30),
});

export const posCatalogQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  categoryId: z.coerce.number().int().positive().optional(),
  inStockOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

export const checkoutItemSchema = z.object({
  productId: z.number().int().positive('Valid product ID is required'),
  quantity: z
    .number()
    .int('Quantity must be a whole number')
    .positive('Quantity must be at least 1'),
  lineDiscountPkr: pkrAmountSchema.default(0),
  overrideSellingPricePkr: pkrAmountSchema.optional(),
  batchId: z.number().int().positive().optional().nullable(),
});

export const checkoutSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
  customerId: z.number().int().positive().optional().nullable(),
  newCustomer: createCustomerSchema.optional().nullable(),
  customerUpdate: z
    .object({
      name: z.string().trim().min(2).max(120).optional(),
      phone: optionalPhoneSchema,
      cnic: optionalCnicSchema,
    })
    .optional()
    .nullable(),
  items: z.array(checkoutItemSchema).min(1, 'Cart cannot be empty'),
  discountPkr: pkrAmountSchema.default(0),
  discountReason: z.string().trim().max(200).optional().nullable(),
  extraChargesPkr: pkrAmountSchema.default(0),
  paymentMethod: z.string().trim().min(1).max(60).default('Cash'),
  paidAmountPkr: pkrAmountSchema.optional(),
  referenceNumber: z.string().trim().max(100).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const listOrdersQuerySchema = z.object({
  preset: z.string().trim().max(40).default('last30days'),
  start: z.string().trim().max(30).optional(),
  end: z.string().trim().max(30).optional(),
  q: z.string().trim().max(120).optional(),
  paymentStatus: z.enum(['all', 'paid', 'partial', 'unpaid']).default('all'),
  returnStatus: z.enum(['all', 'none', 'partial', 'full']).default('all'),
  orderStatus: z.enum(['all', 'completed', 'cancelled']).default('all'),
  sellerId: z.coerce.number().int().positive().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export const addOrderPaymentSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
  amountPkr: pkrAmountSchema.refine((v) => v > 0, 'Payment amount must be greater than zero'),
  entryType: z.enum(['payment', 'reversal', 'adjustment']).default('payment'),
  paymentMethod: z.string().trim().min(1).max(60).default('Cash'),
  referenceNumber: z.string().trim().max(100).optional().nullable(),
  notes: z.string().trim().max(300).optional().nullable(),
  receivedAt: z.string().trim().max(40).optional().nullable(),
  waiveLateFee: z.boolean().optional().default(false),
});

export const cancelOrderSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(3, 'Please provide a cancellation reason (at least 3 characters)')
    .max(300, 'Cancellation reason must be 300 characters or fewer'),
});
