import { Router } from 'express';
import { and, desc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import { getRuntimeDb, getRuntimeTables } from '../../db/runtime.ts';
import { requireAuth, requireOwner, type AuthRequest } from '../auth-middleware.ts';
import { getDateRangeBounds, getKarachiDateParts } from '../format.ts';
import {
  baseAnalyticsQuerySchema,
  inventoryAnalyticsQuerySchema,
  productPerformanceQuerySchema,
  recentActivityQuerySchema,
  sellerDashboardQuerySchema,
} from '../lib/validations/analytics.ts';
import {
  getOwnerCategoryPerformance,
  getOwnerInventorySummary,
  getOwnerPaymentMethods,
  getOwnerProductPerformance,
  getOwnerProfitSummary,
  getOwnerRecentActivity,
  getOwnerSalesTrends,
  getOwnerSellerDetailAnalytics,
  getOwnerSellerPerformance,
  getOwnerSummaryAnalytics,
  getSellerProductPerformance,
  getSellerRecentActivity,
  getSellerSalesTrends,
  getSellerSummaryAnalytics,
} from '../services/analytics.service.ts';

const router = Router();

// =============================================================================
// PHASE 8: OWNER ANALYTICS BFF ENDPOINTS (Strictly Owner-Only)
// =============================================================================

router.get('/dashboard/owner/summary', requireAuth, requireOwner, async (req, res) => {
  try {
    const parsed = baseAnalyticsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid query parameters' });
    }
    const result = await getOwnerSummaryAnalytics(parsed.data);
    res.json(result);
  } catch (error) {
    console.error('Owner analytics summary error:', error);
    res.status(500).json({ error: 'Failed to load owner summary analytics' });
  }
});

router.get('/dashboard/owner/sales-trends', requireAuth, requireOwner, async (req, res) => {
  try {
    const parsed = baseAnalyticsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid query parameters' });
    }
    const result = await getOwnerSalesTrends(parsed.data);
    res.json(result);
  } catch (error) {
    console.error('Owner sales trends error:', error);
    res.status(500).json({ error: 'Failed to load sales trend analytics' });
  }
});

router.get('/dashboard/owner/payment-methods', requireAuth, requireOwner, async (req, res) => {
  try {
    const parsed = baseAnalyticsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid query parameters' });
    }
    const result = await getOwnerPaymentMethods(parsed.data);
    res.json(result);
  } catch (error) {
    console.error('Owner payment methods analytics error:', error);
    res.status(500).json({ error: 'Failed to load payment methods analytics' });
  }
});

router.get('/dashboard/owner/product-performance', requireAuth, requireOwner, async (req, res) => {
  try {
    const parsed = productPerformanceQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid query parameters' });
    }
    const result = await getOwnerProductPerformance(parsed.data);
    res.json(result);
  } catch (error) {
    console.error('Owner product performance error:', error);
    res.status(500).json({ error: 'Failed to load product performance analytics' });
  }
});

router.get('/dashboard/owner/category-performance', requireAuth, requireOwner, async (req, res) => {
  try {
    const parsed = baseAnalyticsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid query parameters' });
    }
    const result = await getOwnerCategoryPerformance(parsed.data);
    res.json(result);
  } catch (error) {
    console.error('Owner category performance error:', error);
    res.status(500).json({ error: 'Failed to load category performance analytics' });
  }
});

router.get('/dashboard/owner/seller-performance', requireAuth, requireOwner, async (req, res) => {
  try {
    const parsed = baseAnalyticsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid query parameters' });
    }
    const result = await getOwnerSellerPerformance(parsed.data);
    res.json(result);
  } catch (error) {
    console.error('Owner seller performance error:', error);
    res.status(500).json({ error: 'Failed to load seller performance analytics' });
  }
});

router.get('/dashboard/owner/seller-performance/:sellerId', requireAuth, requireOwner, async (req, res) => {
  try {
    const sellerId = Number(req.params.sellerId);
    if (!Number.isInteger(sellerId) || sellerId <= 0) {
      return res.status(400).json({ error: 'Invalid seller ID' });
    }
    const parsed = baseAnalyticsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid query parameters' });
    }
    const result = await getOwnerSellerDetailAnalytics(sellerId, parsed.data);
    if (!result) {
      return res.status(404).json({ error: 'Seller account not found' });
    }
    res.json(result);
  } catch (error) {
    console.error('Owner seller detail analytics error:', error);
    res.status(500).json({ error: 'Failed to load individual seller analytics' });
  }
});

router.get('/dashboard/owner/inventory-summary', requireAuth, requireOwner, async (req, res) => {
  try {
    const parsed = inventoryAnalyticsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid query parameters' });
    }
    const result = await getOwnerInventorySummary(parsed.data);
    res.json(result);
  } catch (error) {
    console.error('Owner inventory analytics error:', error);
    res.status(500).json({ error: 'Failed to load inventory analytics' });
  }
});

router.get('/dashboard/owner/profit-summary', requireAuth, requireOwner, async (req, res) => {
  try {
    const parsed = baseAnalyticsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid query parameters' });
    }
    const result = await getOwnerProfitSummary(parsed.data);
    res.json(result);
  } catch (error) {
    console.error('Owner profit summary error:', error);
    res.status(500).json({ error: 'Failed to load profit analytics' });
  }
});

router.get('/dashboard/owner/recent-activity', requireAuth, requireOwner, async (req, res) => {
  try {
    const parsed = recentActivityQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid query parameters' });
    }
    const result = await getOwnerRecentActivity(parsed.data.limit);
    res.json(result);
  } catch (error) {
    console.error('Owner recent activity error:', error);
    res.status(500).json({ error: 'Failed to load recent shop activity' });
  }
});

// =============================================================================
// PHASE 8: SELLER ANALYTICS BFF ENDPOINTS (Strictly scoped to actor; zero cost/profit)
// =============================================================================

router.get('/dashboard/seller/summary', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = sellerDashboardQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid query parameters' });
    }
    if (parsed.data.sellerId && req.authUser!.role !== 'owner' && parsed.data.sellerId !== req.authUser!.id) {
      return res.status(403).json({ error: 'Sellers cannot access another seller\'s dashboard' });
    }
    const targetSellerId =
      req.authUser!.role === 'owner' && parsed.data.sellerId ? parsed.data.sellerId : req.authUser!.id;
    const result = await getSellerSummaryAnalytics(targetSellerId, parsed.data);
    res.json(result);
  } catch (error) {
    console.error('Seller analytics summary error:', error);
    res.status(500).json({ error: 'Failed to load seller analytics summary' });
  }
});

router.get('/dashboard/seller/sales-trends', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = sellerDashboardQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid query parameters' });
    }
    if (parsed.data.sellerId && req.authUser!.role !== 'owner' && parsed.data.sellerId !== req.authUser!.id) {
      return res.status(403).json({ error: 'Sellers cannot access another seller\'s trends' });
    }
    const targetSellerId =
      req.authUser!.role === 'owner' && parsed.data.sellerId ? parsed.data.sellerId : req.authUser!.id;
    const result = await getSellerSalesTrends(targetSellerId, parsed.data);
    res.json(result);
  } catch (error) {
    console.error('Seller sales trends error:', error);
    res.status(500).json({ error: 'Failed to load seller sales trends' });
  }
});

router.get('/dashboard/seller/product-performance', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = sellerDashboardQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid query parameters' });
    }
    if (parsed.data.sellerId && req.authUser!.role !== 'owner' && parsed.data.sellerId !== req.authUser!.id) {
      return res.status(403).json({ error: 'Sellers cannot access another seller\'s products' });
    }
    const targetSellerId =
      req.authUser!.role === 'owner' && parsed.data.sellerId ? parsed.data.sellerId : req.authUser!.id;
    const result = await getSellerProductPerformance(targetSellerId, parsed.data);
    res.json(result);
  } catch (error) {
    console.error('Seller product performance error:', error);
    res.status(500).json({ error: 'Failed to load seller product performance' });
  }
});

router.get('/dashboard/seller/recent-activity', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = sellerDashboardQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid query parameters' });
    }
    if (parsed.data.sellerId && req.authUser!.role !== 'owner' && parsed.data.sellerId !== req.authUser!.id) {
      return res.status(403).json({ error: 'Sellers cannot access another seller\'s activity' });
    }
    const targetSellerId =
      req.authUser!.role === 'owner' && parsed.data.sellerId ? parsed.data.sellerId : req.authUser!.id;
    const result = await getSellerRecentActivity(targetSellerId);
    res.json(result);
  } catch (error) {
    console.error('Seller recent activity error:', error);
    res.status(500).json({ error: 'Failed to load seller recent activity' });
  }
});

// =============================================================================
// LEGACY / PHASE 1-7 COMPATIBILITY ENDPOINTS (Preserved)
// =============================================================================

// Owner Dashboard (real-time DB derived)
router.get('/dashboard/owner', requireAuth, requireOwner, async (_req, res) => {
  try {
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
        .where(ne(orders.orderStatus, 'cancelled'))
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
        .from(returns),
      db
        .select({
          id: payments.id,
          transactionType: payments.transactionType,
          paymentMethod: payments.paymentMethod,
          amountPaisa: payments.amountPaisa,
          createdAt: payments.createdAt,
        })
        .from(payments)
        .where(gte(payments.createdAt, chartStart)),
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
        .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId)),
      db
        .select({
          id: users.id,
          fullName: users.fullName,
          username: users.username,
          role: users.role,
          isActive: users.isActive,
        })
        .from(users),
      db.select().from(categories),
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

    // Daily chart (last 14 days in Asia/Karachi)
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

    // Monthly chart (last 6 months)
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

    // Best-selling products & category-wise sales (last 30 days)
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

    // Seller performance comparison
    const sellerPerf = allUsers.map((u) => {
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
    });

    res.json({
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
    console.error('Owner dashboard error:', error);
    res.status(500).json({ error: 'Failed to load owner dashboard' });
  }
});

// Seller Dashboard (strictly operational metrics, zero purchase costs or shop profit)
router.get('/dashboard/seller', requireAuth, async (req: AuthRequest, res) => {
  try {
    const db = getRuntimeDb();
    const { customers, orders, returns } = getRuntimeTables();
    const sellerId = req.authUser!.id;
    const todayBounds = getDateRangeBounds('today');

    const [myOrders, myReturns] = await Promise.all([
      db
        .select({
          id: orders.id,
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
        .where(and(eq(orders.sellerId, sellerId), ne(orders.orderStatus, 'cancelled')))
        .orderBy(desc(orders.createdAt))
        .limit(100),
      db
        .select({
          id: returns.id,
          returnNumber: returns.returnNumber,
          invoiceNumber: returns.invoiceNumber,
          totalRefundPaisa: returns.totalRefundPaisa,
          refundedAmountPaisa: returns.refundedAmountPaisa,
          refundStatus: returns.refundStatus,
          refundMethod: returns.refundMethod,
          createdAt: returns.createdAt,
        })
        .from(returns)
        .where(eq(returns.sellerId, sellerId))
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

    res.json({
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
    console.error('Seller dashboard error:', error);
    res.status(500).json({ error: 'Failed to load seller dashboard' });
  }
});

// Sales Reports (Owner only)
router.get('/reports/sales', requireAuth, requireOwner, async (req, res) => {
  try {
    const db = getRuntimeDb();
    const { orderItems, orders, payments, returns, users } = getRuntimeTables();
    const preset = String(req.query.preset || 'last30days');
    const customStart = req.query.start ? String(req.query.start) : undefined;
    const customEnd = req.query.end ? String(req.query.end) : undefined;
    const viewMode = String(req.query.viewMode || 'transaction_date'); // 'transaction_date' | 'original_order'
    const sellerFilter = req.query.sellerId ? Number(req.query.sellerId) : null;

    const bounds = getDateRangeBounds(preset, customStart, customEnd);

    const orderConditions = [
      gte(orders.createdAt, bounds.start),
      lte(orders.createdAt, bounds.end),
      ne(orders.orderStatus, 'cancelled'),
    ];
    if (sellerFilter) orderConditions.push(eq(orders.sellerId, sellerFilter));

    const periodOrders = await db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        invoiceNumber: orders.invoiceNumber,
        sellerId: orders.sellerId,
        sellerName: users.fullName,
        subtotalPaisa: orders.subtotalPaisa,
        discountPaisa: orders.discountPaisa,
        grandTotalPaisa: orders.grandTotalPaisa,
        returnedAmountPaisa: orders.returnedAmountPaisa,
        returnStatus: orders.returnStatus,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .innerJoin(users, eq(orders.sellerId, users.id))
      .where(and(...orderConditions))
      .orderBy(desc(orders.createdAt));

    const periodOrderIds = periodOrders.map((o) => o.id);
    const periodOrderItems =
      periodOrderIds.length > 0
        ? await db.select().from(orderItems).where(inArray(orderItems.orderId, periodOrderIds))
        : [];

    const returnConditions = [gte(returns.createdAt, bounds.start), lte(returns.createdAt, bounds.end)];
    if (sellerFilter) returnConditions.push(eq(returns.sellerId, sellerFilter));

    const periodReturnsByDate = await db
      .select({
        id: returns.id,
        orderId: returns.orderId,
        sellerId: returns.sellerId,
        sellerName: users.fullName,
        totalRefundPaisa: returns.totalRefundPaisa,
        createdAt: returns.createdAt,
      })
      .from(returns)
      .innerJoin(users, eq(returns.sellerId, users.id))
      .where(and(...returnConditions));

    const periodPayments = await db
      .select()
      .from(payments)
      .where(and(gte(payments.createdAt, bounds.start), lte(payments.createdAt, bounds.end)));

    const grossSalesPaisa = periodOrders.reduce((s, o) => s + o.grandTotalPaisa, 0);
    const discountsPaisa = periodOrders.reduce((s, o) => s + o.discountPaisa, 0);

    const returnsPaisa =
      viewMode === 'original_order'
        ? periodOrders.reduce((s, o) => s + o.returnedAmountPaisa, 0)
        : periodReturnsByDate.reduce((s, r) => s + r.totalRefundPaisa, 0);

    const returnedOrderCount =
      viewMode === 'original_order'
        ? periodOrders.filter((o) => o.returnStatus !== 'none').length
        : new Set(periodReturnsByDate.map((r) => r.orderId)).size;

    const netSalesPaisa = grossSalesPaisa - returnsPaisa;
    const unitsSold = periodOrderItems.reduce((s, i) => s + i.quantity, 0);
    const distinctProductsSold = new Set(periodOrderItems.map((i) => i.productId)).size;
    const averageOrderValuePaisa =
      periodOrders.length > 0 ? Math.round(grossSalesPaisa / periodOrders.length) : 0;

    // Payment method breakdown
    const paymentMethodMap = new Map<string, { method: string; collectedPaisa: number; refundedPaisa: number }>();
    for (const p of periodPayments) {
      if (sellerFilter && p.sellerId !== sellerFilter) continue;
      const entry = paymentMethodMap.get(p.paymentMethod) || {
        method: p.paymentMethod,
        collectedPaisa: 0,
        refundedPaisa: 0,
      };
      if (p.transactionType === 'sale_payment' || p.transactionType === 'partial_payment') {
        entry.collectedPaisa += p.amountPaisa;
      } else if (p.transactionType === 'payment_reversal') {
        entry.collectedPaisa = Math.max(0, entry.collectedPaisa - p.amountPaisa);
      } else if (p.transactionType === 'refund' || p.transactionType === 'store_credit') {
        entry.refundedPaisa += p.amountPaisa;
      }
      paymentMethodMap.set(p.paymentMethod, entry);
    }

    // Seller-wise breakdown
    const sellerMap = new Map<
      number,
      {
        sellerId: number;
        sellerName: string;
        orderCount: number;
        grossSalesPaisa: number;
        returnsCount: number;
        returnsPaisa: number;
        netSalesPaisa: number;
      }
    >();
    for (const o of periodOrders) {
      const s = sellerMap.get(o.sellerId) || {
        sellerId: o.sellerId,
        sellerName: o.sellerName,
        orderCount: 0,
        grossSalesPaisa: 0,
        returnsCount: 0,
        returnsPaisa: 0,
        netSalesPaisa: 0,
      };
      s.orderCount += 1;
      s.grossSalesPaisa += o.grandTotalPaisa;
      if (viewMode === 'original_order' && o.returnedAmountPaisa > 0) {
        s.returnsCount += 1;
        s.returnsPaisa += o.returnedAmountPaisa;
      }
      sellerMap.set(o.sellerId, s);
    }
    if (viewMode === 'transaction_date') {
      for (const r of periodReturnsByDate) {
        const s = sellerMap.get(r.sellerId) || {
          sellerId: r.sellerId,
          sellerName: r.sellerName,
          orderCount: 0,
          grossSalesPaisa: 0,
          returnsCount: 0,
          returnsPaisa: 0,
          netSalesPaisa: 0,
        };
        s.returnsCount += 1;
        s.returnsPaisa += r.totalRefundPaisa;
        sellerMap.set(r.sellerId, s);
      }
    }
    for (const s of sellerMap.values()) {
      s.netSalesPaisa = s.grossSalesPaisa - s.returnsPaisa;
    }

    res.json({
      range: {
        label: bounds.label,
        start: bounds.start.toISOString(),
        end: bounds.end.toISOString(),
        viewMode,
      },
      summary: {
        grossSalesPaisa,
        returnsPaisa,
        netSalesPaisa,
        orderCount: periodOrders.length,
        returnedOrderCount,
        distinctProductsSold,
        unitsSold,
        averageOrderValuePaisa,
        discountsPaisa,
      },
      paymentBreakdown: Array.from(paymentMethodMap.values()),
      sellerBreakdown: Array.from(sellerMap.values()),
      orders: periodOrders.slice(0, 100),
    });
  } catch (error) {
    console.error('Sales report error:', error);
    res.status(500).json({ error: 'Failed to generate sales report' });
  }
});

// Inventory Report (Owner only)
router.get('/reports/inventory', requireAuth, requireOwner, async (_req, res) => {
  try {
    const db = getRuntimeDb();
    const { categories, inventoryBalances, products } = getRuntimeTables();
    const rows = await db
      .select({
        id: products.id,
        sku: products.sku,
        name: products.name,
        categoryName: categories.name,
        unit: products.unit,
        currentQty: sql<number>`coalesce(${inventoryBalances.quantityOnHand}, ${products.currentQty})`,
        minStockLevel: products.minStockLevel,
        purchasePricePaisa: sql<number>`coalesce(${inventoryBalances.weightedAverageCostPaisa}, ${products.purchasePricePaisa})`,
        sellingPricePaisa: products.sellingPricePaisa,
        status: products.status,
      })
      .from(products)
      .leftJoin(categories, eq(products.categoryId, categories.id))
      .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId));

    const active = rows.filter((p) => p.status === 'active');
    let totalUnits = 0;
    let totalCostValuePaisa = 0;
    let totalRetailValuePaisa = 0;
    let lowStockCount = 0;
    let outOfStockCount = 0;

    const items = active.map((p) => {
      const costVal = p.currentQty * p.purchasePricePaisa;
      const retailVal = p.currentQty * p.sellingPricePaisa;
      totalUnits += p.currentQty;
      totalCostValuePaisa += costVal;
      totalRetailValuePaisa += retailVal;
      if (p.currentQty === 0) outOfStockCount += 1;
      else if (p.currentQty <= p.minStockLevel) lowStockCount += 1;

      return {
        ...p,
        costValuePaisa: costVal,
        retailValuePaisa: retailVal,
        potentialMarginPaisa: retailVal - costVal,
      };
    });

    res.json({
      summary: {
        activeProducts: active.length,
        totalUnits,
        totalCostValuePaisa,
        totalRetailValuePaisa,
        potentialGrossProfitPaisa: totalRetailValuePaisa - totalCostValuePaisa,
        lowStockCount,
        outOfStockCount,
      },
      items,
    });
  } catch (error) {
    console.error('Inventory report error:', error);
    res.status(500).json({ error: 'Failed to load inventory report' });
  }
});

// Owner-only Profit & Loss Report
router.get('/reports/profit-loss', requireAuth, requireOwner, async (req, res) => {
  try {
    const db = getRuntimeDb();
    const { expenses, orderItems, orders, returnItems, returns } = getRuntimeTables();
    const preset = String(req.query.preset || 'current_month');
    const customStart = req.query.start ? String(req.query.start) : undefined;
    const customEnd = req.query.end ? String(req.query.end) : undefined;
    const bounds = getDateRangeBounds(preset, customStart, customEnd);

    const [periodOrders, periodReturns, periodExpenses] = await Promise.all([
      db
        .select()
        .from(orders)
        .where(
          and(
            gte(orders.createdAt, bounds.start),
            lte(orders.createdAt, bounds.end),
            ne(orders.orderStatus, 'cancelled')
          )
        ),
      db
        .select()
        .from(returns)
        .where(and(gte(returns.createdAt, bounds.start), lte(returns.createdAt, bounds.end))),
      db
        .select()
        .from(expenses)
        .where(
          and(
            eq(expenses.status, 'posted'),
            gte(expenses.expenseDate, bounds.start),
            lte(expenses.expenseDate, bounds.end)
          )
        ),
    ]);

    const orderIds = periodOrders.map((o) => o.id);
    const oItems =
      orderIds.length > 0
        ? await db.select().from(orderItems).where(inArray(orderItems.orderId, orderIds))
        : [];

    const returnIds = periodReturns.map((r) => r.id);
    const rItems =
      returnIds.length > 0
        ? await db.select().from(returnItems).where(inArray(returnItems.returnId, returnIds))
        : [];

    const grossSalesPaisa = periodOrders.reduce((s, o) => s + o.grandTotalPaisa, 0);
    const totalDiscountsPaisa = periodOrders.reduce((s, o) => s + o.discountPaisa, 0);
    const returnsPaisa = periodReturns.reduce((s, r) => s + r.totalRefundPaisa, 0);
    const netRevenuePaisa = grossSalesPaisa - returnsPaisa;

    // Cost of goods sold using historical purchase cost snapshot at sale
    const grossCogsPaisa = oItems.reduce(
      (s, i) => s + i.quantity * i.unitPurchaseCostPaisa,
      0
    );

    // Only restocked returns reverse COGS; damaged/non-resaleable returns remain cost loss
    let restockedCogsReversalPaisa = 0;
    let damagedReturnCostLossPaisa = 0;
    for (const ri of rItems) {
      const cost = ri.quantity * ri.unitPurchaseCostPaisa;
      if (ri.disposition === 'restock') {
        restockedCogsReversalPaisa += cost;
      } else {
        damagedReturnCostLossPaisa += cost;
      }
    }

    const retainedCogsPaisa = Math.max(0, grossCogsPaisa - restockedCogsReversalPaisa);
    const grossProfitPaisa = netRevenuePaisa - retainedCogsPaisa;

    // Operating expenses (never mixed with stock purchases)
    const operatingExpensesPaisa = periodExpenses.reduce((s, e) => s + e.amountPaisa, 0);
    const expenseByCategory = new Map<string, number>();
    for (const e of periodExpenses) {
      expenseByCategory.set(
        e.category,
        (expenseByCategory.get(e.category) || 0) + e.amountPaisa
      );
    }

    const netProfitEstimatePaisa = grossProfitPaisa - operatingExpensesPaisa;

    res.json({
      range: {
        label: bounds.label,
        start: bounds.start.toISOString(),
        end: bounds.end.toISOString(),
      },
      costingMethod:
        'Historical Snapshot Purchase Cost at Sale (restocked returns reverse COGS; damaged/non-resaleable returns remain absorbed in COGS; stock purchases excluded from operating expenses)',
      statement: {
        grossSalesPaisa,
        totalDiscountsPaisa,
        returnsPaisa,
        netRevenuePaisa,
        grossCogsPaisa,
        restockedCogsReversalPaisa,
        damagedReturnCostLossPaisa,
        retainedCogsPaisa,
        grossProfitPaisa,
        operatingExpensesPaisa,
        netProfitEstimatePaisa,
      },
      expenseBreakdown: Array.from(expenseByCategory.entries()).map(([category, amountPaisa]) => ({
        category,
        amountPaisa,
      })),
    });
  } catch (error) {
    console.error('Profit and loss error:', error);
    res.status(500).json({ error: 'Failed to compute profit & loss statement' });
  }
});

export default router;
