import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowUpRight, UserCheck } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import {
  HorizontalMetricChart,
  SalesTrendChart,
  type TrendBucketPoint,
} from '../components/Charts.tsx';
import { DatePresetSelector, type AnalyticsPreset } from '../components/AnalyticsControls.tsx';
import { TableSectionSkeleton } from '../components/Loaders.tsx';

interface SellerMetricRow {
  sellerId: number;
  fullName: string;
  username: string;
  role: string;
  isActive: boolean;
  orderCount: number;
  unitsSold: number;
  grossSalesPaisa: number;
  discountsGivenPaisa: number;
  attributedReturnsCount: number;
  attributedReturnsPaisa: number;
  netSalesPaisa: number;
  averageOrderValuePaisa: number;
  returnRatePercent: number | null;
  returnsProcessedCount: number;
  returnsProcessedPaisa: number;
  flaggedReturnsCount: number;
  paymentsCollectedPaisa: number;
}

interface SellerPerformanceListResponse {
  range: { label: string; viewMode: string };
  attributionNote: string;
  sellers: SellerMetricRow[];
}

interface SellerDetailResponse {
  seller: {
    id: number;
    fullName: string;
    username: string;
    role: string;
    isActive: boolean;
    lastLoginAt: string | null;
    createdAt: string;
  };
  metrics: SellerMetricRow | null;
  range: { label: string; viewMode: string };
  trendSeries: TrendBucketPoint[];
  topProducts: Array<{
    productId: number;
    productName: string;
    sku: string;
    unitsSold: number;
    revenuePaisa: number;
  }>;
  recentOrders: Array<{
    id: number;
    orderNumber: string;
    invoiceNumber: string;
    customerName: string;
    grandTotalPaisa: number;
    returnedAmountPaisa: number;
    paidAmountPaisa: number;
    paymentStatus: string;
    returnStatus: string;
    soldAt: string;
  }>;
  processedReturns: Array<{
    id: number;
    returnNumber: string;
    invoiceNumber: string;
    orderId: number;
    originalSellerId: number;
    originalSellerName: string;
    reason: string;
    refundStatus: string;
    totalRefundPaisa: number;
    refundedAmountPaisa: number;
    createdAt: string;
  }>;
}

export const SellerAnalyticsPage: React.FC<{
  sellerId?: number;
  onNavigate: (path: string) => void;
}> = ({ sellerId, onNavigate }) => {
  const [preset, setPreset] = useState<AnalyticsPreset>('last30days');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [viewMode, setViewMode] = useState<'transaction_date' | 'original_order'>('transaction_date');
  const [granularity, setGranularity] = useState<'daily' | 'weekly' | 'monthly'>('daily');

  const [listData, setListData] = useState<SellerPerformanceListResponse | null>(null);
  const [detailData, setDetailData] = useState<SellerDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const query = useMemo(() => {
    const p = new URLSearchParams();
    p.set('preset', preset);
    if (preset === 'custom' && customStart && customEnd) {
      p.set('start', customStart);
      p.set('end', customEnd);
    }
    p.set('viewMode', viewMode);
    p.set('granularity', granularity);
    return p.toString();
  }, [preset, customStart, customEnd, viewMode, granularity]);

  const loadData = useCallback(async () => {
    if (preset === 'custom' && (!customStart || !customEnd)) return;
    setLoading(true);
    setError(null);
    try {
      if (sellerId) {
        const res = await apiFetch<SellerDetailResponse>(
          `/api/dashboard/owner/seller-performance/${sellerId}?${query}`
        );
        setDetailData(res);
        setListData(null);
      } else {
        const res = await apiFetch<SellerPerformanceListResponse>(
          `/api/dashboard/owner/seller-performance?${query}`
        );
        setListData(res);
        setDetailData(null);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load shopkeeper analytics');
    } finally {
      setLoading(false);
    }
  }, [sellerId, query, preset, customStart, customEnd]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const Controls = (
    <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
      <DatePresetSelector
        preset={preset}
        start={customStart}
        end={customEnd}
        onPresetChange={setPreset}
        onStartChange={setCustomStart}
        onEndChange={setCustomEnd}
        onRefresh={() => void loadData()}
        loading={loading}
      />
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setViewMode('transaction_date')}
            className={`rounded-md px-2.5 py-1 font-medium ${
              viewMode === 'transaction_date' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Transaction Date
          </button>
          <button
            type="button"
            onClick={() => setViewMode('original_order')}
            className={`rounded-md px-2.5 py-1 font-medium ${
              viewMode === 'original_order' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Original Sale Cohort
          </button>
        </div>
        {sellerId && (
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
            {(['daily', 'weekly', 'monthly'] as const).map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => setGranularity(g)}
                className={`rounded-md px-2 py-1 capitalize font-medium ${
                  granularity === g ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                {g}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  if (loading && !listData && !detailData) {
    return (
      <div className="space-y-4">
        {Controls}
        <TableSectionSkeleton rows={5} columns={6} showKpis />
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-4">
        {Controls}
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700">{error}</div>
      </div>
    );
  }

  if (sellerId && detailData) {
    const m = detailData.metrics;
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate('/owner/analytics/sellers')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              All Shopkeepers
            </button>
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                {detailData.seller.fullName}
              </h2>
              <div className="text-xs text-slate-500 font-mono">
                @{detailData.seller.username} ·{' '}
                <span>{detailData.seller.role === 'owner' ? 'Owner' : 'Shopkeeper'}</span> ·{' '}
                {detailData.seller.isActive ? 'Active Account' : 'Deactivated'}
              </div>
            </div>
          </div>
          <div className="text-xs text-slate-500">Range: {detailData.range.label}</div>
        </div>

        {Controls}

        {m && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Gross Sales (Original Shopkeeper)</div>
              <div className="mt-1.5 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                {formatPKR(m.grossSalesPaisa)}
              </div>
              <div className="text-[11px] text-slate-500 font-mono">
                {m.orderCount} orders · {m.unitsSold} units
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Attributed Returns</div>
              <div className="mt-1.5 font-mono text-lg font-semibold text-rose-700 tabular-nums">
                {formatPKR(m.attributedReturnsPaisa)}
              </div>
              <div className="text-[11px] text-slate-500 font-mono">
                {m.attributedReturnsCount} return(s) ·{' '}
                {m.returnRatePercent !== null ? `${m.returnRatePercent}% rate` : 'N/A'}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Net Sales Contribution</div>
              <div className="mt-1.5 font-mono text-lg font-semibold text-blue-700 tabular-nums">
                {formatPKR(m.netSalesPaisa)}
              </div>
              <div className="text-[11px] text-slate-500 font-mono">
                AOV: {formatPKR(m.averageOrderValuePaisa)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Counter Returns Processed & Collections</div>
              <div className="mt-1.5 font-mono text-lg font-semibold text-emerald-700 tabular-nums">
                {formatPKR(m.paymentsCollectedPaisa)}
              </div>
              <div className="text-[11px] text-slate-500 font-mono">
                Processed {m.returnsProcessedCount} return(s) ({formatPKR(m.returnsProcessedPaisa)})
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="font-display text-sm font-semibold text-slate-900 mb-3">
              Personal Sales vs Attributed Returns Trend
            </h3>
            <SalesTrendChart series={detailData.trendSeries} granularity={granularity} />
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="font-display text-sm font-semibold text-slate-900 mb-3">
              Top Products Sold
            </h3>
            <HorizontalMetricChart
              items={detailData.topProducts.map((p) => ({
                label: p.productName,
                sublabel: `${p.unitsSold} units`,
                value: p.revenuePaisa,
              }))}
              emptyText="No products sold in this range."
            />
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 font-display text-sm font-semibold text-slate-900">
              Recent Sales Originated ({detailData.recentOrders.length})
            </div>
            {detailData.recentOrders.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">No sales in selected date range.</div>
            ) : (
              <div className="divide-y divide-slate-100">
                {detailData.recentOrders.map((o) => (
                  <div
                    key={o.id}
                    onClick={() => onNavigate(`/owner/orders/${o.id}`)}
                    className="px-5 py-3 flex items-center justify-between hover:bg-slate-50 cursor-pointer"
                  >
                    <div>
                      <div className="font-mono text-xs font-semibold text-blue-700">{o.invoiceNumber}</div>
                      <div className="text-xs text-slate-500">
                        {o.customerName} · {formatDateTimeKarachi(o.soldAt)}
                      </div>
                    </div>
                    <div className="text-right font-mono">
                      <div className="text-xs font-semibold text-slate-900">{formatPKR(o.grandTotalPaisa)}</div>
                      {o.returnedAmountPaisa > 0 && (
                        <div className="text-[11px] text-rose-600">Ret -{formatPKR(o.returnedAmountPaisa)}</div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 font-display text-sm font-semibold text-slate-900">
              Returns Processed at Counter ({detailData.processedReturns.length})
            </div>
            {detailData.processedReturns.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No returns processed by this staff member in selected range.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {detailData.processedReturns.map((r) => (
                  <div
                    key={r.id}
                    onClick={() => onNavigate(`/owner/returns/${r.id}`)}
                    className="px-5 py-3 flex items-center justify-between hover:bg-slate-50 cursor-pointer"
                  >
                    <div>
                      <div className="font-mono text-xs font-semibold text-rose-700">{r.returnNumber}</div>
                      <div className="text-xs text-slate-500">
                        Inv: {r.invoiceNumber} · Orig Shopkeeper: {r.originalSellerName}
                      </div>
                      <div className="text-[11px] text-slate-400 font-mono">
                        {formatDateTimeKarachi(r.createdAt)}
                      </div>
                    </div>
                    <div className="text-right font-mono">
                      <div className="text-xs font-semibold text-rose-700">
                        {formatPKR(r.totalRefundPaisa)}
                      </div>
                      <div className="text-[11px] text-slate-500 capitalize">{r.refundStatus}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Overview Table + Comparison Chart
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm text-slate-600">
            Staff &amp; Shopkeeper Performance · Range: <strong className="text-slate-900">{listData?.range.label}</strong>
          </div>
          <div className="text-xs text-slate-500 mt-0.5">{listData?.attributionNote}</div>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('/owner/sellers')}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <UserCheck className="h-3.5 w-3.5" />
          Manage Accounts
        </button>
      </div>

      {Controls}

      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <h2 className="font-display text-sm font-semibold text-slate-900 mb-3">
          Net Sales Comparison by Staff Member
        </h2>
        <HorizontalMetricChart
          items={(listData?.sellers || []).map((s) => ({
            label: s.fullName,
            sublabel: `${s.orderCount} orders · ${s.unitsSold} units`,
            value: Math.max(0, s.netSalesPaisa),
          }))}
          emptyText="No sales recorded by staff in this period."
        />
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h2 className="font-display text-sm font-semibold text-slate-900">
            Detailed Staff Performance Matrix
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Staff Member</th>
                <th className="px-3 py-3 text-right">Orders</th>
                <th className="px-3 py-3 text-right">Units</th>
                <th className="px-3 py-3 text-right">Gross Sales</th>
                <th className="px-3 py-3 text-right">Discounts</th>
                <th className="px-3 py-3 text-right">Orig. Shopkeeper Returns</th>
                <th className="px-3 py-3 text-right">Net Sales</th>
                <th className="px-3 py-3 text-right">AOV</th>
                <th className="px-3 py-3 text-right">Counter Processed</th>
                <th className="px-5 py-3 text-right">Collected</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(listData?.sellers || []).map((s) => (
                <tr
                  key={s.sellerId}
                  onClick={() => onNavigate(`/owner/analytics/sellers/${s.sellerId}`)}
                  className="hover:bg-slate-50 cursor-pointer"
                >
                  <td className="px-5 py-3">
                    <div className="inline-flex items-center gap-1 font-medium text-blue-700">
                      {s.fullName}
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </div>
                    <div className="text-[11px] font-mono text-slate-500">
                      @{s.username} · {s.role === 'owner' ? 'Owner' : 'Shopkeeper'} {!s.isActive ? '· Deactivated' : ''}
                    </div>
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums">{s.orderCount}</td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums">{s.unitsSold}</td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums">{formatPKR(s.grossSalesPaisa)}</td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-600">
                    {formatPKR(s.discountsGivenPaisa)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums text-rose-700">
                    {formatPKR(s.attributedReturnsPaisa)} ({s.attributedReturnsCount})
                  </td>
                  <td className="px-3 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                    {formatPKR(s.netSalesPaisa)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-600">
                    {formatPKR(s.averageOrderValuePaisa)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-600">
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
    </div>
  );
};
