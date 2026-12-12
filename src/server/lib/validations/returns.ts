import { z } from 'zod';
import {
  REFUND_METHODS,
  REFUND_STATUSES,
  RETURN_DISPOSITIONS,
  RETURN_REASONS,
} from '../../../shared/catalog.ts';
import { pkrAmountSchema } from './sales.ts';

export const lookupReturnOrdersQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .min(1, 'Enter an invoice number, order ID, customer name, or phone number')
    .max(120),
});

export const initialRefundSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
  amountPkr: pkrAmountSchema.refine((v) => v > 0, 'Refund amount must be greater than zero'),
  refundMethod: z.enum(REFUND_METHODS),
  referenceNumber: z.string().trim().max(100).optional().nullable(),
  notes: z.string().trim().max(400).optional().nullable(),
});

export const createReturnSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
  orderId: z.number().int().positive('Valid original order ID is required'),
  reason: z.enum(RETURN_REASONS),
  reasonNote: z.string().trim().max(500).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  items: z
    .array(
      z.object({
        orderItemId: z.number().int().positive('Valid order item ID is required'),
        quantity: z
          .number()
          .int('Return quantity must be a whole number')
          .positive('Return quantity must be at least 1'),
        disposition: z.enum(RETURN_DISPOSITIONS),
      })
    )
    .min(1, 'Select at least one item to return'),
  initialRefund: initialRefundSchema.optional().nullable(),
});

export const recordRefundSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
  amountPkr: pkrAmountSchema.refine((v) => v > 0, 'Refund amount must be greater than zero'),
  refundMethod: z.enum(REFUND_METHODS),
  referenceNumber: z.string().trim().max(100).optional().nullable(),
  notes: z.string().trim().max(400).optional().nullable(),
});

export const listReturnsQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  preset: z.string().trim().max(40).default('all'),
  start: z.string().trim().max(30).optional(),
  end: z.string().trim().max(30).optional(),
  sellerId: z.coerce.number().int().positive().optional(),
  reason: z.string().trim().max(80).optional(),
  refundStatus: z.enum(['all', ...REFUND_STATUSES]).default('all'),
  flagged: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
});
