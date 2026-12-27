import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  Boxes,
  CheckCircle2,
  Loader2,
  Plus,
  RotateCcw,
  ShoppingCart,
  Store,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { isPathPending, useNavigationStatus } from '../context/NavigationContext.tsx';
import { useShopScope } from '../context/ShopScopeContext.tsx';
import { DashboardSkeleton } from '../components/Loaders.tsx';
import {
  FinancialTrendChart,
  HorizontalMetricChart,
  OrderVolumeChart,
  PaymentMethodsChart,
  SalesTrendChart,
  type FinancialTrendPoint,
  type TrendBucketPoint,
} from '../components/Charts.tsx';
import {
  DatePresetSelector,
  MetricHelpIcon,
  PeriodComparisonNote,
  type AnalyticsPreset,
  type PeriodComparisonData,
} from '../components/AnalyticsControls.tsx';

interface SummaryResponse {
  range: {
    preset: string;
    label: string;
    startYmd: string;
    endYmd: string;
    previousLabel: string;
    previousStartYmd: string;
    previousEndYmd: string;
    viewMode: 'transaction_date' | 'original_order';
  };
  kpis: {
    grossSalesPaisa: number;
    returnsPaisa: number;
    returnCount: number;
    netSalesPaisa: number;
    paymentsReceivedPaisa: number;
    outstandingCustomerBalancesPaisa: number;
    unpaidOrdersCount: number;
    orderCount: number;
    unitsSold: number;
    averageOrderValuePaisa: number;
    lowStockCount: number;
    outOfStockCount: number;
    reorderNeededCount: number;
    activeProductsCount: number;
    totalSaleableUnits: number;
    totalOnHandUnits: number;
    inventoryCostValuePaisa: number;
    inventoryRetailValuePaisa: number;
    expiredBatchesCount: number;
    expiredUnitsCount: number;
    expiredCostPaisa: number;
    expiringSoonBatchesCount: number;
    expiringSoonUnitsCount: number;
    expiringSoonCostPaisa: number;
    quarantinedUnitsCount: number;
    quarantinedCostPaisa: number;
    pendingStockCountsCount: number;
    estimatedGrossProfitPaisa: number;
    retainedCogsPaisa: number;
    discountsPaisa: number;
    totalRefundsPaidPaisa: number;
    refundTransactionsCount: number;
    operatingExpensesPaisa: number;
    expenseCount: number;
  };
  comparisons: Record<string, PeriodComparisonData>;
  definitions: Record<string, string>;
  alerts: Array<{
    id: string;
    severity: 'critical' | 'warning' | 'info';
    category: string;
    title: string;
    detail: string;
    actionPath: string;
    actionLabel: string;
  }>;
  filterOptions: {
    sellers: Array<{ id: number; fullName: string; role: string; isActive: boolean }>;
    categories: Array<{ id: number; name: string }>;
    paymentMethods: string[];
  };
  shopComparison?: Array<{
    shopId: number;
    shopCode: string;
    shopName: string;
    city: string | null;
    area: string | null;
    status: 'active' | 'inactive' | 'archived';
    orderCount: number;
    grossSalesPaisa: number;
    returnsPaisa: number;
    netSalesPaisa: number;
    paymentsReceivedPaisa: number;
    operatingExpensesPaisa: number;
    retainedCogsPaisa: number;
    estimatedGrossProfitPaisa: number;
    estimatedOperatingNetPaisa: number;
    averageOrderValuePaisa: number;
    grossMarginPercent: number | null;
    lowStockCount: number;
    outOfStockCount: number;
  }>;
}

interface SalesTrendsResponse {
  series: TrendBucketPoint[];
}

interface PaymentMethodsResponse {
  totalCollectedPaisa: number;
  methods: Array<{
    method: string;
    collectedPaisa: number;
    reversedPaisa: number;
    netCollectedPaisa: number;
    refundedPaisa: number;
    transactionCount: number;
    refundCount: number;
    sharePercent: number;
  }>;
}

interface ProductPerformanceResponse {
  topChart: Array<{
    productId: number;
    productName: string;
    sku: string;
    unitsSold: number;
    returnQty: number;
    netUnitsSold: number;
    netSalesPaisa: number;
    returnValuePaisa: number;
  }>;
}

interface CategoryPerformanceResponse {
  categories: Array<{
    categoryId: number | null;
    categoryName: string;
    unitsSold: number;
    returnQty: number;
    netUnits: number;
    netSalesPaisa: number;
    sharePercent: number;
  }>;
}

interface SellerPerformanceResponse {
  attributionNote: string;
  sellers: Array<{
    sellerId: number;
    fullName: string;
    username: string;
    role: string;
    isActive: boolean;
    orderCount: number;
    unitsSold: number;
    grossSalesPaisa: number;
    attributedReturnsCount: number;
    attributedReturnsPaisa: number;
    netSalesPaisa: number;
    averageOrderValuePaisa: number;
    returnRatePercent: number | null;
    returnsProcessedCount: number;
    returnsProcessedPaisa: number;
    paymentsCollectedPaisa: number;
  }>;
}

interface ProfitSummaryResponse {
  statement: {
    grossSalesPaisa: number;
    returnsPaisa: number;
    netRevenuePaisa: number;
    grossCogsPaisa: number;
    restockedCogsReversalPaisa: number;
    damagedExpiredCostLossPaisa: number;
    retainedCogsPaisa: number;
    estimatedGrossProfitPaisa: number;
    grossMarginPercent: number | null;
    operatingExpensesPaisa: number;
    estimatedOperatingNetPaisa: number;
    inventoryPurchasedAssetPaisa: number;
  };
}

interface RecentActivityResponse {
  events: Array<{
    key: string;
    eventType: string;
    label: string;
    referenceNumber: string;
    actorName: string;
    detail: string;
    amountPaisa: number | null;
    quantityChange: number | null;
    occurredAt: string;
    linkPath: string;
  }>;
}

interface AccountingSummaryResponse {
  kpis: {
    netSalesRevenuePaisa: number;
    netCogsPaisa: number;
    grossProfitPaisa: number;
    operatingExpensesPaisa: number;
    netProfitEstimatePaisa: number;
    cashPositionPaisa: number;
    customerReceivablesPaisa: number;
    supplierPayablesPaisa: number;
    expensePayablesPaisa: number;
    unpaidExpensesCount: number;
    inventoryAssetValuePaisa: number;
    netCashFlowPaisa: number;
  };
  financialTrend: FinancialTrendPoint[];
  ledgerStatus: {
    totalJournalEntries: number;
    unbalancedEntries: number;
  };
}

export const OwnerDashboardPage: React.FC<{ onNavigate: (path: string) => void }> = ({
  onNavigate,
}) => {
  const { settings, loading: authLoading } = useAuth();
  const { isAllShopsMode, selectedShop, setSelectedShopId, shops } = useShopScope();
  const { isNavigating, pendingPath } = useNavigationStatus();
  const presetTouchedRef = useRef(false);
  const requestSeqRef = useRef(0);
  const [presetInitialized, setPresetInitialized] = useState<boolean>(() => !authLoading);
  const [preset, setPreset] = useState<AnalyticsPreset>(
    settings?.defaultDashboardPreset || 'last30days'
  );
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [viewMode, setViewMode] = useState<'transaction_date' | 'original_order'>('transaction_date');
  const [granularity, setGranularity] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [sellerId, setSellerId] = useState<string>('');
  const [categoryId, setCategoryId] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<string>('all');
  const [transactionStatus, setTransactionStatus] = useState<'all' | 'paid' | 'partial' | 'unpaid'>('all');
  const [productMetric, setProductMetric] = useState<'revenue' | 'units' | 'returns'>('revenue');

  const [summary, setSummary] = useState<SummaryResponse | null>(null);
  const [trends, setTrends] = useState<SalesTrendsResponse | null>(null);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodsResponse | null>(null);
  const [productPerf, setProductPerf] = useState<ProductPerformanceResponse | null>(null);
  const [categoryPerf, setCategoryPerf] = useState<CategoryPerformanceResponse | null>(null);
  const [sellerPerf, setSellerPerf] = useState<SellerPerformanceResponse | null>(null);
  const [profitSummary, setProfitSummary] = useState<ProfitSummaryResponse | null>(null);
  const [recentActivity, setRecentActivity] = useState<RecentActivityResponse | null>(null);
  const [accountingSummary, setAccountingSummary] = useState<AccountingSummaryResponse | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const queryString = useMemo(() => {
    const params = new URLSearchParams();
    params.set('preset', preset);
    if (preset === 'custom' && customStart && customEnd) {
      params.set('start', customStart);
      params.set('end', customEnd);
    }
    params.set('viewMode', viewMode);
    params.set('granularity', granularity);
    if (sellerId) params.set('sellerId', sellerId);
    if (categoryId) params.set('categoryId', categoryId);
    if (paymentMethod && paymentMethod !== 'all') params.set('paymentMethod', paymentMethod);
    if (transactionStatus !== 'all') params.set('transactionStatus', transactionStatus);
    return params.toString();
  }, [preset, customStart, customEnd, viewMode, granularity, sellerId, categoryId, paymentMethod, transactionStatus]);

  const loadAll = useCallback(async () => {
    if (preset === 'custom' && (!customStart || !customEnd)) {
      return;
    }
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const accParams = new URLSearchParams();
      accParams.set('preset', preset);
      if (preset === 'custom' && customStart && customEnd) {
        accParams.set('start', customStart);
        accParams.set('end', customEnd);
      }
      accParams.set('granularity', granularity);

      const [sumRes, trRes, pmRes, prRes, catRes, selRes, profRes, actRes, accRes] = await Promise.all([
        apiFetch<SummaryResponse>(`/api/dashboard/owner/summary?${queryString}`),
        apiFetch<SalesTrendsResponse>(`/api/dashboard/owner/sales-trends?${queryString}`),
        apiFetch<PaymentMethodsResponse>(`/api/dashboard/owner/payment-methods?${queryString}`),
        apiFetch<ProductPerformanceResponse>(
          `/api/dashboard/owner/product-performance?${queryString}&metric=${productMetric}&pageSize=8`
        ),
        apiFetch<CategoryPerformanceResponse>(`/api/dashboard/owner/category-performance?${queryString}`),
        apiFetch<SellerPerformanceResponse>(`/api/dashboard/owner/seller-performance?${queryString}`),
        apiFetch<ProfitSummaryResponse>(`/api/dashboard/owner/profit-summary?${queryString}`),
        apiFetch<RecentActivityResponse>(`/api/dashboard/owner/recent-activity?limit=15`),
        apiFetch<AccountingSummaryResponse>(`/api/accounting/summary?${accParams.toString()}`),
      ]);
      if (seq !== requestSeqRef.current) return;
      setSummary(sumRes);
      setTrends(trRes);
      setPaymentMethods(pmRes);
      setProductPerf(prRes);
      setCategoryPerf(catRes);
      setSellerPerf(selRes);
      setProfitSummary(profRes);
      setRecentActivity(actRes);
      setAccountingSummary(accRes);
    } catch (err: unknown) {
      if (seq !== requestSeqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load owner analytics dashboard');
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [queryString, preset, customStart, customEnd, productMetric, granularity]);

  useEffect(() => {
    if (authLoading) return;
    if (!presetTouchedRef.current && settings?.defaultDashboardPreset) {
      setPreset(settings.defaultDashboardPreset);
    }
    setPresetInitialized(true);
  }, [authLoading, settings?.defaultDashboardPreset]);

  useEffect(() => {
    if (!presetInitialized) return;
    void loadAll();
  }, [presetInitialized, loadAll]);

  const handlePresetChange = (next: AnalyticsPreset) => {
    presetTouchedRef.current = true;
    setPreset(next);
    if (next === 'custom' && !customStart && summary) {
      setCustomStart(summary.range.startYmd);
      setCustomEnd(summary.range.endYmd);
    }
  };

  const resetFilters = () => {
    presetTouchedRef.current = false;
    setPreset(settings?.defaultDashboardPreset || 'last30days');
    setViewMode('transaction_date');
    setGranularity('daily');
    setSellerId('');
    setCategoryId('');
    setPaymentMethod('all');
    setTransactionStatus('all');
  };

  if (loading && !summary) {
    return <DashboardSkeleton kpiCount={12} />;
  }

  if (error && !summary) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700 flex items-center justify-between gap-4">
        <span>{error}</span>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-800"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!summary) return null;

  const k = summary.kpis;
  const cmp = summary.comparisons;
  const defs = summary.definitions;

  const kpiCards = [
    {
      label: 'Gross Sales',
      value: formatPKR(k.grossSalesPaisa),
      tone: 'text-slate-900',
      help: defs.grossSales,
      comparison: cmp.grossSalesPaisa,
      formatType: 'currency' as const,
      invert: false,
    },
    {
      label: 'Total Returns',
      value: formatPKR(k.returnsPaisa),
      tone: k.returnsPaisa > 0 ? 'text-rose-700' : 'text-slate-900',
      help: defs.returns,
      comparison: cmp.returnsPaisa,
      formatType: 'currency' as const,
      invert: true,
      sub: `${k.returnCount} return(s)`,
    },
    {
      label: 'Net Sales',
      value: formatPKR(k.netSalesPaisa),
      tone: 'text-blue-700',
      help: defs.netSales,
      comparison: cmp.netSalesPaisa,
      formatType: 'currency' as const,
      invert: false,
    },
    {
      label: 'Payments Received',
      value: formatPKR(k.paymentsReceivedPaisa),
      tone: 'text-emerald-700',
      help: defs.paymentsReceived,
      comparison: cmp.paymentsReceivedPaisa,
      formatType: 'currency' as const,
      invert: false,
    },
    {
      label: 'Outstanding Customer Balances',
      value: formatPKR(k.outstandingCustomerBalancesPaisa),
      tone: k.outstandingCustomerBalancesPaisa > 0 ? 'text-amber-700' : 'text-slate-900',
      help: defs.outstandingCustomerBalances,
      sub: `${k.unpaidOrdersCount} unpaid/partial order(s)`,
    },
    {
      label: 'Total Orders',
      value: k.orderCount.toLocaleString('en-PK'),
      tone: 'text-slate-900',
      help: 'Completed POS orders in the selected period (cancelled excluded).',
      comparison: cmp.orderCount,
      formatType: 'integer' as const,
      invert: false,
      sub: `${k.unitsSold.toLocaleString('en-PK')} units sold`,
    },
    {
      label: 'Average Order Value',
      value: formatPKR(k.averageOrderValuePaisa),
      tone: 'text-slate-900',
      help: defs.averageOrderValue,
      comparison: cmp.averageOrderValuePaisa,
      formatType: 'currency' as const,
      invert: false,
    },
    {
      label: 'Low-Stock Products',
      value: String(k.lowStockCount),
      tone: k.lowStockCount > 0 ? 'text-amber-700' : 'text-slate-900',
      help: 'Active products above zero and at or below minimum stock threshold.',
      onClick: () => onNavigate('/owner/analytics/inventory'),
    },
    {
      label: 'Out-of-Stock Products',
      value: String(k.outOfStockCount),
      tone: k.outOfStockCount > 0 ? 'text-rose-700' : 'text-slate-900',
      help: 'Active products with zero saleable quantity currently on hand.',
      onClick: () => onNavigate('/owner/analytics/inventory'),
    },
    {
      label: 'Inventory Cost Value (WAC)',
      value: formatPKR(k.inventoryCostValuePaisa),
      tone: 'text-slate-900',
      help: defs.inventoryCostValue,
      sub:
        k.totalOnHandUnits > k.totalSaleableUnits
          ? `${k.totalSaleableUnits.toLocaleString('en-PK')} saleable · ${k.totalOnHandUnits.toLocaleString('en-PK')} on hand`
          : `${k.totalSaleableUnits.toLocaleString('en-PK')} saleable units`,
      onClick: () => onNavigate('/owner/analytics/inventory'),
    },
    {
      label: 'Reorder Suggestions',
      value: String(k.reorderNeededCount),
      tone: k.reorderNeededCount > 0 ? 'text-amber-700' : 'text-slate-900',
      help: 'Active products whose saleable stock is below minimum or target reorder level.',
      sub: 'View purchase suggestions',
      onClick: () => onNavigate('/owner/inventory/reorder'),
    },
    {
      label: 'Expired Stock (On Hand)',
      value: `${k.expiredUnitsCount.toLocaleString('en-PK')} units`,
      tone: k.expiredUnitsCount > 0 ? 'text-rose-700' : 'text-slate-900',
      help: 'Non-saleable expired batch units remaining on hand awaiting disposal write-off.',
      sub: `${k.expiredBatchesCount} batch(es) · Cost ${formatPKR(k.expiredCostPaisa)}`,
      onClick: () => onNavigate('/owner/inventory/expiry?window=expired'),
    },
    {
      label: 'Expiring ≤ 30 Days',
      value: `${k.expiringSoonUnitsCount.toLocaleString('en-PK')} units`,
      tone: k.expiringSoonUnitsCount > 0 ? 'text-amber-700' : 'text-slate-900',
      help: 'Active saleable batches expiring within 30 days (Asia/Karachi).',
      sub: `${k.expiringSoonBatchesCount} batch(es) · Cost ${formatPKR(k.expiringSoonCostPaisa)}`,
      onClick: () => onNavigate('/owner/inventory/expiry?window=30'),
    },
    {
      label: 'Quarantined Stock',
      value: `${k.quarantinedUnitsCount.toLocaleString('en-PK')} units`,
      tone: k.quarantinedUnitsCount > 0 ? 'text-amber-700' : 'text-slate-900',
      help: 'Batches held in quarantine and blocked from POS sale until released or written off.',
      sub: `Cost ${formatPKR(k.quarantinedCostPaisa)}`,
      onClick: () => onNavigate('/owner/inventory/batches'),
    },
    {
      label: 'In-Progress Stock Counts',
      value: String(k.pendingStockCountsCount),
      tone: k.pendingStockCountsCount > 0 ? 'text-blue-700' : 'text-slate-900',
      help: 'Active physical stock count sessions awaiting final reconciliation.',
      sub: 'Open stock count sessions',
      onClick: () => onNavigate('/owner/inventory/stock-counts'),
    },
    {
      label: 'Estimated Gross Profit',
      value: formatPKR(k.estimatedGrossProfitPaisa),
      tone: k.estimatedGrossProfitPaisa >= 0 ? 'text-emerald-700' : 'text-rose-700',
      help: defs.estimatedGrossProfit,
      comparison: cmp.estimatedGrossProfitPaisa,
      formatType: 'currency' as const,
      invert: false,
    },
    {
      label: 'Total Discounts Given',
      value: formatPKR(k.discountsPaisa),
      tone: 'text-slate-900',
      help: defs.discounts,
      comparison: cmp.discountsPaisa,
      formatType: 'currency' as const,
      invert: true,
    },
    {
      label: 'Total Refunds Paid',
      value: formatPKR(k.totalRefundsPaidPaisa),
      tone: k.totalRefundsPaidPaisa > 0 ? 'text-rose-700' : 'text-slate-900',
      help: defs.totalRefunds,
      comparison: cmp.totalRefundsPaidPaisa,
      formatType: 'currency' as const,
      invert: true,
      sub: `${k.refundTransactionsCount} payout(s)`,
    },
  ];

  const hasActiveFilters =
    Boolean(sellerId) || Boolean(categoryId) || paymentMethod !== 'all' || transactionStatus !== 'all';

  return (
    <div className="space-y-6">
      {/* Top Quick Operations Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm text-slate-600">
            Showing <strong className="text-slate-900">{summary.range.label}</strong> ({summary.range.startYmd} to{' '}
            {summary.range.endYmd}, PKT)
          </div>
          <div className="text-xs text-slate-500 mt-0.5">
            {viewMode === 'transaction_date'
              ? 'Transaction Date View: Sales by sale date, returns by return date.'
              : 'Original Sale Cohort View: Returns grouped with original sale date.'}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate('/owner/inventory/expiry')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {isPathPending('/owner/inventory/expiry', pendingPath, isNavigating) && (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
            )}
            {isPathPending('/owner/inventory/expiry', pendingPath, isNavigating) ? 'Opening...' : 'Expiry Monitor'}
          </button>
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate('/owner/inventory/reorder')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {isPathPending('/owner/inventory/reorder', pendingPath, isNavigating) && (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
            )}
            {isPathPending('/owner/inventory/reorder', pendingPath, isNavigating) ? 'Opening...' : 'Reorder'}
          </button>
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate('/owner/products/new')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {isPathPending('/owner/products/new', pendingPath, isNavigating) ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            )}
            {isPathPending('/owner/products/new', pendingPath, isNavigating) ? 'Opening...' : 'Add Product'}
          </button>
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate('/owner/purchases')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {isPathPending('/owner/purchases', pendingPath, isNavigating) ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
            ) : (
              <Boxes className="h-3.5 w-3.5" />
            )}
            {isPathPending('/owner/purchases', pendingPath, isNavigating) ? 'Opening...' : 'Record Purchase'}
          </button>
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate('/owner/returns')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {isPathPending('/owner/returns', pendingPath, isNavigating) ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
            ) : (
              <RotateCcw className="h-3.5 w-3.5" />
            )}
            {isPathPending('/owner/returns', pendingPath, isNavigating) ? 'Opening...' : 'Process Return'}
          </button>
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate('/owner/pos')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-75"
          >
            {isPathPending('/owner/pos', pendingPath, isNavigating) ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ShoppingCart className="h-3.5 w-3.5" />
            )}
            {isPathPending('/owner/pos', pendingPath, isNavigating) ? 'Opening POS...' : 'Open POS'}
          </button>
        </div>
      </div>

      {/* Filters & Reporting Perspective Control Bar */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <DatePresetSelector
            preset={preset}
            start={customStart}
            end={customEnd}
            onPresetChange={handlePresetChange}
            onStartChange={setCustomStart}
            onEndChange={setCustomEnd}
            onRefresh={() => void loadAll()}
            loading={loading}
          />

          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setViewMode('transaction_date')}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                viewMode === 'transaction_date'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Transaction Date
            </button>
            <button
              type="button"
              onClick={() => setViewMode('original_order')}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                viewMode === 'original_order'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Original Sale Cohort
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-2.5 pt-2 border-t border-slate-100">
          <select
            aria-label="Filter by Shopkeeper"
            value={sellerId}
            onChange={(e) => setSellerId(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-600 focus:outline-none"
          >
            <option value="">All Staff / Shopkeepers</option>
            {summary.filterOptions.sellers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.fullName} ({s.role === 'owner' ? 'Owner' : 'Shopkeeper'})
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by Category"
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-600 focus:outline-none"
          >
            <option value="">All Categories</option>
            {summary.filterOptions.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by Payment Method"
            value={paymentMethod}
            onChange={(e) => setPaymentMethod(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-600 focus:outline-none"
          >
            <option value="all">All Payment Methods</option>
            {summary.filterOptions.paymentMethods.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by Transaction Payment Status"
            value={transactionStatus}
            onChange={(e) => setTransactionStatus(e.target.value as 'all' | 'paid' | 'partial' | 'unpaid')}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-600 focus:outline-none"
          >
            <option value="all">All Payment Statuses</option>
            <option value="paid">Paid</option>
            <option value="partial">Partial</option>
            <option value="unpaid">Unpaid</option>
          </select>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              Reset Filters
            </button>
          )}
        </div>
      </div>

      {/* Multi-Shop Portfolio Overview Strip (Visible in All Shops Combined mode) */}
      {isAllShopsMode && shops.length > 0 && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div
            onClick={() => onNavigate('/owner/shops')}
            className="rounded-xl border border-slate-200 bg-white p-3.5 cursor-pointer hover:border-blue-300 transition-colors"
          >
            <div className="text-xs font-medium text-slate-500 flex items-center justify-between">
              <span>Total Registered Shops</span>
              <Store className="h-3.5 w-3.5 text-blue-700" />
            </div>
            <div className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
              {shops.length}
            </div>
            <div className="text-[11px] text-slate-500">All multi-shop branches</div>
          </div>

          <div
            onClick={() => onNavigate('/owner/shops')}
            className="rounded-xl border border-slate-200 bg-white p-3.5 cursor-pointer hover:border-blue-300 transition-colors"
          >
            <div className="text-xs font-medium text-slate-500">Active Shops</div>
            <div className="mt-1 font-mono text-xl font-semibold text-emerald-700 tabular-nums">
              {shops.filter((s) => s.status === 'active').length}
            </div>
            <div className="text-[11px] text-slate-500">Live &amp; accepting transactions</div>
          </div>

          <div
            onClick={() => onNavigate('/owner/shops')}
            className="rounded-xl border border-slate-200 bg-white p-3.5 cursor-pointer hover:border-blue-300 transition-colors"
          >
            <div className="text-xs font-medium text-slate-500">Inactive &amp; Archived Shops</div>
            <div className="mt-1 font-mono text-xl font-semibold text-amber-700 tabular-nums">
              {shops.filter((s) => s.status !== 'active').length}
            </div>
            <div className="text-[11px] text-slate-500 font-mono">
              {shops.filter((s) => s.status === 'inactive').length} inactive ·{' '}
              {shops.filter((s) => s.status === 'archived').length} archived
            </div>
          </div>

          <div
            onClick={() => onNavigate('/owner/purchases')}
            className="rounded-xl border border-slate-200 bg-white p-3.5 cursor-pointer hover:border-blue-300 transition-colors"
          >
            <div className="text-xs font-medium text-slate-500 flex items-center justify-between">
              <span>Combined Purchases (Period)</span>
              <ArrowUpRight className="h-3.5 w-3.5 text-slate-400" />
            </div>
            <div className="mt-1 font-mono text-xl font-semibold text-blue-700 tabular-nums">
              {formatPKR(profitSummary?.statement.inventoryPurchasedAssetPaisa ?? 0)}
            </div>
            <div className="text-[11px] text-slate-500">Inventory acquisitions across shops</div>
          </div>
        </div>
      )}

      {/* Live Alerts & Notifications Panel */}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Bell className="h-4 w-4 text-slate-500" />
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Shop Alerts & Action Items
            </h2>
          </div>
          <span className="text-xs font-mono text-slate-500">
            {summary.alerts.length} active alert(s)
          </span>
        </div>

        {summary.alerts.length === 0 ? (
          <div className="flex items-center gap-2 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2.5">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>All inventory levels, refunds, and receivables are currently healthy.</span>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {summary.alerts.map((alert) => {
              const cardClass =
                alert.severity === 'critical'
                  ? 'border-rose-200 bg-rose-50/70'
                  : alert.severity === 'warning'
                  ? 'border-amber-200 bg-amber-50/70'
                  : 'border-slate-200 bg-slate-50';
              return (
                <div
                  key={alert.id}
                  className={`rounded-lg border p-3 flex items-start justify-between gap-3 ${cardClass}`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                      {alert.severity !== 'info' && (
                        <AlertTriangle
                          className={`h-3.5 w-3.5 shrink-0 ${
                            alert.severity === 'critical' ? 'text-rose-700' : 'text-amber-700'
                          }`}
                        />
                      )}
                      <span className="truncate">{alert.title}</span>
                    </div>
                    <div className="mt-1 text-[11px] text-slate-600 line-clamp-2">{alert.detail}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate(alert.actionPath)}
                    className="shrink-0 text-[11px] font-semibold text-blue-700 hover:underline whitespace-nowrap"
                  >
                    {alert.actionLabel}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 13 Real-time KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-4">
        {kpiCards.map((card) => (
          <div
            key={card.label}
            onClick={card.onClick}
            className={`rounded-xl border border-slate-200 bg-white p-4 flex flex-col justify-between ${
              card.onClick ? 'cursor-pointer hover:border-blue-300 transition-colors' : ''
            }`}
          >
            <div className="text-xs font-medium text-slate-500 flex items-center justify-between gap-1">
              <span>
                {card.label}
                <MetricHelpIcon text={card.help} />
              </span>
              {card.onClick && <ArrowUpRight className="h-3.5 w-3.5 text-slate-400 shrink-0" />}
            </div>
            <div className={`mt-2 font-mono text-lg sm:text-xl font-semibold tabular-nums ${card.tone}`}>
              {card.value}
            </div>
            {card.comparison ? (
              <PeriodComparisonNote
                comparison={card.comparison}
                formatType={card.formatType}
                invertColors={card.invert}
              />
            ) : card.sub ? (
              <div className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">{card.sub}</div>
            ) : null}
          </div>
        ))}
      </div>

      {/* Sales Trend & Order Volume + Payment Methods */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Sales, Returns & Net Revenue Trend
              </h2>
              <p className="text-xs text-slate-500">
                Gross sales vs valid returns vs net sales across {summary.range.label}
              </p>
            </div>
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
              {(['daily', 'weekly', 'monthly'] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setGranularity(g)}
                  className={`rounded-md px-2.5 py-1 capitalize font-medium ${
                    granularity === g ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {g}
                </button>
              ))}
            </div>
          </div>
          <SalesTrendChart series={trends?.series || []} granularity={granularity} />
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Payment Methods Breakdown
            </h2>
            <p className="text-xs text-slate-500 mb-4">
              Net inflows recorded in payment ledger ({formatPKR(paymentMethods?.totalCollectedPaisa || 0)})
            </p>
            <PaymentMethodsChart methods={paymentMethods?.methods || []} />
          </div>
          <div className="mt-5 pt-4 border-t border-slate-100">
            <h3 className="font-display text-xs font-semibold text-slate-800 mb-2">
              Order Volume Trend
            </h3>
            <OrderVolumeChart series={trends?.series || []} granularity={granularity} />
          </div>
        </div>
      </div>

      {/* Top Products & Category Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Product Performance
              </h2>
              <p className="text-xs text-slate-500">Snapshot-preserving top products</p>
            </div>
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
                {(
                  [
                    { key: 'revenue', label: 'Revenue' },
                    { key: 'units', label: 'Units' },
                    { key: 'returns', label: 'Returns' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.key}
                    type="button"
                    onClick={() => setProductMetric(m.key)}
                    className={`rounded px-2 py-0.5 font-medium ${
                      productMetric === m.key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => onNavigate('/owner/analytics/products')}
                className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
              >
                Full Report
              </button>
            </div>
          </div>
          <HorizontalMetricChart
            items={(productPerf?.topChart || []).map((p) => ({
              label: p.productName,
              sublabel:
                productMetric === 'returns'
                  ? `${p.returnQty} returned`
                  : `${p.netUnitsSold} net units`,
              value:
                productMetric === 'units'
                  ? p.netUnitsSold
                  : productMetric === 'returns'
                  ? p.returnValuePaisa
                  : Math.max(0, p.netSalesPaisa),
            }))}
            valueFormat={productMetric === 'units' ? 'units' : 'currency'}
            barColorClass={productMetric === 'returns' ? 'bg-rose-500' : 'bg-blue-600'}
            emptyText="No matching product transactions in this period."
          />
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Category Performance
              </h2>
              <p className="text-xs text-slate-500">Uses historical sale-time category snapshots</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('/owner/reports/sales')}
              className="text-xs font-medium text-blue-700 hover:underline"
            >
              Sales Reports
            </button>
          </div>
          <HorizontalMetricChart
            items={(categoryPerf?.categories || []).map((c) => ({
              label: c.categoryName,
              sublabel: `${c.netUnits} net units · ${c.sharePercent}%`,
              value: Math.max(0, c.netSalesPaisa),
            }))}
            barColorClass="bg-slate-700"
            emptyText="No category sales in this period."
          />
        </div>
      </div>

      {/* Owner Profit & Expense Transparency Summary */}
      {profitSummary && (
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Estimated Gross Profit & Operating Expenses Summary
              </h2>
              <p className="text-xs text-slate-500">
                Stock purchases ({formatPKR(profitSummary.statement.inventoryPurchasedAssetPaisa)}) are inventory
                asset acquisitions and are excluded from COGS and expenses.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('/owner/reports/profit-loss')}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
            >
              Full Profit & Loss Statement
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 text-xs">
            <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-3">
              <div className="text-slate-500">Net Revenue</div>
              <div className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {formatPKR(profitSummary.statement.netRevenuePaisa)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-3">
              <div className="text-slate-500">Retained COGS</div>
              <div className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {formatPKR(profitSummary.statement.retainedCogsPaisa)}
              </div>
              <div className="text-[11px] text-slate-400 font-mono">
                Restocked -{formatPKR(profitSummary.statement.restockedCogsReversalPaisa)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-3">
              <div className="text-slate-500">Damaged/Expired Loss</div>
              <div className="mt-1 font-mono text-sm font-semibold text-rose-700 tabular-nums">
                {formatPKR(profitSummary.statement.damagedExpiredCostLossPaisa)}
              </div>
            </div>
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-3">
              <div className="text-emerald-800 font-medium">Estimated Gross Profit</div>
              <div className="mt-1 font-mono text-sm font-semibold text-emerald-700 tabular-nums">
                {formatPKR(profitSummary.statement.estimatedGrossProfitPaisa)}
              </div>
              <div className="text-[11px] text-emerald-700 font-mono">
                {profitSummary.statement.grossMarginPercent !== null
                  ? `${profitSummary.statement.grossMarginPercent}% margin`
                  : 'N/A margin'}
              </div>
            </div>
            <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-3">
              <div className="text-slate-500">Operating Expenses</div>
              <div className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {formatPKR(profitSummary.statement.operatingExpensesPaisa)}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-3">
              <div className="text-slate-500">Est. Operating Net</div>
              <div
                className={`mt-1 font-mono text-sm font-semibold tabular-nums ${
                  profitSummary.statement.estimatedOperatingNetPaisa >= 0 ? 'text-blue-700' : 'text-rose-700'
                }`}
              >
                {formatPKR(profitSummary.statement.estimatedOperatingNetPaisa)}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Phase 9 Accounting Position & Financial Trend */}
      {accountingSummary && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Accounting Position, Cash Flow &amp; Financial Trend
              </h2>
              <p className="text-xs text-slate-500">
                Double-entry ledger balances ({accountingSummary.ledgerStatus.totalJournalEntries} journal entries)
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onNavigate('/owner/accounting')}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Accounting Overview
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/owner/accounting/profit-loss')}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                P&amp;L Statement
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/owner/expenses')}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Expenses
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/owner/accounting/payables')}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Supplier Payables
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 text-xs">
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
              <div className="text-slate-500">Estimated Net Profit</div>
              <div
                className={`mt-1 font-mono text-sm font-semibold tabular-nums ${
                  accountingSummary.kpis.netProfitEstimatePaisa >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {formatPKR(accountingSummary.kpis.netProfitEstimatePaisa)}
              </div>
              <div className="text-[11px] text-slate-400">After posted expenses &amp; write-offs</div>
            </div>

            <div
              onClick={() => onNavigate('/owner/accounting/cash-bank')}
              className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 cursor-pointer hover:border-blue-300 transition-colors"
            >
              <div className="text-slate-500 flex items-center justify-between">
                <span>Cash &amp; Bank Position</span>
                <ArrowUpRight className="h-3.5 w-3.5 text-slate-400" />
              </div>
              <div className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {formatPKR(accountingSummary.kpis.cashPositionPaisa)}
              </div>
              <div className="text-[11px] text-slate-400">Book Cash, Bank &amp; Digital</div>
            </div>

            <div
              onClick={() => onNavigate('/owner/accounting/cash-flow')}
              className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 cursor-pointer hover:border-blue-300 transition-colors"
            >
              <div className="text-slate-500 flex items-center justify-between">
                <span>Net Cash Flow (Period)</span>
                <ArrowUpRight className="h-3.5 w-3.5 text-slate-400" />
              </div>
              <div
                className={`mt-1 font-mono text-sm font-semibold tabular-nums ${
                  accountingSummary.kpis.netCashFlowPaisa >= 0 ? 'text-blue-700' : 'text-rose-700'
                }`}
              >
                {formatPKR(accountingSummary.kpis.netCashFlowPaisa)}
              </div>
              <div className="text-[11px] text-slate-400">Payment-date inflows less outflows</div>
            </div>

            <div
              onClick={() => onNavigate('/owner/accounting/payables')}
              className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 cursor-pointer hover:border-blue-300 transition-colors"
            >
              <div className="text-slate-500 flex items-center justify-between">
                <span>Supplier Payables</span>
                <ArrowUpRight className="h-3.5 w-3.5 text-slate-400" />
              </div>
              <div
                className={`mt-1 font-mono text-sm font-semibold tabular-nums ${
                  accountingSummary.kpis.supplierPayablesPaisa > 0 ? 'text-amber-700' : 'text-slate-900'
                }`}
              >
                {formatPKR(accountingSummary.kpis.supplierPayablesPaisa)}
              </div>
              <div className="text-[11px] text-slate-400">Owed on received purchases</div>
            </div>

            <div
              onClick={() => onNavigate('/owner/expenses')}
              className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 cursor-pointer hover:border-blue-300 transition-colors"
            >
              <div className="text-slate-500 flex items-center justify-between">
                <span>Unpaid Expense Payables</span>
                <ArrowUpRight className="h-3.5 w-3.5 text-slate-400" />
              </div>
              <div
                className={`mt-1 font-mono text-sm font-semibold tabular-nums ${
                  accountingSummary.kpis.expensePayablesPaisa > 0 ? 'text-amber-700' : 'text-slate-900'
                }`}
              >
                {formatPKR(accountingSummary.kpis.expensePayablesPaisa)}
              </div>
              <div className="text-[11px] text-slate-400">
                {accountingSummary.kpis.unpaidExpensesCount} unpaid/partial expense(s)
              </div>
            </div>
          </div>

          <FinancialTrendChart series={accountingSummary.financialTrend} granularity={granularity} />
        </div>
      )}

      {/* Branch Performance Comparison (Visible in All Shops Combined mode) */}
      {isAllShopsMode && (summary.shopComparison?.length ?? 0) > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4 border-b border-slate-200">
            <div className="flex items-center gap-2">
              <Store className="h-4 w-4 text-blue-700" />
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Branch Performance Comparison
                </h2>
                <p className="text-xs text-slate-500">
                  Side-by-side revenue, profit, expenses, and stock health across all shops for{' '}
                  {summary.range.label}. Click a branch row to scope the workspace.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('/owner/shops')}
              className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
            >
              Manage Shops
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-5 py-3">Branch</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Orders</th>
                  <th className="px-4 py-3 text-right">Net Sales</th>
                  <th className="px-4 py-3 text-right">Collected</th>
                  <th className="px-4 py-3 text-right">Gross Profit</th>
                  <th className="px-4 py-3 text-right">Expenses</th>
                  <th className="px-4 py-3 text-right">Est. Net</th>
                  <th className="px-5 py-3 text-right">Stock Alerts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {summary.shopComparison!.map((row) => (
                  <tr
                    key={row.shopId}
                    onClick={() => setSelectedShopId(row.shopId)}
                    className="hover:bg-slate-50/80 cursor-pointer"
                  >
                    <td className="px-5 py-3">
                      <div className="font-medium text-blue-700">
                        {row.shopCode} · {row.shopName}
                      </div>
                      {(row.city || row.area) && (
                        <div className="text-[11px] text-slate-500">
                          {[row.area, row.city].filter(Boolean).join(', ')}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <span
                        className={`font-medium capitalize ${
                          row.status === 'active'
                            ? 'text-emerald-700'
                            : row.status === 'inactive'
                            ? 'text-amber-700'
                            : 'text-slate-500'
                        }`}
                      >
                        {row.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{row.orderCount}</td>
                    <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                      {formatPKR(row.netSalesPaisa)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-700">
                      {formatPKR(row.paymentsReceivedPaisa)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-800">
                      {formatPKR(row.estimatedGrossProfitPaisa)}
                      {row.grossMarginPercent !== null ? (
                        <span className="text-[11px] text-slate-400"> ({row.grossMarginPercent}%)</span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">
                      {formatPKR(row.operatingExpensesPaisa)}
                    </td>
                    <td
                      className={`px-4 py-3 text-right font-mono font-semibold tabular-nums ${
                        row.estimatedOperatingNetPaisa >= 0 ? 'text-blue-700' : 'text-rose-700'
                      }`}
                    >
                      {formatPKR(row.estimatedOperatingNetPaisa)}
                    </td>
                    <td className="px-5 py-3 text-right font-mono text-xs tabular-nums">
                      <span className={row.outOfStockCount > 0 ? 'text-rose-700 font-semibold' : 'text-slate-500'}>
                        {row.outOfStockCount} out
                      </span>
                      {' · '}
                      <span className={row.lowStockCount > 0 ? 'text-amber-700 font-semibold' : 'text-slate-500'}>
                        {row.lowStockCount} low
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {!isAllShopsMode && selectedShop && (
        <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-blue-950">
          <div className="flex items-center gap-2">
            <Store className="h-4 w-4 text-blue-700 shrink-0" />
            <span>
              Viewing branch analytics for{' '}
              <strong>
                {selectedShop.code} · {selectedShop.name}
              </strong>
              {selectedShop.city ? ` (${selectedShop.city})` : ''}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setSelectedShopId('all')}
            className="font-medium text-blue-700 hover:underline"
          >
            Switch to All Shops Combined
          </button>
        </div>
      )}

      {/* Shopkeeper Performance Comparison Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4 border-b border-slate-200">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Shopkeeper Performance Comparison
            </h2>
            <p className="text-xs text-slate-500">
              {sellerPerf?.attributionNote}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('/owner/analytics/sellers')}
            className="text-xs font-medium text-blue-700 hover:underline"
          >
            Deep Shopkeeper Analytics
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Staff Member</th>
                <th className="px-4 py-3 text-right">Orders</th>
                <th className="px-4 py-3 text-right">Units</th>
                <th className="px-4 py-3 text-right">Gross Sales</th>
                <th className="px-4 py-3 text-right">Orig. Shopkeeper Returns</th>
                <th className="px-4 py-3 text-right">Net Sales</th>
                <th className="px-4 py-3 text-right">AOV</th>
                <th className="px-4 py-3 text-right">Counter Processed</th>
                <th className="px-5 py-3 text-right">Collected</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(sellerPerf?.sellers || []).map((s) => (
                <tr
                  key={s.sellerId}
                  onClick={() => onNavigate(`/owner/analytics/sellers/${s.sellerId}`)}
                  className="hover:bg-slate-50/80 cursor-pointer"
                >
                  <td className="px-5 py-3">
                    <div className="font-medium text-blue-700">{s.fullName}</div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      @{s.username} · {s.role === 'owner' ? 'Owner' : 'Shopkeeper'}
                      {!s.isActive ? ' · Deactivated' : ''}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">{s.orderCount}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">{s.unitsSold}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">
                    {formatPKR(s.grossSalesPaisa)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-rose-700">
                    {formatPKR(s.attributedReturnsPaisa)} ({s.attributedReturnsCount})
                  </td>
                  <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                    {formatPKR(s.netSalesPaisa)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">
                    {formatPKR(s.averageOrderValuePaisa)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">
                    {s.returnsProcessedCount} ({formatPKR(s.returnsProcessedPaisa)})
                  </td>
                  <td className="px-5 py-3 text-right font-mono tabular-nums text-emerald-700">
                    {formatPKR(s.paymentsCollectedPaisa)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recent Shop Activity Feed */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900">Recent Shop Activity</h2>
            <p className="text-xs text-slate-500">Live sales, returns, refunds, purchases, and stock events</p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate('/owner/activity-logs')}
              className="text-xs font-medium text-slate-600 hover:text-slate-900"
            >
              Audit Logs
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/owner/orders')}
              className="text-xs font-medium text-blue-700 hover:underline"
            >
              All Orders
            </button>
          </div>
        </div>
        {(recentActivity?.events || []).length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No shop activity recorded yet. Create a sale or record stock to begin.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {recentActivity!.events.map((ev) => (
              <div
                key={ev.key}
                onClick={() => onNavigate(ev.linkPath)}
                className="px-5 py-3 flex items-center justify-between gap-4 hover:bg-slate-50 cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-semibold text-slate-900">{ev.label}</span>
                    <span className="font-mono text-blue-700">{ev.referenceNumber}</span>
                    <span className="text-slate-400">·</span>
                    <span className="text-slate-500 truncate">{ev.actorName}</span>
                  </div>
                  <div className="text-xs text-slate-500 truncate mt-0.5">{ev.detail}</div>
                </div>
                <div className="text-right shrink-0">
                  {ev.amountPaisa !== null ? (
                    <div
                      className={`font-mono text-xs font-semibold tabular-nums ${
                        ev.eventType === 'return' || ev.eventType === 'refund'
                          ? 'text-rose-700'
                          : 'text-slate-900'
                      }`}
                    >
                      {formatPKR(ev.amountPaisa)}
                    </div>
                  ) : ev.quantityChange !== null ? (
                    <div
                      className={`font-mono text-xs font-semibold tabular-nums ${
                        ev.quantityChange >= 0 ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {ev.quantityChange >= 0 ? `+${ev.quantityChange}` : ev.quantityChange} units
                    </div>
                  ) : null}
                  <div className="text-[11px] font-mono text-slate-400">
                    {formatDateTimeKarachi(ev.occurredAt)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
