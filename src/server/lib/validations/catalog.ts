import { z } from 'zod';
import { PRODUCT_UNITS, parsePkrToPaisaStrict } from '../../../shared/catalog.ts';

export function normalizeCategoryName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function slugifyCategoryName(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || `cat-${Date.now()}`
  );
}

export function normalizeSku(sku: string): string {
  return sku.trim().replace(/\s+/g, ' ').toUpperCase();
}

export function normalizeBarcode(barcode: string | null | undefined): string | null {
  if (!barcode) return null;
  const cleaned = barcode.trim().replace(/\s+/g, '');
  return cleaned.length > 0 ? cleaned.toUpperCase() : null;
}

const priceInputSchema = z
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

export const listCategoriesQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['active', 'archived', 'all']).default('active'),
});

export const createCategorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Category name must be at least 2 characters')
    .max(80, 'Category name must be 80 characters or fewer'),
  description: z.string().trim().max(300, 'Description must be 300 characters or fewer').optional().nullable(),
});

export const updateCategorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Category name must be at least 2 characters')
    .max(80, 'Category name must be 80 characters or fewer')
    .optional(),
  description: z.string().trim().max(300).optional().nullable(),
  status: z.enum(['active', 'archived']).optional(),
  isActive: z.boolean().optional(),
});

export const listProductsQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  categoryId: z.coerce.number().int().positive().optional(),
  stock: z.enum(['all', 'in', 'low', 'out']).default('all'),
  status: z.enum(['active', 'archived', 'all']).default('active'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(20),
});

export const createProductSchema = z.object({
  sku: z
    .string()
    .trim()
    .min(1, 'SKU is required')
    .max(60, 'SKU must be 60 characters or fewer'),
  barcode: z.string().trim().max(80, 'Barcode must be 80 characters or fewer').optional().nullable(),
  name: z
    .string()
    .trim()
    .min(1, 'Product name is required')
    .max(160, 'Product name must be 160 characters or fewer'),
  categoryId: z.number().int().positive('Invalid category').optional().nullable(),
  brand: z.string().trim().max(100, 'Brand must be 100 characters or fewer').optional().nullable(),
  imageUrl: z.string().trim().max(500).optional().nullable(),
  imageStorageKey: z.string().trim().max(200).optional().nullable(),
  description: z.string().trim().max(1000, 'Description must be 1000 characters or fewer').optional().nullable(),
  unit: z.enum(PRODUCT_UNITS).default('Piece'),
  purchasePricePkr: priceInputSchema,
  sellingPricePkr: priceInputSchema,
  openingQty: z
    .number()
    .int('Opening stock must be a whole number')
    .min(0, 'Opening stock cannot be negative')
    .max(1_000_000, 'Opening stock cannot exceed 1,000,000')
    .default(0),
  minStockLevel: z.number().int().min(0, 'Minimum stock threshold cannot be negative').default(5),
  batchTrackingEnabled: z.boolean().optional().default(false),
  expiryTrackingEnabled: z.boolean().optional().default(false),
  defaultExpiryAlertDays: z.coerce
    .number()
    .int()
    .min(1, 'Expiry alert days must be at least 1')
    .max(365, 'Expiry alert days cannot exceed 365')
    .optional()
    .default(30),
  targetStockLevel: z.coerce
    .number()
    .int()
    .min(0, 'Target stock level cannot be negative')
    .max(1_000_000)
    .optional()
    .default(0),
  preferredSupplierId: z.number().int().positive('Invalid preferred supplier').optional().nullable(),
  openingBatchNumber: z.string().trim().max(80).optional().nullable(),
  openingManufacturingDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Manufacturing date must be YYYY-MM-DD')
    .optional()
    .nullable()
    .or(z.literal(''))
    .transform((v) => v || null),
  openingExpiryDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expiry date must be YYYY-MM-DD')
    .optional()
    .nullable()
    .or(z.literal(''))
    .transform((v) => v || null),
});

export const updateProductSchema = z.object({
  sku: z.string().trim().min(1, 'SKU cannot be empty').max(60).optional(),
  barcode: z.string().trim().max(80).optional().nullable(),
  name: z.string().trim().min(1, 'Product name cannot be empty').max(160).optional(),
  categoryId: z.number().int().positive('Invalid category').optional().nullable(),
  brand: z.string().trim().max(100).optional().nullable(),
  imageUrl: z.string().trim().max(500).optional().nullable(),
  imageStorageKey: z.string().trim().max(200).optional().nullable(),
  description: z.string().trim().max(1000).optional().nullable(),
  unit: z.enum(PRODUCT_UNITS).optional(),
  purchasePricePkr: priceInputSchema.optional(),
  sellingPricePkr: priceInputSchema.optional(),
  minStockLevel: z.number().int().min(0, 'Minimum stock threshold cannot be negative').optional(),
  batchTrackingEnabled: z.boolean().optional(),
  expiryTrackingEnabled: z.boolean().optional(),
  defaultExpiryAlertDays: z.coerce
    .number()
    .int()
    .min(1, 'Expiry alert days must be at least 1')
    .max(365, 'Expiry alert days cannot exceed 365')
    .optional(),
  targetStockLevel: z.coerce
    .number()
    .int()
    .min(0, 'Target stock level cannot be negative')
    .max(1_000_000)
    .optional(),
  preferredSupplierId: z.number().int().positive('Invalid preferred supplier').optional().nullable(),
  priceChangeReason: z.string().trim().max(200).optional().nullable(),
});

export const uploadImageSchema = z.object({
  fileName: z.string().trim().min(1, 'File name is required').max(160),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp'], {
    message: 'Only JPEG, PNG, or WebP images are supported',
  }),
  dataBase64: z.string().min(16, 'Image payload is empty').max(3_200_000, 'Image exceeds maximum upload limit'),
});

export const uploadDocumentSchema = z.object({
  fileName: z.string().trim().min(1, 'File name is required').max(160),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf'], {
    message: 'Only JPEG, PNG, WebP images or PDF documents are supported',
  }),
  dataBase64: z.string().min(16, 'Document payload is empty').max(7_500_000, 'Document exceeds maximum upload limit'),
});

export const presignUploadSchema = z.object({
  purpose: z.enum(['product', 'logo', 'expense', 'document']),
  fileName: z.string().trim().min(1, 'File name is required').max(160),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf'], {
    message: 'Only JPEG, PNG, WebP images or PDF documents are supported',
  }),
  sizeBytes: z.coerce.number().int().positive('File size must be greater than 0'),
});

export const completeDirectUploadSchema = z.object({
  purpose: z.enum(['product', 'logo', 'expense', 'document']),
  storageKey: z.string().trim().min(8, 'Invalid storage key').max(180),
  fileName: z.string().trim().min(1, 'File name is required').max(160),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf'], {
    message: 'Only JPEG, PNG, WebP images or PDF documents are supported',
  }),
  sizeBytes: z.coerce.number().int().positive().optional(),
  checksumSha256: z
    .string()
    .trim()
    .regex(/^[a-f0-9]{64}$/i, 'checksumSha256 must be a valid 64-character hex digest')
    .optional()
    .nullable(),
});
