import { z } from 'zod';

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_.-]{3,32}$/, 'Username must be 3-32 lowercase letters, numbers, or _ . -');

export const bootstrapOwnerSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required').max(100),
  username: usernameSchema,
  email: z.string().trim().email('Valid email is required').toLowerCase(),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  bootstrapSecret: z.string().trim().max(256).optional(),
  shopName: z.string().trim().min(2).max(120).optional(),
  contactNumber: z.string().trim().max(40).optional(),
  shopAddress: z.string().trim().max(250).optional(),
});

export const loginSchema = z.object({
  identifier: z.string().trim().min(1, 'Username or email is required').max(120),
  password: z.string().min(1, 'Password is required').max(128),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required').max(128),
  newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
});

export const createSellerSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required').max(100),
  username: usernameSchema,
  email: z.string().trim().email('Valid email is required').toLowerCase().optional().nullable(),
  phone: z.string().trim().max(40).optional().nullable(),
  password: z.string().min(8, 'Temporary password must be at least 8 characters').max(128),
  assignedShopId: z.number().int().positive().optional().nullable(),
});

export const updateSellerSchema = z.object({
  fullName: z.string().trim().min(2).max(100).optional(),
  phone: z.string().trim().max(40).optional().nullable(),
  isActive: z.boolean().optional(),
  isArchived: z.boolean().optional(),
  assignedShopId: z.number().int().positive().optional().nullable(),
  newPassword: z.string().min(8).max(128).optional(),
});

export const resetSellerPasswordSchema = z.object({
  newPassword: z.string().min(8, 'Temporary password must be at least 8 characters').max(128),
});
