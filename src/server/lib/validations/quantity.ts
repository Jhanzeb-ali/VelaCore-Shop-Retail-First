import { z } from 'zod';
import { MAX_DECIMAL_QTY, parseQuantityStrict } from '../../../shared/catalog.ts';

export function positiveQuantitySchema(label = 'Quantity', max = MAX_DECIMAL_QTY) {
  return z.union([z.number(), z.string()]).transform((val, ctx) => {
    try {
      return parseQuantityStrict(val, { allowZero: false, min: 0.001, max, label });
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: err instanceof Error ? err.message : `Invalid ${label.toLowerCase()}`,
      });
      return z.NEVER;
    }
  });
}

export function nonNegativeQuantitySchema(label = 'Quantity', max = MAX_DECIMAL_QTY) {
  return z.union([z.number(), z.string()]).transform((val, ctx) => {
    try {
      return parseQuantityStrict(val, { allowZero: true, min: 0, max, label });
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: err instanceof Error ? err.message : `Invalid ${label.toLowerCase()}`,
      });
      return z.NEVER;
    }
  });
}
