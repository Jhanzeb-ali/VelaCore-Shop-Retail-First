import type { NextRequest } from 'next/server';
import { and, desc, eq, inArray, type SQL } from 'drizzle-orm';
import { getRuntimeDb, getRuntimeTables } from '@velacore/db/runtime.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
  resolveRouteShopScope,
} from '../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, { checkCsrf: false });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);
    const db = getRuntimeDb();
    const { customers, payments, shops, users } = getRuntimeTables();
    const typeFilter = String(req.nextUrl.searchParams.get('type') || 'all');

    const conditions: SQL[] = [];
    if (scope.mode === 'single') {
      conditions.push(eq(payments.shopId, scope.shopId));
    } else if (scope.shopIds.length > 0) {
      conditions.push(inArray(payments.shopId, scope.shopIds));
    }
    if (typeFilter !== 'all') {
      conditions.push(eq(payments.transactionType, typeFilter));
    }

    const rows = await db
      .select({
        id: payments.id,
        shopId: payments.shopId,
        shopCode: shops.code,
        shopName: shops.name,
        paymentNumber: payments.paymentNumber,
        referenceType: payments.referenceType,
        referenceId: payments.referenceId,
        orderId: payments.orderId,
        returnId: payments.returnId,
        customerName: customers.name,
        paymentMethod: payments.paymentMethod,
        transactionType: payments.transactionType,
        amountPaisa: payments.amountPaisa,
        sellerId: payments.sellerId,
        sellerName: users.fullName,
        notes: payments.notes,
        createdAt: payments.createdAt,
      })
      .from(payments)
      .leftJoin(shops, eq(payments.shopId, shops.id))
      .leftJoin(customers, eq(payments.customerId, customers.id))
      .leftJoin(users, eq(payments.sellerId, users.id))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(payments.createdAt), desc(payments.id))
      .limit(300);

    return jsonOk({ payments: rows });
  } catch (error) {
    return handleApiError('Next.js GET /api/payments error:', error, {
      fallbackMessage: 'Failed to load payment ledger',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
