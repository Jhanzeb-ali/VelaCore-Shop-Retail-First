import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { usernameSchema } from '@velacore/server/lib/validations/auth.ts';
import { validatePasswordStrength } from '@velacore/server/lib/auth/password.ts';
import { createSellerAccount } from '@velacore/server/services/seller.service.ts';
import { createShop, deleteShopSafe, listShops } from '@velacore/server/services/shop.service.ts';
import {
  apiError,
  authenticateRequest,
  getClientIp,
  handleApiError,
  jsonOk,
  parseJsonWithSchema,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const createShopBodySchema = z.object({
  name: z.string().trim().min(2, 'Shop name must be at least 2 characters').max(120),
  code: z.string().trim().max(32).optional().nullable(),
  city: z.string().trim().max(80).optional().nullable(),
  area: z.string().trim().max(120).optional().nullable(),
  address: z.string().trim().min(2, 'Shop address is required').max(250),
  phone: z.string().trim().max(40).optional().nullable(),
  email: z.string().trim().email('Valid email is required').toLowerCase().optional().nullable().or(z.literal('')),
  notes: z.string().trim().max(500).optional().nullable(),
  initialShopkeeper: z
    .object({
      fullName: z.string().trim().min(2, 'Shopkeeper full name is required').max(100),
      username: usernameSchema,
      email: z.string().trim().email('Valid shopkeeper email is required').toLowerCase().optional().nullable().or(z.literal('')),
      phone: z.string().trim().max(40).optional().nullable(),
      password: z.string().min(8, 'Temporary password must be at least 8 characters').max(128),
    })
    .optional()
    .nullable(),
});

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'shops:manage',
    });
    if (!auth.ok) return auth.response;

    const includeArchived = req.nextUrl.searchParams.get('includeArchived') === 'true';
    const search = req.nextUrl.searchParams.get('q') ?? undefined;
    const shopsList = await listShops({ includeArchived, search });

    return jsonOk({
      success: true,
      data: { shops: shopsList },
      shops: shopsList,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/owner/shops error:', error, {
      fallbackMessage: 'Failed to load shops',
    });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      ownerOnly: true,
      permission: 'shops:manage',
    });
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, createShopBodySchema, {
      fallbackMessage: 'Invalid shop payload',
    });
    if (!parsed.ok) return parsed.response;

    const data = parsed.data;
    if (data.initialShopkeeper) {
      const pwErr = validatePasswordStrength(
        data.initialShopkeeper.password,
        data.initialShopkeeper.username
      );
      if (pwErr) {
        return apiError(400, 'WEAK_PASSWORD', pwErr);
      }
    }

    const actor = { id: auth.auth.user.id, role: auth.auth.user.role };
    const ipAddress = getClientIp(req);

    const shopResult = await createShop(
      actor,
      {
        name: data.name,
        code: data.code ?? null,
        city: data.city ?? null,
        area: data.area ?? null,
        address: data.address,
        phone: data.phone ?? null,
        email: data.email || null,
        notes: data.notes ?? null,
      },
      ipAddress
    );

    if (!shopResult.ok) {
      return apiError(shopResult.status, shopResult.code, shopResult.error);
    }

    let createdShopkeeper: unknown = null;
    if (data.initialShopkeeper) {
      const sellerRes = await createSellerAccount(
        actor,
        {
          fullName: data.initialShopkeeper.fullName,
          username: data.initialShopkeeper.username,
          email: data.initialShopkeeper.email || null,
          phone: data.initialShopkeeper.phone ?? null,
          password: data.initialShopkeeper.password,
          assignedShopId: shopResult.shop.id,
        },
        ipAddress
      );
      if (!sellerRes.ok) {
        await deleteShopSafe(actor, shopResult.shop.id, ipAddress).catch(() => {});
        return apiError(sellerRes.status, sellerRes.code, sellerRes.error);
      }
      createdShopkeeper = sellerRes.seller;
    }

    return jsonOk(
      {
        success: true,
        data: { shop: shopResult.shop, shopkeeper: createdShopkeeper },
        shop: shopResult.shop,
        shopkeeper: createdShopkeeper,
        message: 'Shop created successfully',
      },
      201
    );
  } catch (error) {
    return handleApiError('Next.js POST /api/owner/shops error:', error, {
      fallbackMessage: 'Failed to create shop',
    });
  }
}
