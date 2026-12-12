import { z } from 'zod';
import {
  BATCH_STATUSES,
  INVENTORY_ADJUSTMENT_TYPES,
  PURCHASE_PAYMENT_METHODS,
  parsePkrToPaisaStrict,
} from '../../../shared/catalog.ts';
import { isValidYmd } from '../../format.ts';
import { isValidCustomerPhone } from './sales.ts';

export function normalizeSupplierName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

export const priceInputSchema = z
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

export const listInventoryQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  categoryId: z.coerce.number().int().positive().optional(),
  stock: z.enum(['all', 'in', 'low', 'out']).default('all'),
  openingStatus: z.enum(['all', 'initialized', 'pending']).default('all'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(20),
});

export const listMovementsQuerySchema = z.object({
  productId: z.coerce.number().int().positive().optional(),
  movementType: z.string().trim().max(40).default('all'),
  q: z.string().trim().max(120).optional(),
  start: z.string().trim().max(30).optional(),
  end: z.string().trim().max(30).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(300).default(50),
});

export const optionalYmdDateSchema = z
  .string()
  .trim()
  .max(20)
  .optional()
  .nullable()
  .or(z.literal(''))
  .transform((v) => (v ? v : null))
  .refine((v) => v === null || isValidYmd(v), {
    message: 'Enter a valid calendar date in YYYY-MM-DD format',
  });

export const openingStockSchema = z.object({
  productId: z.number().int().positive('Valid product ID is required'),
  quantity: z
    .number()
    .int('Opening quantity must be a whole number')
    .positive('Opening stock quantity must be greater than zero'),
  unitCostPkr: priceInputSchema,
  openingDate: z.string().trim().max(40).optional().nullable(),
  batchNumber: z.string().trim().max(80).optional().nullable(),
  manufacturingDate: optionalYmdDateSchema,
  expiryDate: optionalYmdDateSchema,
  notes: z.string().trim().max(500).optional().nullable(),
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
});

export const stockAdjustmentSchema = z.object({
  productId: z.number().int().positive('Valid product ID is required'),
  batchId: z.number().int().positive().optional().nullable(),
  adjustmentType: z.enum(INVENTORY_ADJUSTMENT_TYPES),
  quantity: z.number().int('Quantity must be a whole number').positive().optional(),
  countedQuantity: z
    .number()
    .int('Counted quantity must be a whole number')
    .min(0, 'Counted quantity cannot be negative')
    .optional(),
  unitCostPkr: priceInputSchema.optional(),
  batchNumber: z.string().trim().max(80).optional().nullable(),
  manufacturingDate: optionalYmdDateSchema,
  expiryDate: optionalYmdDateSchema,
  reason: z.string().trim().min(2, 'Adjustment reason is required').max(250),
  notes: z.string().trim().max(500).optional().nullable(),
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
});

export const damagedExpiredSchema = z.object({
  productId: z.number().int().positive('Valid product ID is required'),
  batchId: z.number().int().positive().optional().nullable(),
  quantity: z.number().int('Quantity must be a whole number').positive('Quantity must be greater than zero'),
  reason: z.string().trim().min(2, 'Reason is required').max(250),
  notes: z.string().trim().max(500).optional().nullable(),
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
});

export const SUPPLIER_NOTE_TYPES = [
  'communication',
  'availability',
  'price_negotiation',
  'delivery_commitment',
  'payment_arrangement',
  'quality_issue',
  'general',
] as const;

export const listSuppliersQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  status: z.enum(['active', 'inactive', 'archived', 'all']).default('active'),
  city: z.string().trim().max(80).optional(),
  balanceStatus: z.enum(['all', 'has_balance', 'clear']).default('all'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export const createSupplierSchema = z.object({
  supplierCode: z
    .string()
    .trim()
    .min(3, 'Supplier code must be at least 3 characters')
    .max(30, 'Supplier code must be 30 characters or fewer')
    .regex(/^[A-Za-z0-9_-]+$/, 'Supplier code may only contain letters, numbers, hyphens, or underscores')
    .optional()
    .nullable()
    .or(z.literal(''))
    .transform((v) => (v ? v.toUpperCase() : null)),
  name: z
    .string()
    .trim()
    .min(2, 'Supplier name must be at least 2 characters')
    .max(120, 'Supplier name must be 120 characters or fewer'),
  contactPerson: z.string().trim().max(120).optional().nullable(),
  phone: z
    .string()
    .trim()
    .max(40)
    .optional()
    .nullable()
    .refine((val) => isValidCustomerPhone(val), {
      message: 'Enter a valid phone number (7 to 15 digits)',
    }),
  alternatePhone: z
    .string()
    .trim()
    .max(40)
    .optional()
    .nullable()
    .refine((val) => isValidCustomerPhone(val), {
      message: 'Enter a valid alternate phone number (7 to 15 digits)',
    }),
  email: z
    .string()
    .trim()
    .email('Invalid email address')
    .max(120)
    .optional()
    .nullable()
    .or(z.literal(''))
    .transform((val) => (val === '' ? null : val)),
  address: z.string().trim().max(300).optional().nullable(),
  city: z.string().trim().max(80).optional().nullable(),
  taxRegistrationNumber: z.string().trim().max(80).optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
});

export const updateSupplierSchema = createSupplierSchema.partial();

export const createSupplierNoteSchema = z.object({
  noteType: z.enum(SUPPLIER_NOTE_TYPES).default('communication'),
  note: z
    .string()
    .trim()
    .min(2, 'Note content must be at least 2 characters')
    .max(1500, 'Note must be 1500 characters or fewer'),
});

export const supplierReportsQuerySchema = z.object({
  preset: z.string().trim().max(40).default('this_year'),
  start: z.string().trim().max(30).optional(),
  end: z.string().trim().max(30).optional(),
  supplierId: z.coerce.number().int().positive().optional(),
  purchaseStatus: z.enum(['all', 'draft', 'received', 'cancelled']).default('all'),
  balanceStatus: z.enum(['all', 'has_balance', 'clear']).default('all'),
  status: z.enum(['all', 'active', 'inactive', 'archived']).default('all'),
});

export const purchaseBatchAllocationInputSchema = z.object({
  batchNumber: z.string().trim().min(1, 'Batch number is required').max(80),
  manufacturingDate: optionalYmdDateSchema,
  expiryDate: optionalYmdDateSchema,
  quantity: z.number().int('Batch quantity must be a whole number').positive('Batch quantity must be at least 1'),
  notes: z.string().trim().max(300).optional().nullable(),
});

export const purchaseItemInputSchema = z.object({
  productId: z.number().int().positive('Valid product ID is required'),
  quantity: z.number().int('Quantity must be a whole number').positive('Quantity must be at least 1'),
  purchasePricePkr: priceInputSchema,
  discountAmountPkr: priceInputSchema.default(0),
  batches: z.array(purchaseBatchAllocationInputSchema).optional(),
});

export const listPurchasesQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  purchaseStatus: z.enum(['all', 'draft', 'received', 'cancelled']).default('all'),
  paymentStatus: z.enum(['all', 'unpaid', 'partial', 'paid']).default('all'),
  supplierId: z.coerce.number().int().positive().optional(),
  start: z.string().trim().max(30).optional(),
  end: z.string().trim().max(30).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(20),
});

export const createPurchaseSchema = z.object({
  supplierId: z.number().int().positive().optional().nullable(),
  supplierName: z.string().trim().max(120).optional().nullable(),
  supplierPhone: z.string().trim().max(40).optional().nullable(),
  supplierInvoiceNumber: z.string().trim().max(80).optional().nullable(),
  purchaseDate: z.string().trim().max(40).optional().nullable(),
  discountAmountPkr: priceInputSchema.default(0),
  additionalExpensesPkr: priceInputSchema.default(0),
  paidAmountPkr: priceInputSchema.optional(),
  paymentMethod: z.enum(PURCHASE_PAYMENT_METHODS).default('cash'),
  paymentReference: z.string().trim().max(100).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  receiveImmediately: z.boolean().default(false),
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
  items: z.array(purchaseItemInputSchema).min(1, 'At least one product item is required'),
});

export const updatePurchaseSchema = z.object({
  supplierId: z.number().int().positive().optional().nullable(),
  supplierName: z.string().trim().max(120).optional().nullable(),
  supplierPhone: z.string().trim().max(40).optional().nullable(),
  supplierInvoiceNumber: z.string().trim().max(80).optional().nullable(),
  purchaseDate: z.string().trim().max(40).optional().nullable(),
  discountAmountPkr: priceInputSchema.optional(),
  additionalExpensesPkr: priceInputSchema.optional(),
  notes: z.string().trim().max(500).optional().nullable(),
  items: z.array(purchaseItemInputSchema).min(1, 'At least one product item is required').optional(),
});

export const receivePurchaseSchema = z.object({
  paidAmountPkr: priceInputSchema.optional(),
  paymentMethod: z.enum(PURCHASE_PAYMENT_METHODS).default('cash'),
  paymentReference: z.string().trim().max(100).optional().nullable(),
  paymentNotes: z.string().trim().max(300).optional().nullable(),
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
  itemBatches: z
    .array(
      z.object({
        purchaseItemId: z.number().int().positive(),
        batches: z.array(purchaseBatchAllocationInputSchema).min(1),
      })
    )
    .optional(),
});

export const cancelPurchaseSchema = z.object({
  reason: z.string().trim().min(2, 'Cancellation reason is required').max(250).optional(),
});

export const recordPurchasePaymentSchema = z.object({
  amountPkr: priceInputSchema,
  entryType: z.enum(['payment', 'reversal', 'adjustment']).default('payment'),
  paymentMethod: z.enum(PURCHASE_PAYMENT_METHODS).default('cash'),
  referenceNumber: z.string().trim().max(100).optional().nullable(),
  notes: z.string().trim().max(400).optional().nullable(),
  paidAt: z.string().trim().max(40).optional().nullable(),
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
});

export const listBatchesQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  productId: z.coerce.number().int().positive().optional(),
  categoryId: z.coerce.number().int().positive().optional(),
  supplierId: z.coerce.number().int().positive().optional(),
  status: z.enum(['all', 'non_depleted', ...BATCH_STATUSES]).default('non_depleted'),
  expiryWindow: z.enum(['all', 'expired', '7', '30', '60', '90', 'missing']).default('all'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(250).default(50),
});

export const quarantineBatchSchema = z.object({
  quantity: z.number().int().positive('Quarantine quantity must be at least 1').optional(),
  reason: z.string().trim().min(2, 'Quarantine reason is required').max(250),
  notes: z.string().trim().max(500).optional().nullable(),
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
});

export const releaseBatchSchema = z.object({
  quantity: z.number().int().positive('Release quantity must be at least 1').optional(),
  reason: z.string().trim().min(2, 'Release reason is required').max(250),
  notes: z.string().trim().max(500).optional().nullable(),
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
});

export const writeOffBatchSchema = z.object({
  writeOffType: z.enum(['expired', 'damaged', 'lost']),
  quantity: z.number().int().positive('Write-off quantity must be at least 1').optional(),
  reason: z.string().trim().min(2, 'Write-off reason is required').max(250),
  notes: z.string().trim().max(500).optional().nullable(),
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
});

export const listExpiryQuerySchema = z.object({
  window: z.enum(['all', 'expired', '7', '30', '60', '90', 'missing']).default('all'),
  q: z.string().trim().max(120).optional(),
  categoryId: z.coerce.number().int().positive().optional(),
  supplierId: z.coerce.number().int().positive().optional(),
  status: z.enum(['all', 'active', 'quarantined', 'expired', 'written_off']).default('all'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(250).default(50),
});

export const reorderSuggestionsQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  categoryId: z.coerce.number().int().positive().optional(),
  supplierId: z.coerce.number().int().positive().optional(),
  urgency: z.enum(['all', 'out_of_stock', 'low_stock', 'below_target']).default('all'),
});

export const createStockCountSchema = z.object({
  scopeType: z.enum(['full', 'category', 'custom']).default('full'),
  categoryId: z.number().int().positive().optional().nullable(),
  productIds: z.array(z.number().int().positive()).optional(),
  notes: z.string().trim().max(500).optional().nullable(),
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
});

export const updateStockCountItemsSchema = z.object({
  notes: z.string().trim().max(500).optional().nullable(),
  items: z
    .array(
      z.object({
        itemId: z.number().int().positive('Valid stock count item ID is required'),
        countedQuantity: z
          .number()
          .int('Counted quantity must be a whole number')
          .min(0, 'Counted quantity cannot be negative')
          .nullable(),
        adjustmentReason: z.string().trim().max(250).optional().nullable(),
        notes: z.string().trim().max(400).optional().nullable(),
      })
    )
    .min(1, 'Provide at least one stock count line update'),
});

export const completeStockCountSchema = z.object({
  acknowledgeConcurrentChanges: z.boolean().default(false),
  notes: z.string().trim().max(500).optional().nullable(),
  idempotencyKey: z.string().trim().min(6).max(120).optional(),
});

export const cancelStockCountSchema = z.object({
  reason: z.string().trim().min(2, 'Cancellation reason is required').max(250),
});
