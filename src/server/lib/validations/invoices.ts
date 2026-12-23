import { z } from 'zod';

export const INVOICE_LAYOUTS = ['classic', 'compact', 'modern'] as const;
export const PAPER_SIZES = ['58mm', '80mm', 'A4'] as const;

export const listInvoicesQuerySchema = z.object({
  preset: z.string().trim().default('last30days'),
  start: z.string().trim().optional(),
  end: z.string().trim().optional(),
  q: z.string().trim().max(120).optional(),
  paymentStatus: z.enum(['all', 'paid', 'partial', 'unpaid']).default('all'),
  invoiceStatus: z.enum(['all', 'issued', 'void']).default('all'),
  sellerId: z.coerce.number().int().positive().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(25),
});

export const reprintInvoiceSchema = z.object({
  paperSize: z.enum(PAPER_SIZES).optional(),
  layout: z.enum(INVOICE_LAYOUTS).optional(),
});

export const issuePaymentReceiptSchema = z.object({
  paymentId: z.number().int().positive('Valid payment ID is required'),
});

export const listPaymentReceiptsQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  orderId: z.coerce.number().int().positive().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(25),
});

export const updateInvoiceSettingsSchema = z
  .object({
    shopName: z.string().trim().min(2, 'Shop name must be at least 2 characters').max(120).optional(),
    shopLogoUrl: z.string().trim().max(500).optional().nullable(),
    contactNumber: z.string().trim().min(3, 'Contact number is required').max(40).optional(),
    shopEmail: z
      .union([z.string().trim().email('Enter a valid email address').max(120), z.literal('')])
      .optional()
      .nullable()
      .transform((v) => (v === '' ? null : v)),
    shopAddress: z.string().trim().min(3, 'Shop address is required').max(250).optional(),
    invoiceFooter: z.string().trim().max(300).optional(),
    returnPolicy: z.string().trim().max(500).optional(),
    thankYouMessage: z.string().trim().max(250).optional(),
    defaultInvoiceLayout: z.enum(INVOICE_LAYOUTS).optional(),
    defaultPaperSize: z.enum(PAPER_SIZES).optional(),
    thermalPaperWidth: z.enum(PAPER_SIZES).optional(),
    showSkuOnInvoice: z.boolean().optional(),
    showSellerOnInvoice: z.boolean().optional(),
    showReturnPolicyOnInvoice: z.boolean().optional(),
    autoPrintReceipt: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: 'Provide at least one invoice setting to update',
  });
