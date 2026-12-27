import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Boxes,
  CreditCard,
  Download,
  Loader2,
  PackageSearch,
  PlusSquare,
  RotateCcw,
  Search,
  ShoppingBag,
  Store,
} from 'lucide-react';
import { apiFetch, apiPostDownload } from '../lib/api.ts';
import { formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { isPathPending, useNavigationStatus } from '../context/NavigationContext.tsx';
import {
  HorizontalMetricChart,
  OrderVolumeChart,
  PaymentMethodsChart,
  SalesTrendChart,
  type TrendBucketPoint,
} from '../components/Charts.tsx';
import { DatePresetSelector, type AnalyticsPreset } from '../components/AnalyticsControls.tsx';
import { DashboardSkeleton } from '../components/Loaders.tsx';

interface SellerSummaryResponse {
  range: {
    preset: string;
    label: string;
    startYmd: string;
    endYmd: string;
  };
  kpis: {
    mySalesTodayPaisa: number;
    myOrdersTodayCount: number;
    mySalesThisWeekPaisa: number;
    mySalesThisMonthPaisa: number;
    myPeriodGrossSalesPaisa: number;
    myPeriodReturnsProcessedPaisa: number;
    myPeriodNetSalesPaisa: number;
    myOrdersCount: number;
    myReturnsProcessedCount: number;
    myUnitsSold: number;
    myAverageOrderValuePaisa: number;
    myPaymentsCollectedPaisa: number;
  };
}

interface SellerTrendsResponse {
  series: TrendBucketPoint[];
  paymentBreakdown: Array<{
    method: string;
    collectedPaisa: number;
    transactionCount: number;
  }>;
}

interface SellerProductsResponse {
  products: Array<{
    productId: number;
    productName: string;
    sku: string;
    unit: string;
    unitsSold: number;
    returnedUnits: number;
    netUnitsSold: number;
    grossRevenuePaisa: number;
  }>;
}

interface SellerActivityResponse {
  recentOrders: Array<{
    id: number;
    orderNumber: string;
    invoiceNumber: string;
    customerName: string;
    grandTotalPaisa: number;
    paidAmountPaisa: number;
    returnedAmountPaisa: number;
    paymentStatus: string;
    returnStatus: string;
    createdAt: string;
  }>;
  recentReturns: Array<{
    id: number;
    returnNumber: string;
    invoiceNumber: string;
    reason: string;
    totalRefundPaisa: number;
    refundedAmountPaisa: number;
    refundStatus: string;
    refundMethod: string;
    createdAt: string;
  }>;
  recentInvoices: Array<{
    id: number;
    invoiceNumber: string;
    orderId: number;
    customerName: string;
    grandTotalPaisa: number;
    invoiceStatus: string;
    issuedAt: string;
  }>;
  recentPayments: Array<{
    id: number;
    paymentNumber: string;
    orderId: number | null;
    paymentMethod: string;
    transactionType: string;
    amountPaisa: number;
    receivedAt: string;
  }>;
}

interface CatalogProductItem {
  id: number;
  sku: string;
  barcode: string | null;
  name: string;
  sellingPricePaisa: number;
  currentQty: number;
  unit: string;
  status: string;
}

export const SellerDashboardPage: React.FC<{ onNavigate: (path: string) => void }> = ({
  onNavigate,
}) => {
  const { user, settings } = useAuth();
  const { isNavigating, pendingPath } = useNavigationStatus();
  const [preset, setPreset] = useState<AnalyticsPreset>('last30days');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [granularity, setGranularity] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [activityTab, setActivityTab] = useState<'orders' | 'returns' | 'invoices' | 'payments'>('orders');
  const [stockSearch, setStockSearch] = useState('');

  const [summary, setSummary] = useState<SellerSummaryResponse | null>(null);
  const [trends, setTrends] = useState<SellerTrendsResponse | null>(null);
  const [topProducts, setTopProducts] = useState<SellerProductsResponse | null>(null);
  const [activity, setActivity] = useState<SellerActivityResponse | null>(null);
  const [catalogProducts, setCatalogProducts] = useState<CatalogProductItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<'csv' | 'xlsx' | 'pdf' | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const queryString = useMemo(() => {
    const p = new URLSearchParams();
    p.set('preset', preset);
    if (preset === 'custom' && customStart && customEnd) {
      p.set('start', customStart);
      p.set('end', customEnd);
    }
    p.set('granularity', granularity);
    return p.toString();
  }, [preset, customStart, customEnd, granularity]);

  const loadData = useCallback(async () => {
    if (preset === 'custom' && (!customStart || !customEnd)) return;
    setLoading(true);
    setError(null);
    try {
      const [sumRes, trRes, prodRes, actRes, catRes] = await Promise.all([
        apiFetch<SellerSummaryResponse>(`/api/dashboard/seller/summary?${queryString}`),
        apiFetch<SellerTrendsResponse>(`/api/dashboard/seller/sales-trends?${queryString}`),
        apiFetch<SellerProductsResponse>(`/api/dashboard/seller/product-performance?${queryString}`),
        apiFetch<SellerActivityResponse>(`/api/dashboard/seller/recent-activity`),
        apiFetch<{ products: CatalogProductItem[] }>('/api/products?status=active&pageSize=200'),
      ]);
      setSummary(sumRes);
      setTrends(trRes);
      setTopProducts(prodRes);
      setActivity(actRes);
      setCatalogProducts(catRes.products || []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load branch workspace');
    } finally {
      setLoading(false);
    }
  }, [queryString, preset, customStart, customEnd]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handlePresetChange = (next: AnalyticsPreset) => {
    setPreset(next);
    if (next === 'custom' && !customStart && summary) {
      setCustomStart(summary.range.startYmd);
      setCustomEnd(summary.range.endYmd);
    }
  };

  const handleExportMySales = async (format: 'csv' | 'xlsx' | 'pdf') => {
    setExportingFormat(format);
    setExportError(null);
    try {
      await apiPostDownload(
        '/api/reports/export',
        {
          reportType: 'sales',
          format,
          filters: {
            preset,
            ...(preset === 'custom' && customStart && customEnd ? { start: customStart, end: customEnd } : {}),
          },
        },
        `velacore-my-sales.${format}`
      );
    } catch (err: unknown) {
      setExportError(err instanceof Error ? err.message : 'Failed to export sales report');
    } finally {
      setExportingFormat(null);
    }
  };

  if (loading && !summary) {
    return <DashboardSkeleton kpiCount={8} />;
  }

  if (error && !summary) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700 flex items-center justify-between">
        <span>{error}</span>
        <button
          type="button"
          onClick={() => void loadData()}
          className="rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-medium text-white"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!summary) return null;

  const k = summary.kpis;
  const totalPayCollected = (trends?.paymentBreakdown || []).reduce((s, p) => s + p.collectedPaisa, 0);
  const paymentChartItems = (trends?.paymentBreakdown || []).map((p) => ({
    method: p.method,
    netCollectedPaisa: p.collectedPaisa,
    transactionCount: p.transactionCount,
    sharePercent: totalPayCollected > 0 ? Math.round((p.collectedPaisa / totalPayCollected) * 1000) / 10 : 0,
  }));

  const filteredCatalog = catalogProducts
    .filter((p) => {
      if (!stockSearch.trim()) return true;
      const q = stockSearch.trim().toLowerCase();
      return `${p.name} ${p.sku} ${p.barcode || ''}`.toLowerCase().includes(q);
    })
    .slice(0, 8);

  return (
    <div className="space-y-6">
      {/* Assigned Branch Banner */}
      <div className="rounded-xl border border-slate-200 bg-white px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-50 text-blue-700 border border-blue-100 shrink-0">
            <Store className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="text-xs text-slate-500">Assigned Shop Branch</div>
            <div className="font-display text-sm font-semibold text-slate-900 truncate">
              {user?.assignedShopCode ? `${user.assignedShopCode} · ` : ''}
              {user?.assignedShopName || settings?.shopName || 'Branch Counter'}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate('/seller/inventory')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
          >
            {isPathPending('/seller/inventory', pendingPath, isNavigating) ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
            ) : (
              <Boxes className="h-3.5 w-3.5 text-slate-500" />
            )}
            {isPathPending('/seller/inventory', pendingPath, isNavigating) ? 'Opening...' : 'Branch Stock'}
          </button>
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate('/seller/purchases')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
          >
            {isPathPending('/seller/purchases', pendingPath, isNavigating) ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
            ) : (
              <ShoppingBag className="h-3.5 w-3.5 text-slate-500" />
            )}
            {isPathPending('/seller/purchases', pendingPath, isNavigating) ? 'Opening...' : 'Purchases'}
          </button>
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate('/seller/expenses')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
          >
            {isPathPending('/seller/expenses', pendingPath, isNavigating) ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
            ) : (
              <CreditCard className="h-3.5 w-3.5 text-slate-500" />
            )}
            {isPathPending('/seller/expenses', pendingPath, isNavigating) ? 'Opening...' : 'Expenses'}
          </button>
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate('/seller/reports')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
          >
            {isPathPending('/seller/reports', pendingPath, isNavigating) ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
            ) : (
              <BarChart3 className="h-3.5 w-3.5 text-slate-500" />
            )}
            {isPathPending('/seller/reports', pendingPath, isNavigating) ? 'Opening...' : 'Branch Reports'}
          </button>
        </div>
      </div>

      {/* Quick Counter Shortcuts */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <button
          type="button"
          disabled={isNavigating}
          onClick={() => onNavigate('/seller/pos')}
          className="flex items-center justify-between rounded-xl border border-blue-200 bg-blue-700 p-5 text-left text-white hover:bg-blue-800 transition-colors disabled:opacity-80"
        >
          <div>
            <div className="font-display text-base font-semibold">
              {isPathPending('/seller/pos', pendingPath, isNavigating) ? 'Opening POS...' : 'Start New Sale'}
            </div>
            <div className="text-xs text-blue-100 mt-0.5">
              Scan barcode, bill customer, and print invoice
            </div>
          </div>
          {isPathPending('/seller/pos', pendingPath, isNavigating) ? (
            <Loader2 className="h-6 w-6 animate-spin shrink-0" />
          ) : (
            <PlusSquare className="h-6 w-6 shrink-0" />
          )}
        </button>

        <button
          type="button"
          disabled={isNavigating}
          onClick={() => onNavigate('/seller/returns')}
          className="flex items-center justify-between rounded-xl border border-slate-200 bg-white p-5 text-left text-slate-900 hover:bg-slate-50 transition-colors disabled:opacity-70"
        >
          <div>
            <div className="font-display text-base font-semibold">
              {isPathPending('/seller/returns', pendingPath, isNavigating) ? 'Opening Returns...' : 'Process Customer Return'}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">
              Look up invoice, inspect items, and issue return receipt
            </div>
          </div>
          {isPathPending('/seller/returns', pendingPath, isNavigating) ? (
            <Loader2 className="h-6 w-6 animate-spin text-blue-700 shrink-0" />
          ) : (
            <RotateCcw className="h-6 w-6 text-blue-700 shrink-0" />
          )}
        </button>
      </div>

      {/* Date Range & Granularity Controls */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <DatePresetSelector
            preset={preset}
            start={customStart}
            end={customEnd}
            onPresetChange={handlePresetChange}
            onStartChange={setCustomStart}
            onEndChange={setCustomEnd}
            onRefresh={() => void loadData()}
            loading={loading}
          />
          <div className="text-[11px] text-slate-500 mt-1.5 font-mono">
            Shopkeeper Counter Workspace · {summary.range.label} ({summary.range.startYmd} to{' '}
            {summary.range.endYmd}, PKT)
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
            {(['daily', 'weekly', 'monthly'] as const).map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => setGranularity(g)}
                className={`rounded-md px-2.5 py-1 capitalize font-medium ${
                  granularity === g ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                {g}
              </button>
            ))}
          </div>
          <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs">
            <Download className="h-3.5 w-3.5 text-slate-500 mr-0.5" />
            <span className="text-slate-500 font-medium mr-1">My Sales:</span>
            {(['csv', 'xlsx', 'pdf'] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                disabled={exportingFormat !== null}
                onClick={() => void handleExportMySales(fmt)}
                className="rounded px-2 py-0.5 font-medium uppercase text-slate-700 hover:bg-white hover:shadow-xs disabled:opacity-50"
              >
                {exportingFormat === fmt ? '...' : fmt}
              </button>
            ))}
          </div>
        </div>
      </div>
      {exportError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700">
          {exportError}
        </div>
      )}

      {/* Seller KPI Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">My Sales Today</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-blue-700 tabular-nums">
            {formatPKR(k.mySalesTodayPaisa)}
          </div>
          <div className="text-[11px] text-slate-500 font-mono">{k.myOrdersTodayCount} order(s) today</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">My Sales This Week</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {formatPKR(k.mySalesThisWeekPaisa)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">My Sales This Month</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {formatPKR(k.mySalesThisMonthPaisa)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">My Payments Collected ({summary.range.label})</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-emerald-700 tabular-nums">
            {formatPKR(k.myPaymentsCollectedPaisa)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">My Orders ({summary.range.label})</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {k.myOrdersCount}
          </div>
          <div className="text-[11px] text-slate-500 font-mono">
            Gross {formatPKR(k.myPeriodGrossSalesPaisa)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">My Returns Processed</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-rose-700 tabular-nums">
            {formatPKR(k.myPeriodReturnsProcessedPaisa)}
          </div>
          <div className="text-[11px] text-slate-500 font-mono">{k.myReturnsProcessedCount} return(s)</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">My Units Sold</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {k.myUnitsSold.toLocaleString('en-PK')}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">My Average Order Value</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {formatPKR(k.myAverageOrderValuePaisa)}
          </div>
        </div>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="font-display text-sm font-semibold text-slate-900 mb-3">
            My Sales & Returns Trend ({summary.range.label})
          </h2>
          <SalesTrendChart series={trends?.series || []} granularity={granularity} />
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900 mb-3">
              My Payment Collections
            </h2>
            <PaymentMethodsChart methods={paymentChartItems} />
          </div>
          <div className="pt-4 border-t border-slate-100">
            <h3 className="font-display text-xs font-semibold text-slate-800 mb-2">
              My Order Volume
            </h3>
            <OrderVolumeChart series={trends?.series || []} granularity={granularity} />
          </div>
        </div>
      </div>

      {/* Top Selling Products + Product Stock/Price Lookup */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="font-display text-sm font-semibold text-slate-900 mb-3">
            My Top-Selling Products
          </h2>
          <HorizontalMetricChart
            items={(topProducts?.products || []).slice(0, 7).map((p) => ({
              label: p.productName,
              sublabel: `${p.netUnitsSold} net units`,
              value: p.grossRevenuePaisa,
            }))}
            emptyText="No products sold in this date range."
          />
        </div>

        <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-slate-200">
            <div className="flex items-center gap-2">
              <PackageSearch className="h-4 w-4 text-slate-500" />
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Product Stock & Selling Price Lookup
              </h2>
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2" />
              <input
                type="text"
                value={stockSearch}
                onChange={(e) => setStockSearch(e.target.value)}
                placeholder="Search name, SKU, barcode..."
                className="w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 py-1.5 text-xs focus:bg-white focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-5 py-2.5">Product</th>
                  <th className="px-4 py-2.5">SKU</th>
                  <th className="px-4 py-2.5 text-right">Available</th>
                  <th className="px-5 py-2.5 text-right">Selling Price</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredCatalog.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-5 py-6 text-center text-slate-500 text-xs">
                      No matching active products found.
                    </td>
                  </tr>
                ) : (
                  filteredCatalog.map((p) => (
                    <tr
                      key={p.id}
                      onClick={() => onNavigate(`/seller/products/${p.id}`)}
                      className="hover:bg-slate-50 cursor-pointer"
                    >
                      <td className="px-5 py-2.5 font-medium text-slate-900 text-xs">{p.name}</td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{p.sku}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">
                        {p.currentQty <= 0 ? (
                          <span className="text-rose-700 font-bold">SOLD OUT</span>
                        ) : (
                          <span>
                            {p.currentQty} {p.unit}
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-2.5 text-right font-mono text-xs font-medium tabular-nums">
                        {formatPKR(p.sellingPricePaisa)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Recent Personal Activity (Orders, Returns, Invoices, Payment Collections) */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-200">
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
            {(
              [
                { id: 'orders', label: 'My Orders' },
                { id: 'returns', label: 'My Returns' },
                { id: 'invoices', label: 'My Invoices' },
                { id: 'payments', label: 'My Collections' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setActivityTab(t.id)}
                className={`rounded-md px-3 py-1 font-medium ${
                  activityTab === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() =>
              onNavigate(
                activityTab === 'returns'
                  ? '/seller/returns'
                  : activityTab === 'invoices'
                  ? '/seller/invoices'
                  : activityTab === 'payments'
                  ? '/seller/payment-receipts'
                  : '/seller/orders'
              )
            }
            className="text-xs font-medium text-blue-700 hover:underline"
          >
            Open Full List
          </button>
        </div>

        {activityTab === 'orders' && (
          <div className="divide-y divide-slate-100">
            {(activity?.recentOrders || []).length === 0 ? (
              <div className="p-6 text-center text-sm text-slate-500">No sales recorded yet.</div>
            ) : (
              activity!.recentOrders.map((o) => (
                <div
                  key={o.id}
                  onClick={() => onNavigate(`/seller/orders/${o.id}`)}
                  className="px-5 py-3 flex items-center justify-between hover:bg-slate-50 cursor-pointer"
                >
                  <div>
                    <div className="font-mono text-xs font-semibold text-blue-700">{o.invoiceNumber}</div>
                    <div className="text-xs text-slate-500">
                      {o.customerName} · {formatDateTimeKarachi(o.createdAt)}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-mono text-sm font-semibold tabular-nums">
                      {formatPKR(o.grandTotalPaisa)}
                    </div>
                    <div className="text-[11px] text-slate-500 capitalize">
                      {o.paymentStatus}
                      {o.returnStatus !== 'none' ? ` · ${o.returnStatus} return` : ''}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {activityTab === 'returns' && (
          <div className="divide-y divide-slate-100">
            {(activity?.recentReturns || []).length === 0 ? (
              <div className="p-6 text-center text-sm text-slate-500">No returns processed yet.</div>
            ) : (
              activity!.recentReturns.map((r) => (
                <div
                  key={r.id}
                  onClick={() => onNavigate(`/seller/returns/${r.id}`)}
                  className="px-5 py-3 flex items-center justify-between hover:bg-slate-50 cursor-pointer"
                >
                  <div>
                    <div className="font-mono text-xs font-semibold text-rose-700">{r.returnNumber}</div>
                    <div className="text-xs text-slate-500">
                      Inv: {r.invoiceNumber} · {formatDateTimeKarachi(r.createdAt)}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-mono text-sm font-semibold tabular-nums text-rose-700">
                      {formatPKR(r.totalRefundPaisa)}
                    </div>
                    <div className="text-[11px] text-slate-500 capitalize">{r.refundStatus}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {activityTab === 'invoices' && (
          <div className="divide-y divide-slate-100">
            {(activity?.recentInvoices || []).length === 0 ? (
              <div className="p-6 text-center text-sm text-slate-500">No invoices issued yet.</div>
            ) : (
              activity!.recentInvoices.map((inv) => (
                <div
                  key={inv.id}
                  onClick={() => onNavigate(`/seller/invoices/${inv.id}`)}
                  className="px-5 py-3 flex items-center justify-between hover:bg-slate-50 cursor-pointer"
                >
                  <div>
                    <div className="font-mono text-xs font-semibold text-blue-700">{inv.invoiceNumber}</div>
                    <div className="text-xs text-slate-500">
                      {inv.customerName} · {formatDateTimeKarachi(inv.issuedAt)}
                    </div>
                  </div>
                  <div className="text-right font-mono text-sm font-semibold tabular-nums text-slate-900">
                    {formatPKR(inv.grandTotalPaisa)}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {activityTab === 'payments' && (
          <div className="divide-y divide-slate-100">
            {(activity?.recentPayments || []).length === 0 ? (
              <div className="p-6 text-center text-sm text-slate-500">No payment receipts recorded yet.</div>
            ) : (
              activity!.recentPayments.map((p) => (
                <div
                  key={p.id}
                  onClick={() => p.orderId && onNavigate(`/seller/orders/${p.orderId}`)}
                  className="px-5 py-3 flex items-center justify-between hover:bg-slate-50 cursor-pointer"
                >
                  <div>
                    <div className="font-mono text-xs font-semibold text-emerald-700">{p.paymentNumber}</div>
                    <div className="text-xs text-slate-500 capitalize">
                      {p.paymentMethod.replace('_', ' ')} · {p.transactionType.replace('_', ' ')} ·{' '}
                      {formatDateTimeKarachi(p.receivedAt)}
                    </div>
                  </div>
                  <div className="font-mono text-sm font-semibold tabular-nums text-slate-900">
                    {formatPKR(p.amountPaisa)}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};
