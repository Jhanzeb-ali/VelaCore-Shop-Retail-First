import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatPKR } from '../lib/format.ts';
import { HorizontalMetricChart } from '../components/Charts.tsx';
import { DatePresetSelector, type AnalyticsPreset } from '../components/AnalyticsControls.tsx';
import { DashboardSkeleton } from '../components/Loaders.tsx';

interface ProductPerfRow {
  productId: number;
  productName: string;
  sku: string;
  unit: string;
  brand: string | null;
  categoryId: number | null;
  categoryName: string;
  productStatus: string;
  currentQty: number;
  minStockLevel: number;
  stockStatus: 'in' | 'low' | 'out';
  unitsSold: number;
  returnQty: number;
  netUnitsSold: number;
  grossSalesPaisa: number;
  returnValuePaisa: number;
  netSalesPaisa: number;
}

interface ProductAnalyticsResponse {
  range: { label: string; viewMode: string };
  topChart: ProductPerfRow[];
  mostReturned: ProductPerfRow[];
  lowestSelling: ProductPerfRow[];
  brands: string[];
  items: ProductPerfRow[];
  pagination: {
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  };
}

interface CategoryOpt {
  id: number;
  name: string;
}

export const ProductAnalyticsPage: React.FC<{ onNavigate: (path: string) => void }> = ({
  onNavigate,
}) => {
  const [preset, setPreset] = useState<AnalyticsPreset>('last30days');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [viewMode, setViewMode] = useState<'transaction_date' | 'original_order'>('transaction_date');
  const [metric, setMetric] = useState<'revenue' | 'units' | 'returns'>('revenue');
  const [categoryId, setCategoryId] = useState('');
  const [brand, setBrand] = useState('all');
  const [productStatus, setProductStatus] = useState<'all' | 'active' | 'archived'>('all');
  const [sortBy, setSortBy] = useState<'best_selling' | 'lowest_selling' | 'most_returned' | 'net_units'>('best_selling');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const [categories, setCategories] = useState<CategoryOpt[]>([]);
  const [data, setData] = useState<ProductAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ categories: CategoryOpt[] }>('/api/categories')
      .then((res) => setCategories(res.categories || []))
      .catch(() => {});
  }, []);

  const query = useMemo(() => {
    const p = new URLSearchParams();
    p.set('preset', preset);
    if (preset === 'custom' && customStart && customEnd) {
      p.set('start', customStart);
      p.set('end', customEnd);
    }
    p.set('viewMode', viewMode);
    p.set('metric', metric);
    p.set('productStatus', productStatus);
    p.set('sortBy', sortBy);
    p.set('page', String(page));
    p.set('pageSize', '20');
    if (categoryId) p.set('categoryId', categoryId);
    if (brand && brand !== 'all') p.set('brand', brand);
    if (search.trim()) p.set('q', search.trim());
    return p.toString();
  }, [preset, customStart, customEnd, viewMode, metric, categoryId, brand, productStatus, sortBy, search, page]);

  const loadData = useCallback(async () => {
    if (preset === 'custom' && (!customStart || !customEnd)) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<ProductAnalyticsResponse>(
        `/api/dashboard/owner/product-performance?${query}`
      );
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load product analytics');
    } finally {
      setLoading(false);
    }
  }, [query, preset, customStart, customEnd]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm text-slate-600">
            Product & Brand Performance · <strong className="text-slate-900">{data?.range.label || 'Loading'}</strong>
          </div>
          <div className="text-xs text-slate-500 mt-0.5">
            Preserves historical sale/return names and category snapshots including archived products.
          </div>
        </div>
      </div>

      {/* Filters Bar */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <DatePresetSelector
            preset={preset}
            start={customStart}
            end={customEnd}
            onPresetChange={(p) => {
              setPreset(p);
              setPage(1);
            }}
            onStartChange={setCustomStart}
            onEndChange={setCustomEnd}
            onRefresh={() => void loadData()}
            loading={loading}
          />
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
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 pt-2 border-t border-slate-100">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search name, SKU, brand..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-2.5 py-1.5 text-xs focus:bg-white focus:border-blue-600 focus:outline-none"
            />
          </div>

          <select
            aria-label="Filter by Category"
            value={categoryId}
            onChange={(e) => {
              setCategoryId(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
          >
            <option value="">All Categories</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by Brand"
            value={brand}
            onChange={(e) => {
              setBrand(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
          >
            <option value="all">All Brands</option>
            {(data?.brands || []).map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by Product Status"
            value={productStatus}
            onChange={(e) => {
              setProductStatus(e.target.value as 'all' | 'active' | 'archived');
              setPage(1);
            }}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
          >
            <option value="all">All Statuses (incl. Archived)</option>
            <option value="active">Active Only</option>
            <option value="archived">Archived Only</option>
          </select>

          <select
            aria-label="Sort Products"
            value={sortBy}
            onChange={(e) => {
              setSortBy(e.target.value as typeof sortBy);
              setPage(1);
            }}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
          >
            <option value="best_selling">Sort: Best-Selling (Revenue)</option>
            <option value="net_units">Sort: Highest Net Units</option>
            <option value="lowest_selling">Sort: Lowest-Selling</option>
            <option value="most_returned">Sort: Most Returned</option>
          </select>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">{error}</div>
      )}

      {loading && !data && <DashboardSkeleton />}

      {/* Top Chart + Highlights */}
      {data && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Top Product Performance Chart
              </h2>
              <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
                {(['revenue', 'units', 'returns'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMetric(m)}
                    className={`rounded px-2.5 py-1 capitalize font-medium ${
                      metric === m ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
            <HorizontalMetricChart
              items={data.topChart.map((p) => ({
                label: p.productName,
                sublabel:
                  metric === 'returns'
                    ? `${p.returnQty} returned`
                    : `${p.netUnitsSold} net units (${p.sku})`,
                value:
                  metric === 'units'
                    ? p.netUnitsSold
                    : metric === 'returns'
                    ? p.returnValuePaisa
                    : Math.max(0, p.netSalesPaisa),
              }))}
              valueFormat={metric === 'units' ? 'units' : 'currency'}
              barColorClass={metric === 'returns' ? 'bg-rose-500' : 'bg-blue-600'}
              emptyText="No product activity recorded in this period."
            />
          </div>

          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h3 className="font-display text-xs font-semibold text-slate-900 mb-2.5">
                Most Returned Products
              </h3>
              {data.mostReturned.length === 0 ? (
                <div className="text-xs text-slate-500">No returns recorded for matching products.</div>
              ) : (
                <div className="space-y-2">
                  {data.mostReturned.slice(0, 5).map((p) => (
                    <div key={p.productId} className="flex items-center justify-between text-xs gap-2">
                      <span className="text-slate-800 truncate">{p.productName}</span>
                      <span className="font-mono text-rose-700 shrink-0">
                        {p.returnQty} ({formatPKR(p.returnValuePaisa)})
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h3 className="font-display text-xs font-semibold text-slate-900 mb-2.5">
                Lowest-Selling Active Products
              </h3>
              {data.lowestSelling.length === 0 ? (
                <div className="text-xs text-slate-500">No active products match filters.</div>
              ) : (
                <div className="space-y-2">
                  {data.lowestSelling.slice(0, 5).map((p) => (
                    <div key={p.productId} className="flex items-center justify-between text-xs gap-2">
                      <span className="text-slate-800 truncate">{p.productName}</span>
                      <span className="font-mono text-slate-600 shrink-0">
                        {p.netUnitsSold} units ({p.currentQty} in stock)
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Full Paginated Product Analytics Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold text-slate-900">
            Product Analytics Table ({data?.pagination.total || 0})
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Product / SKU</th>
                <th className="px-3 py-3">Category</th>
                <th className="px-3 py-3">Status</th>
                <th className="px-3 py-3 text-right">Stock</th>
                <th className="px-3 py-3 text-right">Sold</th>
                <th className="px-3 py-3 text-right">Returned</th>
                <th className="px-3 py-3 text-right">Net Units</th>
                <th className="px-3 py-3 text-right">Gross Sales</th>
                <th className="px-5 py-3 text-right">Net Revenue</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(data?.items || []).length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-5 py-8 text-center text-sm text-slate-500">
                    No matching products found.
                  </td>
                </tr>
              ) : (
                data!.items.map((row) => (
                  <tr
                    key={row.productId}
                    onClick={() => onNavigate(`/owner/products/${row.productId}`)}
                    className="hover:bg-slate-50 cursor-pointer"
                  >
                    <td className="px-5 py-3">
                      <div className="font-medium text-blue-700">{row.productName}</div>
                      <div className="text-[11px] font-mono text-slate-500">
                        {row.sku}
                        {row.brand ? ` · ${row.brand}` : ''}
                      </div>
                    </td>
                    <td className="px-3 py-3 text-xs text-slate-600">{row.categoryName}</td>
                    <td className="px-3 py-3 text-xs">
                      <span
                        className={
                          row.productStatus === 'active' ? 'text-emerald-700 font-medium' : 'text-slate-400'
                        }
                      >
                        {row.productStatus === 'active' ? 'Active' : 'Archived'}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums text-xs">
                      <span
                        className={
                          row.stockStatus === 'out'
                            ? 'text-rose-700 font-semibold'
                            : row.stockStatus === 'low'
                            ? 'text-amber-700 font-semibold'
                            : 'text-slate-700'
                        }
                      >
                        {row.currentQty}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">{row.unitsSold}</td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums text-rose-700">
                      {row.returnQty}
                    </td>
                    <td className="px-3 py-3 text-right font-mono font-medium tabular-nums">
                      {row.netUnitsSold}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">
                      {formatPKR(row.grossSalesPaisa)}
                    </td>
                    <td className="px-5 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                      {formatPKR(row.netSalesPaisa)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {data && data.pagination.totalPages > 1 && (
          <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span>
              Page {data.pagination.page} of {data.pagination.totalPages} ({data.pagination.total} products)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="rounded border border-slate-200 px-2 py-1 hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                disabled={page >= data.pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="rounded border border-slate-200 px-2 py-1 hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
