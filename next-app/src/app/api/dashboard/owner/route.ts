import type { NextRequest } from 'next/server';
import { and, desc, eq, gte, inArray, ne, or, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { getRuntimeDb, getRuntimeTables } from '@velacore/db/runtime.ts';
import {
  getDateRangeBounds,
  getKarachiDateParts,
} from '@velacore/server/format.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

function scopeCond(col: AnyColumn, shopId: number | null, shopIds: number[] | null): SQL | undefined {
  if (shopId) return eq(col, shopId);
  if (shopIds && shopIds.length > 0) return inArray(col, shopIds);
  return undefined;
}

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const db = getRuntimeDb();
    const {
      categories,
      customers,
      inventoryBalances,
      orderItems,
      orders,
      payments,
      products,
      returns,
      users,
    } = getRuntimeTables();

    const todayBounds = getDateRangeBounds('today');
    const weekBounds = getDateRangeBounds('current_week');
    const monthBounds = getDateRangeBounds('current_month');
    const chartStart = getDateRangeBounds('last30days').start;

    const ordShop = scopeCond(orders.shopId, scope.shopId, scope.shopIds);
    const retShop = scopeCond(returns.shopId, scope.shopId, scope.shopIds);
    const payShop = scopeCond(payments.shopId, scope.shopId, scope.shopIds);
    const prodShop = scopeCond(products.shopId, scope.shopId, scope.shopIds);
    const catShop = scopeCond(categories.shopId, scope.shopId, scope.shopIds);
    const userShop = scopeCond(users.assignedShopId, scope.shopId, scope.shopIds);

    const [
      allOrders,
      allReturns,
      allPayments,
      allProducts,
      allUsers,
      allCategories,
    ] = await Promise.all([
      db
        .select({
          id: orders.id,
          orderNumber: orders.orderNumber,
          invoiceNumber: orders.invoiceNumber,
          customerName: customers.name,
          sellerId: orders.sellerId,
          sellerName: users.fullName,
          grandTotalPaisa: orders.grandTotalPaisa,
          paidAmountPaisa: orders.paidAmountPaisa,
          returnedAmountPaisa: orders.returnedAmountPaisa,
          paymentStatus: orders.paymentStatus,
          returnStatus: orders.returnStatus,
          createdAt: orders.createdAt,
        })
        .from(orders)
        .innerJoin(customers, eq(orders.customerId, customers.id))
        .innerJoin(users, eq(orders.sellerId, users.id))
        .where(ordShop ? and(ne(orders.orderStatus, 'cancelled'), ordShop) : ne(orders.orderStatus, 'cancelled'))
        .orderBy(desc(orders.createdAt)),
      db
        .select({
          id: returns.id,
          returnNumber: returns.returnNumber,
          sellerId: returns.sellerId,
          totalRefundPaisa: returns.totalRefundPaisa,
          flaggedForReview: returns.flaggedForReview,
          createdAt: returns.createdAt,
        })
        .from(returns)
        .where(retShop),
      db
        .select({
          id: payments.id,
          transactionType: payments.transactionType,
          paymentMethod: payments.paymentMethod,
          amountPaisa: payments.amountPaisa,
          createdAt: payments.createdAt,
        })
        .from(payments)
        .where(payShop ? and(gte(payments.createdAt, chartStart), payShop) : gte(payments.createdAt, chartStart)),
      db
        .select({
          id: products.id,
          name: products.name,
          categoryId: products.categoryId,
          currentQty: sql<number>`coalesce(${inventoryBalances.quantityOnHand}, ${products.currentQty})`,
          minStockLevel: products.minStockLevel,
          purchasePricePaisa: sql<number>`coalesce(${inventoryBalances.weightedAverageCostPaisa}, ${products.purchasePricePaisa})`,
          sellingPricePaisa: products.sellingPricePaisa,
          status: products.status,
        })
        .from(products)
        .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
        .where(prodShop),
      db
        .select({
          id: users.id,
          fullName: users.fullName,
          username: users.username,
          role: users.role,
          isActive: users.isActive,
        })
        .from(users)
        .where(userShop ? or(userShop, eq(users.role, 'owner')) : undefined),
      db.select().from(categories).where(catShop),
    ]);

    const inRange = (d: Date, b: { start: Date; end: Date }) => d >= b.start && d <= b.end;

    let todayGrossPaisa = 0;
    let todayReturnsPaisa = 0;
    let todayReceivedPaymentsPaisa = 0;
    let weekGrossPaisa = 0;
    let weekReturnsPaisa = 0;
    let monthGrossPaisa = 0;
    let monthReturnsPaisa = 0;
    let outstandingCustomerBalancesPaisa = 0;

    for (const o of allOrders) {
      if (inRange(o.createdAt, todayBounds)) todayGrossPaisa += o.grandTotalPaisa;
      if (inRange(o.createdAt, weekBounds)) weekGrossPaisa += o.grandTotalPaisa;
      if (inRange(o.createdAt, monthBounds)) monthGrossPaisa += o.grandTotalPaisa;
      const net = Math.max(0, o.grandTotalPaisa - o.returnedAmountPaisa);
      outstandingCustomerBalancesPaisa += Math.max(0, net - o.paidAmountPaisa);
    }

    for (const r of allReturns) {
      if (inRange(r.createdAt, todayBounds)) todayReturnsPaisa += r.totalRefundPaisa;
      if (inRange(r.createdAt, weekBounds)) weekReturnsPaisa += r.totalRefundPaisa;
      if (inRange(r.createdAt, monthBounds)) monthReturnsPaisa += r.totalRefundPaisa;
    }

    for (const p of allPayments) {
      if (inRange(p.createdAt, todayBounds)) {
        if (p.transactionType === 'sale_payment' || p.transactionType === 'partial_payment') {
          todayReceivedPaymentsPaisa += p.amountPaisa;
        } else if (p.transactionType === 'payment_reversal') {
          todayReceivedPaymentsPaisa = Math.max(0, todayReceivedPaymentsPaisa - p.amountPaisa);
        }
      }
    }

    const activeProducts = allProducts.filter((p) => p.status === 'active');
    let totalStockUnits = 0;
    let lowStockCount = 0;
    let outOfStockCount = 0;
    let inventoryCostValuePaisa = 0;

    for (const p of activeProducts) {
      totalStockUnits += p.currentQty;
      inventoryCostValuePaisa += p.currentQty * p.purchasePricePaisa;
      if (p.currentQty === 0) outOfStockCount += 1;
      else if (p.currentQty <= p.minStockLevel) lowStockCount += 1;
    }

    const dailyMap = new Map<string, { date: string; grossPaisa: number; returnsPaisa: number }>();
    const now = new Date();
    for (let i = 13; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 86_400_000);
      const ymd = getKarachiDateParts(d).ymdDashed;
      dailyMap.set(ymd, { date: ymd, grossPaisa: 0, returnsPaisa: 0 });
    }
    for (const o of allOrders) {
      const ymd = getKarachiDateParts(o.createdAt).ymdDashed;
      const bucket = dailyMap.get(ymd);
      if (bucket) bucket.grossPaisa += o.grandTotalPaisa;
    }
    for (const r of allReturns) {
      const ymd = getKarachiDateParts(r.createdAt).ymdDashed;
      const bucket = dailyMap.get(ymd);
      if (bucket) bucket.returnsPaisa += r.totalRefundPaisa;
    }

    const monthMap = new Map<string, { month: string; grossPaisa: number; returnsPaisa: number }>();
    for (const o of allOrders) {
      const { year, month } = getKarachiDateParts(o.createdAt);
      const key = `${year}-${month}`;
      const b = monthMap.get(key) || { month: key, grossPaisa: 0, returnsPaisa: 0 };
      b.grossPaisa += o.grandTotalPaisa;
      monthMap.set(key, b);
    }
    for (const r of allReturns) {
      const { year, month } = getKarachiDateParts(r.createdAt);
      const key = `${year}-${month}`;
      const b = monthMap.get(key) || { month: key, grossPaisa: 0, returnsPaisa: 0 };
      b.returnsPaisa += r.totalRefundPaisa;
      monthMap.set(key, b);
    }

    const recentOrderIds = allOrders
      .filter((o) => o.createdAt >= chartStart)
      .map((o) => o.id);

    const catById = new Map(allCategories.map((c) => [c.id, c.name]));
    const prodById = new Map(allProducts.map((p) => [p.id, p]));

    const bestSellingMap = new Map<
      number,
      { productId: number; name: string; unitsSold: number; revenuePaisa: number }
    >();
    const categorySalesMap = new Map<string, { category: string; revenuePaisa: number; units: number }>();

    if (recentOrderIds.length > 0) {
      const items = await db
        .select()
        .from(orderItems)
        .where(inArray(orderItems.orderId, recentOrderIds));

      for (const item of items) {
        const netUnits = Math.max(0, item.quantity - item.returnedQty);
        const prod = prodById.get(item.productId);
        const approxUnitNet =
          item.quantity > 0 ? Math.round(item.netLineTotalPaisa / item.quantity) : 0;
        const netRev = netUnits * approxUnitNet;

        const prevBest = bestSellingMap.get(item.productId) || {
          productId: item.productId,
          name: item.productNameSnapshot,
          unitsSold: 0,
          revenuePaisa: 0,
        };
        prevBest.unitsSold += netUnits;
        prevBest.revenuePaisa += netRev;
        bestSellingMap.set(item.productId, prevBest);

        const catName = prod?.categoryId ? catById.get(prod.categoryId) || 'Uncategorized' : 'Uncategorized';
        const prevCat = categorySalesMap.get(catName) || {
          category: catName,
          revenuePaisa: 0,
          units: 0,
        };
        prevCat.revenuePaisa += netRev;
        prevCat.units += netUnits;
        categorySalesMap.set(catName, prevCat);
      }
    }

    const sellerPerf = allUsers
      .map((u) => {
        const sOrders = allOrders.filter((o) => o.sellerId === u.id);
        const sReturns = allReturns.filter((r) => r.sellerId === u.id);
        const grossPaisa = sOrders.reduce((s, o) => s + o.grandTotalPaisa, 0);
        const returnsPaisa = sReturns.reduce((s, r) => s + r.totalRefundPaisa, 0);
        return {
          sellerId: u.id,
          fullName: u.fullName,
          username: u.username,
          role: u.role,
          isActive: u.isActive,
          orderCount: sOrders.length,
          returnCount: sReturns.length,
          flaggedReturnsCount: sReturns.filter((r) => r.flaggedForReview).length,
          grossSalesPaisa: grossPaisa,
          returnsProcessedPaisa: returnsPaisa,
          netContributionPaisa: grossPaisa - returnsPaisa,
        };
      })
      .filter((u) => u.role !== 'owner' || u.orderCount > 0 || u.returnCount > 0);

    return jsonOk({
      cards: {
        todayGrossSalesPaisa: todayGrossPaisa,
        todayReturnsPaisa,
        todayNetSalesPaisa: todayGrossPaisa - todayReturnsPaisa,
        todayReceivedPaymentsPaisa,
        weeklyNetSalesPaisa: weekGrossPaisa - weekReturnsPaisa,
        monthlyNetSalesPaisa: monthGrossPaisa - monthReturnsPaisa,
        totalProducts: activeProducts.length,
        totalStockUnits,
        lowStockCount,
        outOfStockCount,
        inventoryCostValuePaisa,
        outstandingCustomerBalancesPaisa,
      },
      charts: {
        daily: Array.from(dailyMap.values()).map((d) => ({
          ...d,
          netPaisa: d.grossPaisa - d.returnsPaisa,
        })),
        monthly: Array.from(monthMap.values())
          .sort((a, b) => a.month.localeCompare(b.month))
          .slice(-6)
          .map((m) => ({ ...m, netPaisa: m.grossPaisa - m.returnsPaisa })),
        bestSelling: Array.from(bestSellingMap.values())
          .sort((a, b) => b.revenuePaisa - a.revenuePaisa)
          .slice(0, 6),
        categorySales: Array.from(categorySalesMap.values()).sort(
          (a, b) => b.revenuePaisa - a.revenuePaisa
        ),
      },
      sellerPerformance: sellerPerf,
      recentOrders: allOrders.slice(0, 10),
      flaggedReturnsCount: allReturns.filter((r) => r.flaggedForReview).length,
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/dashboard/owner error:', error, {
      fallbackMessage: 'Failed to load owner dashboard',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
