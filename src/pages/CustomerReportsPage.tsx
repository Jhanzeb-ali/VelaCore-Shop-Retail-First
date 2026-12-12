import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Download,
  RefreshCw,
  RotateCcw,
  Users,
} from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { formatDateKarachi, formatPKR } from '../lib/format.ts';
import {
  AnalyticsPreset,
  DatePresetSelector,
} from '../components/AnalyticsControls.tsx';
import {
  HorizontalMetricChart,
  SalesTrendChart,
  type TrendBucketPoint,
} from '../components/Charts.tsx';

interface CustomerReportRow {
  id: number;
  customerCode: string | null;
  name: string;
  phone: string | null;
  city: string | null;
  status: 'active' | 'inactive';
  isWalkIn: boolean;
  storeCreditPaisa: number;
  lifetimeOrderCount: number;
  lifetimeNetPurchasesPaisa: number;
  outstandingBalancePaisa: number;
  lastPurchaseDate: string | null;
  daysSinceLastPurchase: number | null;
  isDormant: boolean;
  periodOrderCount: number;
  periodGrossPurchasesPaisa: number;
  periodDiscountsPaisa: number;
  periodReturnsPaisa: number;
  periodNetPurchasesPaisa: number;
  periodReturnCount: number;
  periodRefundedCashPaisa: number;
  averageOrderValuePaisa: number;
}

interface CustomerReportsResponse {
  range: {
    preset: string;
    startYmd: string;
    endYmd: string;
    label: string;
  };
  inactiveDaysThreshold: number;
  inactiveRuleDescription: string;
  summary: {
    totalCustomers: number;
    activeCustomers: number;
    inactiveCustomers: number;
    dormantCustomersCount: number;
    customersWithBalanceCount: number;
    totalReceivablesPaisa: number;
    periodBuyingCustomers: number;
    repeatCustomersCount: number;
    periodOrdersCount: number;
    periodGrossSalesPaisa: number;
    periodReturnsPaisa: number;
    periodNetSalesPaisa: number;
  };
  mostFrequentCustomers: CustomerReportRow[];
  highestPurchasingCustomers: CustomerReportRow[];
  recentlyActiveCustomers: CustomerReportRow[];
  dormantCustomers: CustomerReportRow[];
  customersWithBalances: CustomerReportRow[];
  frequentReturnsCustomers: CustomerReportRow[];
  purchaseTrends: Array<{
    date: string;
    orderCount: number;
    uniqueCustomers: number;
    grossSalesPaisa: number;
    returnsPaisa: number;
    netSalesPaisa: number;
  }>;
  customers: CustomerReportRow[];
}

interface DirectoryCustomerOption {
  id: number;
  customerCode: string | null;
  name: string;
  city: string | null;
}

type InsightTab =
  | 'frequent'
  | 'highest'
  | 'balances'
  | 'dormant'
  | 'returns'
  | 'recent';

export const CustomerReportsPage: React.FC<{ onNavigate: (path: string) => void }> = ({
  onNavigate,
}) => {
  const [preset, setPreset] = useState<AnalyticsPreset>('this_month');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [cityFilter, setCityFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [balanceFilter, setBalanceFilter] = useState<'all' | 'has_balance' | 'clear'>('all');
  const [inactiveDays, setInactiveDays] = useState<number>(30);

  const [customerOptions, setCustomerOptions] = useState<DirectoryCustomerOption[]>([]);
  const [cities, setCities] = useState<string[]>([]);
  const [data, setData] = useState<CustomerReportsResponse | null>(null);
  const [activeTab, setActiveTab] = useState<InsightTab>('highest');

  const [loading, setLoading] = useState(true);
  const [exportingType, setExportingType] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ customers: DirectoryCustomerOption[]; cities: string[] }>(
      '/api/customers?pageSize=200'
    )
      .then((res) => {
        setCustomerOptions(res.customers || []);
        setCities(res.cities || []);
      })
      .catch(() => {
        // Non-critical filter dropdown hydration
      });
  }, []);

  const buildQueryParams = useCallback(() => {
    const qs = new URLSearchParams({
      preset,
      inactiveDaysThreshold: String(Math.max(7, Math.min(365, Number(inactiveDays) || 30))),
    });
    if (preset === 'custom') {
      if (start) qs.set('start', start);
      if (end) qs.set('end', end);
    }
    if (customerId) qs.set('customerId', customerId);
    if (cityFilter) qs.set('city', cityFilter);
    if (statusFilter !== 'all') qs.set('status', statusFilter);
    if (balanceFilter !== 'all') qs.set('balanceStatus', balanceFilter);
    return qs;
  }, [preset, start, end, customerId, cityFilter, statusFilter, balanceFilter, inactiveDays]);

  const loadReport = useCallback(async () => {
    if (preset === 'custom' && (!start || !end)) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const qs = buildQueryParams();
      const res = await apiFetch<CustomerReportsResponse>(
        `/api/customers/reports?${qs.toString()}`
      );
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load customer analytics');
    } finally {
      setLoading(false);
    }
  }, [preset, start, end, buildQueryParams]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const handleExportCsv = async (
    exportType: 'customers' | 'customer_balances' | 'customer_purchases' | 'customer_returns'
  ) => {
    setExportingType(exportType);
    setError(null);
    setToast(null);
    try {
      const qs = buildQueryParams();
      await apiDownload(
        `/api/exports/${exportType}?${qs.toString()}`,
        `velacore-${exportType}-${data?.range.startYmd || 'export'}.csv`
      );
      setToast(`Exported ${exportType.replace('_', ' ')} CSV using current filters.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to export CSV');
    } finally {
      setExportingType(null);
    }
  };

  const resetFilters = () => {
    setPreset('this_month');
    setStart('');
    setEnd('');
    setCustomerId('');
    setCityFilter('');
    setStatusFilter('all');
    setBalanceFilter('all');
    setInactiveDays(30);
  };

  const trendSeries: TrendBucketPoint[] = useMemo(() => {
    if (!data?.purchaseTrends) return [];
    return data.purchaseTrends.map((t) => ({
      bucket: t.date,
      grossSalesPaisa: t.grossSalesPaisa,
      returnsPaisa: t.returnsPaisa,
      netSalesPaisa: t.netSalesPaisa,
      orderCount: t.orderCount,
    }));
  }, [data]);

  const topChartItems = useMemo(() => {
    if (!data?.highestPurchasingCustomers) return [];
    return data.highestPurchasingCustomers.slice(0, 8).map((c) => ({
      label: c.name,
      sublabel: `${c.periodOrderCount} order(s)${c.city ? ` · ${c.city}` : ''}`,
      value: c.periodNetPurchasesPaisa,
    }));
  }, [data]);

  const currentTabRows: CustomerReportRow[] = useMemo(() => {
    if (!data) return [];
    switch (activeTab) {
      case 'frequent':
        return data.mostFrequentCustomers;
      case 'highest':
        return data.highestPurchasingCustomers;
      case 'balances':
        return data.customersWithBalances;
      case 'dormant':
        return data.dormantCustomers;
      case 'returns':
        return data.frequentReturnsCustomers;
      case 'recent':
        return data.recentlyActiveCustomers;
    }
  }, [data, activeTab]);

  return (
    <div className="space-y-5">
      {/* Header & Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate('/owner/customers')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Customer Directory
          </button>
          <div>
            <h1 className="font-display text-lg font-bold text-slate-900">
              Customer CRM Insights &amp; Reports
            </h1>
            <p className="text-xs text-slate-500">
              Purchase behavior, repeat buyers, dormant retention tracking, returns &amp; receivables
              {data?.range ? ` · ${data.range.label}` : ''}
            </p>
          </div>
        </div>

        <DatePresetSelector
          preset={preset}
          start={start}
          end={end}
          onPresetChange={setPreset}
          onStartChange={setStart}
          onEndChange={setEnd}
          onRefresh={loadReport}
          loading={loading}
        />
      </div>

      {/* Filters & Exports Bar */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
          <select
            aria-label="Filter by customer"
            value={customerId}
            onChange={(e) => setCustomerId(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 focus:border-blue-600 focus:outline-none"
          >
            <option value="">All Customers</option>
            {customerOptions.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.customerCode ? `${c.customerCode} · ` : ''}
                {c.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by city"
            value={cityFilter}
            onChange={(e) => setCityFilter(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 focus:border-blue-600 focus:outline-none"
          >
            <option value="">All Cities</option>
            {cities.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 focus:border-blue-600 focus:outline-none"
          >
            <option value="all">All Statuses</option>
            <option value="active">Active Only</option>
            <option value="inactive">Inactive / Merged</option>
          </select>

          <select
            aria-label="Filter by balance status"
            value={balanceFilter}
            onChange={(e) =>
              setBalanceFilter(e.target.value as 'all' | 'has_balance' | 'clear')
            }
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 focus:border-blue-600 focus:outline-none"
          >
            <option value="all">All Balances</option>
            <option value="has_balance">With Receivable Due</option>
            <option value="clear">Balance Clear</option>
          </select>

          <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5">
            <label
              htmlFor="dormant-days-input"
              className="text-[11px] font-medium text-slate-600 whitespace-nowrap"
            >
              Dormant ≥
            </label>
            <input
              id="dormant-days-input"
              type="number"
              min={7}
              max={365}
              value={inactiveDays}
              onChange={(e) => setInactiveDays(Number(e.target.value) || 30)}
              className="w-16 rounded border border-slate-200 bg-white px-2 py-0.5 text-xs font-mono tabular-nums text-slate-900"
            />
            <span className="text-[11px] text-slate-500">days</span>
          </div>

          <button
            type="button"
            onClick={resetFilters}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset Filters
          </button>
        </div>

        {/* Filtered CSV Export Strip */}
        <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-slate-500">
            CSV exports apply your active date range, city, status, balance, and customer filters.
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'customers', label: 'Customer Directory' },
                { id: 'customer_balances', label: 'Receivable Balances' },
                { id: 'customer_purchases', label: 'Purchase History' },
                { id: 'customer_returns', label: 'Customer Returns' },
              ] as const
            ).map((btn) => (
              <button
                key={btn.id}
                type="button"
                disabled={exportingType !== null}
                onClick={() => handleExportCsv(btn.id)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                {exportingType === btn.id ? 'Exporting...' : btn.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}
      {toast && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {toast}
        </div>
      )}

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Matching Customers</div>
          <div className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {data ? data.summary.totalCustomers : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            {data
              ? `${data.summary.activeCustomers} active · ${data.summary.inactiveCustomers} inactive`
              : ''}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Period Buyers</div>
          <div className="mt-1 font-mono text-xl font-bold text-blue-700 tabular-nums">
            {data ? data.summary.periodBuyingCustomers : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            {data ? `${data.summary.periodOrdersCount} order(s) in range` : ''}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Repeat Buyers</div>
          <div className="mt-1 font-mono text-xl font-bold text-emerald-700 tabular-nums">
            {data ? data.summary.repeatCustomersCount : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">Lifetime 2+ orders</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Period Net Sales</div>
          <div className="mt-1 font-mono text-lg font-bold text-slate-900 tabular-nums">
            {data ? formatPKR(data.summary.periodNetSalesPaisa) : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400 font-mono tabular-nums">
            {data ? `Returns: ${formatPKR(data.summary.periodReturnsPaisa)}` : ''}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Receivables Due</div>
          <div className="mt-1 font-mono text-lg font-bold text-amber-700 tabular-nums">
            {data ? formatPKR(data.summary.totalReceivablesPaisa) : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            {data ? `${data.summary.customersWithBalanceCount} customer(s)` : ''}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Dormant Customers</div>
          <div className="mt-1 font-mono text-xl font-bold text-rose-700 tabular-nums">
            {data ? data.summary.dormantCustomersCount : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            No buy ≥ {data?.inactiveDaysThreshold ?? inactiveDays} days
          </div>
        </div>
      </div>

      {/* Dormant Customer Rule Callout */}
      {data?.inactiveRuleDescription && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 flex items-start gap-2.5 text-xs text-slate-600">
          <AlertCircle className="h-4 w-4 text-slate-500 shrink-0 mt-0.5" />
          <div>
            <span className="font-semibold text-slate-800">Dormancy Rule: </span>
            {data.inactiveRuleDescription}
          </div>
        </div>
      )}

      {/* Visual Trend & Top Spend */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Customer Purchase &amp; Return Trend
            </h2>
            {loading && <RefreshCw className="h-3.5 w-3.5 text-slate-400 animate-spin" />}
          </div>
          <SalesTrendChart
            series={trendSeries}
            granularity="daily"
            emptyText="No customer sales recorded for the selected filters."
          />
        </div>

        <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Top Customers by Net Spend
            </h2>
            <span className="text-xs text-slate-400">Period ranking</span>
          </div>
          <HorizontalMetricChart
            items={topChartItems}
            barColorClass="bg-blue-700"
            emptyText="No customer purchases in this period."
          />
        </div>
      </div>

      {/* Tabbed Customer Lists */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50/70 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                {
                  id: 'highest',
                  label: `Highest Spend (${data?.highestPurchasingCustomers.length || 0})`,
                },
                {
                  id: 'frequent',
                  label: `Most Frequent (${data?.mostFrequentCustomers.length || 0})`,
                },
                {
                  id: 'balances',
                  label: `Outstanding Balances (${data?.customersWithBalances.length || 0})`,
                },
                {
                  id: 'dormant',
                  label: `Dormant (${data?.dormantCustomers.length || 0})`,
                },
                {
                  id: 'returns',
                  label: `Frequent Returns (${data?.frequentReturnsCustomers.length || 0})`,
                },
                {
                  id: 'recent',
                  label: `Recently Active (${data?.recentlyActiveCustomers.length || 0})`,
                },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === t.id
                    ? 'bg-white text-slate-900 shadow-xs border border-slate-200'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {activeTab === 'balances' && (
            <button
              type="button"
              onClick={() => onNavigate('/owner/accounting/receivables')}
              className="text-xs font-medium text-blue-700 hover:underline"
            >
              Open Receivables Ledger →
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Customer</th>
                <th className="px-4 py-3">City / Phone</th>
                <th className="px-4 py-3 text-right">Period Orders</th>
                <th className="px-4 py-3 text-right">Period Net Spend</th>
                <th className="px-4 py-3 text-right">Period Returns</th>
                <th className="px-4 py-3 text-right">Avg Order</th>
                <th className="px-4 py-3 text-right">Lifetime Balance Due</th>
                <th className="px-4 py-3">Last Purchase</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && !data ? (
                <tr>
                  <td colSpan={8} className="px-5 py-8 text-center text-slate-400">
                    Loading customer insights...
                  </td>
                </tr>
              ) : currentTabRows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-5 py-8 text-center text-slate-500">
                    <Users className="h-5 w-5 mx-auto mb-1.5 text-slate-300" />
                    No customers match this category for the current filters.
                  </td>
                </tr>
              ) : (
                currentTabRows.map((c) => (
                  <tr
                    key={c.id}
                    onClick={() => onNavigate(`/owner/customers/${c.id}`)}
                    className="hover:bg-slate-50 cursor-pointer"
                  >
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] text-slate-500">
                          {c.customerCode || `#${c.id}`}
                        </span>
                        <span className="font-medium text-slate-900">{c.name}</span>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Lifetime: {c.lifetimeOrderCount} order(s) ·{' '}
                        {formatPKR(c.lifetimeNetPurchasesPaisa)}
                        {c.isDormant && (
                          <span className="text-rose-700 font-medium">
                            {' '}
                            · Dormant ({c.daysSinceLastPurchase ?? '—'}d)
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      <div className="font-mono">{c.phone || '—'}</div>
                      {c.city && <div className="text-slate-400">{c.city}</div>}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      {c.periodOrderCount}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900 tabular-nums">
                      {formatPKR(c.periodNetPurchasesPaisa)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      <span
                        className={
                          c.periodReturnsPaisa > 0 ? 'text-rose-700 font-medium' : 'text-slate-400'
                        }
                      >
                        {c.periodReturnCount > 0
                          ? `${formatPKR(c.periodReturnsPaisa)} (${c.periodReturnCount})`
                          : formatPKR(0)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-slate-600 tabular-nums">
                      {formatPKR(c.averageOrderValuePaisa)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      <span
                        className={
                          c.outstandingBalancePaisa > 0
                            ? 'text-amber-700 font-semibold'
                            : 'text-slate-600'
                        }
                      >
                        {formatPKR(c.outstandingBalancePaisa)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">
                      {formatDateKarachi(c.lastPurchaseDate)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
