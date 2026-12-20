import type { NextRequest } from 'next/server';
import { and, desc, eq, inArray, ne, type AnyColumn, type SQL } from 'drizzle-orm';
import { getRuntimeDb, getRuntimeTables } from '@velacore/db/runtime.ts';
import { getDateRangeBounds } from '@velacore/server/format.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function scopeCond(col: AnyColumn, shopId: number | null, shopIds: number[] | null): SQL | undefined {
  if (shopId) return eq(col, shopId);
  if (shopIds && shopIds.length > 0) return inArray(col, shopIds);
  return undefined;
}

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, { checkCsrf: false });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);
    const db = getRuntimeDb();
    const { customers, orders, returns } = getRuntimeTables();
    const sellerId = auth.auth.user.id;
    const todayBounds = getDateRangeBounds('today');

    const ordShop = scopeCond(orders.shopId, scope.shopId, scope.shopIds);
    const retShop = scopeCond(returns.shopId, scope.shopId, scope.shopIds);

    const [myOrders, myReturns] = await Promise.all([
      db
        .select({
          id: orders.id,
          shopId: orders.shopId,
          orderNumber: orders.orderNumber,
          invoiceNumber: orders.invoiceNumber,
          customerName: customers.name,
          grandTotalPaisa: orders.grandTotalPaisa,
          paidAmountPaisa: orders.paidAmountPaisa,
          returnedAmountPaisa: orders.returnedAmountPaisa,
          paymentStatus: orders.paymentStatus,
          returnStatus: orders.returnStatus,
          createdAt: orders.createdAt,
        })
        .from(orders)
        .innerJoin(customers, eq(orders.customerId, customers.id))
        .where(
          and(
            eq(orders.sellerId, sellerId),
            ne(orders.orderStatus, 'cancelled'),
            ...(ordShop ? [ordShop] : [])
          )
        )
        .orderBy(desc(orders.createdAt))
        .limit(100),
      db
        .select({
          id: returns.id,
          shopId: returns.shopId,
          returnNumber: returns.returnNumber,
          invoiceNumber: returns.invoiceNumber,
          totalRefundPaisa: returns.totalRefundPaisa,
          refundedAmountPaisa: returns.refundedAmountPaisa,
          refundStatus: returns.refundStatus,
          refundMethod: returns.refundMethod,
          createdAt: returns.createdAt,
        })
        .from(returns)
        .where(retShop ? and(eq(returns.sellerId, sellerId), retShop) : eq(returns.sellerId, sellerId))
        .orderBy(desc(returns.createdAt))
        .limit(50),
    ]);

    const todayOrders = myOrders.filter(
      (o) => o.createdAt >= todayBounds.start && o.createdAt <= todayBounds.end
    );
    const todayReturns = myReturns.filter(
      (r) => r.createdAt >= todayBounds.start && r.createdAt <= todayBounds.end
    );

    const todaySalesPaisa = todayOrders.reduce((s, o) => s + o.grandTotalPaisa, 0);
    const todayReturnsPaisa = todayReturns.reduce((s, r) => s + r.totalRefundPaisa, 0);

    return jsonOk({
      cards: {
        todayPersonalSalesPaisa: todaySalesPaisa,
        todayCompletedOrders: todayOrders.length,
        todayReturnsProcessedCount: todayReturns.length,
        todayReturnsProcessedPaisa: todayReturnsPaisa,
        totalOrdersCount: myOrders.length,
      },
      recentOrders: myOrders.slice(0, 10),
      recentReturns: myReturns.slice(0, 10),
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/dashboard/seller error:', error, {
      fallbackMessage: 'Failed to load seller dashboard',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
