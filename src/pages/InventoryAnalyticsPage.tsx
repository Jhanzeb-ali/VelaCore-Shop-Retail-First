import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import { StockMovementTrendChart } from '../components/Charts.tsx';
import { DatePresetSelector, type AnalyticsPreset } from '../components/AnalyticsControls.tsx';
import { DashboardSkeleton } from '../components/Loaders.tsx';

interface InventoryAnalyticsResponse {
  range: { label: string; movementType: string };
  valuationMethod: string;
  summary: {
    activeProductsCount: number;
    totalSaleableUnits: number;
    lowStockCount: number;
    outOfStockCount: number;
    inventoryCostValuePaisa: number;
    inventoryRetailValuePaisa: number;
    damagedStockUnits: number;
    damagedStockCostPaisa: number;
    expiredStockUnits: number;
    expiredStockCostPaisa: number;
  };
  movementBreakdown: Array<{
    movementType: string;
    entryCount: number;
    netQuantityChange: number;
    totalCostPaisa: number;
  }>;
  movementTrend: Array<{
    date: string;
    inboundUnits: number;
    outboundUnits: number;
  }>;
  recentPurchases: Array<{
    id: number;
    purchaseNumber: string;
    supplierName: string | null;
    purchaseStatus: string;
    paymentStatus: string;
    totalAmountPaisa: number;
    purchaseDate: string;
  }>;
  recentAdjustments: Array<{
    id: number;
    productId: number;
    productName: string;
    sku: string;
    movementType: string;
    quantityChange: number;
    totalCostPaisa: number;
    reason: string | null;
    userName: string;
    createdAt: string;
  }>;
  mostSoldProducts: Array<{
    productId: number;
    productName: string;
    sku: string;
    unitsSold: number;
    currentQty: number;
  }>;
  movements: Array<{
    id: number;
    productId: number;
    productName: string;
    sku: string;
    movementType: string;
    quantityChange: number;
    previousQty: number;
    newQty: number;
    unitCostSnapshotPaisa: number;
    totalCostPaisa: number;
    reason: string | null;
    userName: string;
    createdAt: string;
  }>;
  pagination: {
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  };
}

interface BatchInventoryReportResponse {
  stockByBatch: Array<{
    id: number;
    batchNumber: string;
    productId: number;
    productName: string;
    sku: string;
    unit: string;
    expiryDate: string | null;
    remainingQuantity: number;
    unitCostSnapshotPaisa: number;
    remainingCostValuePaisa: number;
    effectiveStatus: string;
    daysUntilExpiry: number | null;
    supplierName: string | null;
  }>;
  expirySummary: {
    expiredBatches: number;
    expiredUnits: number;
    expiredCostPaisa: number;
    within7DaysBatches: number;
    within7DaysUnits: number;
    within30DaysBatches: number;
    within30DaysUnits: number;
    within60DaysBatches: number;
    within90DaysBatches: number;
    missingExpiryBatches: number;
  };
  nonSaleableBatches: Array<{
    id: number;
    batchNumber: string;
    productId: number;
    productName: string;
    sku: string;
    unit: string;
    supplierName: string | null;
    expiryDate: string | null;
    affectedUnits: number;
    affectedCostPaisa: number;
    effectiveStatus: string;
    quarantineReason: string | null;
    writtenOffReason: string | null;
    writtenOffType: string | null;
    writtenOffAt: string | null;
  }>;
  damagedExpiredReturns: Array<{
    id: number;
    returnId: number;
    returnNumber: string;
    productId: number;
    productName: string;
    sku: string;
    quantity: number;
    disposition: string;
    unitPurchaseCostPaisa: number;
    createdAt: string;
  }>;
  recentStockCounts: Array<{
    id: number;
    countNumber: string;
    status: string;
    scopeType: string;
    startedAt: string;
    completedAt: string | null;
    startedByName: string | null;
    itemCount: number;
    varianceUnits: number;
  }>;
  batchWisePurchases: Array<{
    allocationId: number;
    purchaseId: number;
    purchaseNumber: string;
    purchaseDate: string;
    purchaseStatus: string;
    supplierName: string | null;
    productId: number;
    productName: string;
    sku: string;
    batchId: number | null;
    batchNumber: string;
    manufacturingDate: string | null;
    expiryDate: string | null;
    quantity: number;
    unitCostPaisa: number;
  }>;
}

const MOVEMENT_TYPE_OPTIONS = [
  { value: 'all', label: 'All Movement Types' },
  { value: 'purchase', label: 'Purchase (+)' },
  { value: 'sale', label: 'Sale (-)' },
  { value: 'return_restock', label: 'Return Restock (+)' },
  { value: 'return_damaged', label: 'Return Damaged (Excluded)' },
  { value: 'return_expired', label: 'Return Expired (Excluded)' },
  { value: 'damaged', label: 'Damaged Write-Off (-)' },
  { value: 'expired', label: 'Expired Write-Off (-)' },
  { value: 'stock_correction', label: 'Stock Correction' },
  { value: 'manual_adjustment', label: 'Manual Adjustment' },
  { value: 'opening_stock', label: 'Opening Stock (+)' },
  { value: 'sale_cancellation', label: 'Sale Cancellation (+)' },
];

type BatchReportTab = 'batches' | 'nonsaleable' | 'returns' | 'counts' | 'purchases';

export const InventoryAnalyticsPage: React.FC<{ onNavigate: (path: string) => void }> = ({
  onNavigate,
}) => {
  const [preset, setPreset] = useState<AnalyticsPreset>('last30days');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [movementType, setMovementType] = useState('all');
  const [page, setPage] = useState(1);
  const [batchTab, setBatchTab] = useState<BatchReportTab>('batches');

  const [data, setData] = useState<InventoryAnalyticsResponse | null>(null);
  const [batchReport, setBatchReport] = useState<BatchInventoryReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const query = useMemo(() => {
    const p = new URLSearchParams();
    p.set('preset', preset);
    if (preset === 'custom' && customStart && customEnd) {
      p.set('start', customStart);
      p.set('end', customEnd);
    }
    p.set('movementType', movementType);
    p.set('page', String(page));
    p.set('pageSize', '20');
    return p.toString();
  }, [preset, customStart, customEnd, movementType, page]);

  const loadData = useCallback(async () => {
    if (preset === 'custom' && (!customStart || !customEnd)) return;
    setLoading(true);
    setError(null);
    try {
      const [res, batchRes] = await Promise.all([
        apiFetch<InventoryAnalyticsResponse>(`/api/dashboard/owner/inventory-summary?${query}`),
        apiFetch<BatchInventoryReportResponse>('/api/inventory/reports/batches'),
      ]);
      setData(res);
      setBatchReport(batchRes);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load inventory analytics');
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
            Owner Inventory Valuation & Stock Control ·{' '}
            <strong className="text-slate-900">{data?.range.label || 'Loading'}</strong>
          </div>
          <div className="text-xs text-slate-500 mt-0.5">
            {data?.valuationMethod || 'Weighted Average Cost (WAC) across active saleable inventory'} · Damaged and
            expired stock are tracked separately and excluded from saleable units.
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('/owner/inventory/batches')}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Stock Batches
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/owner/inventory/expiry')}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Expiry Monitor
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/owner/inventory/reorder')}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Reorder
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/owner/inventory/stock-counts')}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Stock Counts
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/owner/inventory/adjust')}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Adjust Stock
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/owner/reports/inventory')}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Full Valuation Sheet
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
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

        <select
          aria-label="Filter by Movement Type"
          value={movementType}
          onChange={(e) => {
            setMovementType(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800"
        >
          {MOVEMENT_TYPE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">{error}</div>
      )}

      {loading && !data && <DashboardSkeleton />}

      {data && (
        <>
          {/* Inventory Valuation & Health KPIs */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Saleable Units (Active)</div>
              <div className="mt-1.5 font-mono text-xl font-semibold text-slate-900 tabular-nums">
                {data.summary.totalSaleableUnits.toLocaleString('en-PK')}
              </div>
              <div className="text-[11px] text-slate-500 font-mono">
                Across {data.summary.activeProductsCount} active SKU(s)
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Inventory Cost Value (WAC)</div>
              <div className="mt-1.5 font-mono text-xl font-semibold text-blue-700 tabular-nums">
                {formatPKR(data.summary.inventoryCostValuePaisa)}
              </div>
              <div className="text-[11px] text-slate-500 font-mono">
                Retail Value: {formatPKR(data.summary.inventoryRetailValuePaisa)}
              </div>
            </div>
            <div
              onClick={() => onNavigate('/owner/inventory?stock=low')}
              className="rounded-xl border border-slate-200 bg-white p-4 cursor-pointer hover:border-amber-300"
            >
              <div className="text-xs text-slate-500">Low-Stock / Out-of-Stock</div>
              <div className="mt-1.5 font-mono text-xl font-semibold tabular-nums">
                <span className={data.summary.lowStockCount > 0 ? 'text-amber-700' : 'text-slate-900'}>
                  {data.summary.lowStockCount} low
                </span>
                <span className="text-slate-300 mx-1.5">/</span>
                <span className={data.summary.outOfStockCount > 0 ? 'text-rose-700' : 'text-slate-900'}>
                  {data.summary.outOfStockCount} out
                </span>
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Damaged & Expired (Period)</div>
              <div className="mt-1.5 font-mono text-base font-semibold text-rose-700 tabular-nums">
                {data.summary.damagedStockUnits + data.summary.expiredStockUnits} non-saleable units
              </div>
              <div className="text-[11px] text-slate-500 font-mono">
                Dmg {data.summary.damagedStockUnits} ({formatPKR(data.summary.damagedStockCostPaisa)}) · Exp{' '}
                {data.summary.expiredStockUnits} ({formatPKR(data.summary.expiredStockCostPaisa)})
              </div>
            </div>
          </div>

          {/* Batch & Expiry Risk Summary Strip */}
          {batchReport && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div
                onClick={() => onNavigate('/owner/inventory/expiry?window=expired')}
                className="rounded-xl border border-slate-200 bg-white p-4 cursor-pointer hover:border-rose-300"
              >
                <div className="text-xs text-slate-500">Expired Batches (On Hand)</div>
                <div className="mt-1.5 font-mono text-lg font-semibold text-rose-700 tabular-nums">
                  {batchReport.expirySummary.expiredUnits} units ({batchReport.expirySummary.expiredBatches} batches)
                </div>
                <div className="text-[11px] text-slate-500 font-mono">
                  Cost Value: {formatPKR(batchReport.expirySummary.expiredCostPaisa)}
                </div>
              </div>
              <div
                onClick={() => onNavigate('/owner/inventory/expiry?window=30')}
                className="rounded-xl border border-slate-200 bg-white p-4 cursor-pointer hover:border-amber-300"
              >
                <div className="text-xs text-slate-500">Expiring ≤ 30 Days</div>
                <div className="mt-1.5 font-mono text-lg font-semibold text-amber-700 tabular-nums">
                  {batchReport.expirySummary.within30DaysUnits} units ({batchReport.expirySummary.within30DaysBatches}{' '}
                  batches)
                </div>
                <div className="text-[11px] text-slate-500 font-mono">
                  ≤7d: {batchReport.expirySummary.within7DaysUnits} units ({batchReport.expirySummary.within7DaysBatches}{' '}
                  batches)
                </div>
              </div>
              <div
                onClick={() => onNavigate('/owner/inventory/batches')}
                className="rounded-xl border border-slate-200 bg-white p-4 cursor-pointer hover:border-blue-300"
              >
                <div className="text-xs text-slate-500">Active Batch Lots</div>
                <div className="mt-1.5 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                  {batchReport.stockByBatch.length}
                </div>
                <div className="text-[11px] text-slate-500 font-mono">
                  Missing expiry: {batchReport.expirySummary.missingExpiryBatches} batch(es)
                </div>
              </div>
              <div
                onClick={() => onNavigate('/owner/inventory/stock-counts')}
                className="rounded-xl border border-slate-200 bg-white p-4 cursor-pointer hover:border-blue-300"
              >
                <div className="text-xs text-slate-500">Physical Stock Counts</div>
                <div className="mt-1.5 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                  {batchReport.recentStockCounts.length}
                </div>
                <div className="text-[11px] text-slate-500 font-mono">
                  Non-saleable lots: {batchReport.nonSaleableBatches.length}
                </div>
              </div>
            </div>
          )}

          {/* Movement Trend + Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="font-display text-sm font-semibold text-slate-900 mb-3">
                Stock Movement Trend
              </h2>
              <StockMovementTrendChart data={data.movementTrend} />
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h2 className="font-display text-sm font-semibold text-slate-900 mb-3">
                Movement Summary by Type
              </h2>
              {data.movementBreakdown.length === 0 ? (
                <div className="text-xs text-slate-500 py-8 text-center">No movements in this period.</div>
              ) : (
                <div className="space-y-2.5 text-xs">
                  {data.movementBreakdown.map((m) => (
                    <div
                      key={m.movementType}
                      className="flex items-center justify-between border-b border-slate-100 pb-2 last:border-0"
                    >
                      <div>
                        <div className="font-medium text-slate-800 capitalize">
                          {m.movementType.replace('_', ' ')}
                        </div>
                        <div className="text-slate-400 font-mono">{m.entryCount} log(s)</div>
                      </div>
                      <div className="text-right font-mono tabular-nums">
                        <div className={m.netQuantityChange >= 0 ? 'text-emerald-700' : 'text-amber-700'}>
                          {m.netQuantityChange >= 0 ? `+${m.netQuantityChange}` : m.netQuantityChange} units
                        </div>
                        <div className="text-[11px] text-slate-500">{formatPKR(m.totalCostPaisa)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Recent Purchases / Adjustments / Top Sold Products */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h3 className="font-display text-xs font-semibold text-slate-900 mb-3">
                Recent Stock Purchases
              </h3>
              {data.recentPurchases.length === 0 ? (
                <div className="text-xs text-slate-500">No stock purchases recorded.</div>
              ) : (
                <div className="space-y-2.5">
                  {data.recentPurchases.map((p) => (
                    <div
                      key={p.id}
                      onClick={() => onNavigate(`/owner/purchases/${p.id}`)}
                      className="flex items-center justify-between text-xs hover:bg-slate-50 p-1.5 -mx-1.5 rounded cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="font-mono font-semibold text-blue-700">{p.purchaseNumber}</div>
                        <div className="text-slate-500 truncate">{p.supplierName || 'Supplier'}</div>
                      </div>
                      <div className="text-right font-mono shrink-0">
                        <div className="font-medium text-slate-900">{formatPKR(p.totalAmountPaisa)}</div>
                        <div className="text-[11px] text-slate-400 capitalize">{p.purchaseStatus}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h3 className="font-display text-xs font-semibold text-slate-900 mb-3">
                Recent Stock Adjustments & Write-Offs
              </h3>
              {data.recentAdjustments.length === 0 ? (
                <div className="text-xs text-slate-500">No adjustments recorded.</div>
              ) : (
                <div className="space-y-2.5">
                  {data.recentAdjustments.map((a) => (
                    <div
                      key={a.id}
                      onClick={() => onNavigate(`/owner/products/${a.productId}`)}
                      className="flex items-center justify-between text-xs hover:bg-slate-50 p-1.5 -mx-1.5 rounded cursor-pointer gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-slate-800 truncate">{a.productName}</div>
                        <div className="text-slate-400 capitalize truncate">
                          {a.movementType.replace('_', ' ')} · {a.userName}
                        </div>
                      </div>
                      <div className="text-right font-mono shrink-0">
                        <div className={a.quantityChange >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                          {a.quantityChange >= 0 ? `+${a.quantityChange}` : a.quantityChange}
                        </div>
                        <div className="text-[11px] text-slate-500">{formatPKR(a.totalCostPaisa)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h3 className="font-display text-xs font-semibold text-slate-900 mb-3">
                Most Sold Products (Net Units)
              </h3>
              {data.mostSoldProducts.length === 0 ? (
                <div className="text-xs text-slate-500">No sales in selected date range.</div>
              ) : (
                <div className="space-y-2.5">
                  {data.mostSoldProducts.map((p) => (
                    <div
                      key={p.productId}
                      onClick={() => onNavigate(`/owner/products/${p.productId}`)}
                      className="flex items-center justify-between text-xs hover:bg-slate-50 p-1.5 -mx-1.5 rounded cursor-pointer gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-slate-800 truncate">{p.productName}</div>
                        <div className="font-mono text-[11px] text-slate-400">{p.sku}</div>
                      </div>
                      <div className="text-right font-mono shrink-0">
                        <div className="font-semibold text-slate-900">{p.unitsSold} sold</div>
                        <div className="text-[11px] text-slate-500">{p.currentQty} on hand</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Movement Ledger Table */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Stock Movement History ({data.pagination.total})
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-5 py-3">Date (PKT)</th>
                    <th className="px-3 py-3">Product</th>
                    <th className="px-3 py-3">Type</th>
                    <th className="px-3 py-3 text-right">Change</th>
                    <th className="px-3 py-3 text-right">Prev → New</th>
                    <th className="px-3 py-3 text-right">Cost Impact</th>
                    <th className="px-5 py-3">Staff / Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.movements.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-5 py-8 text-center text-sm text-slate-500">
                        No movements match the selected filters.
                      </td>
                    </tr>
                  ) : (
                    data.movements.map((m) => (
                      <tr key={m.id} className="hover:bg-slate-50">
                        <td className="px-5 py-3 text-xs font-mono text-slate-500 whitespace-nowrap">
                          {formatDateTimeKarachi(m.createdAt)}
                        </td>
                        <td className="px-3 py-3">
                          <div className="font-medium text-slate-900 text-xs">{m.productName}</div>
                          <div className="font-mono text-[11px] text-slate-400">{m.sku}</div>
                        </td>
                        <td className="px-3 py-3 text-xs capitalize text-slate-700">
                          {m.movementType.replace('_', ' ')}
                        </td>
                        <td
                          className={`px-3 py-3 text-right font-mono text-xs font-semibold tabular-nums ${
                            m.quantityChange > 0
                              ? 'text-emerald-700'
                              : m.quantityChange < 0
                              ? 'text-rose-700'
                              : 'text-slate-500'
                          }`}
                        >
                          {m.quantityChange > 0 ? `+${m.quantityChange}` : m.quantityChange}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-xs text-slate-500 tabular-nums">
                          {m.previousQty} → {m.newQty}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-xs tabular-nums text-slate-800">
                          {formatPKR(m.totalCostPaisa)}
                        </td>
                        <td className="px-5 py-3 text-xs text-slate-600 max-w-xs truncate">
                          {m.userName}
                          {m.reason ? ` · ${m.reason}` : ''}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {data.pagination.totalPages > 1 && (
              <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                <span>
                  Page {data.pagination.page} of {data.pagination.totalPages}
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

          {/* Batch, Expiry, Non-Saleable, Stock Counts & Purchase Traceability Reports */}
          {batchReport && (
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Batch, Expiry, Quarantine &amp; Stock Count Reports
                  </h2>
                  <p className="text-xs text-slate-500">
                    FEFO batch balances, quarantined/written-off lots, damaged/expired returns, stock count audits, and purchase batch lineage.
                  </p>
                </div>
                <div className="flex flex-wrap rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
                  {(
                    [
                      { key: 'batches', label: `Stock by Batch (${batchReport.stockByBatch.length})` },
                      { key: 'nonsaleable', label: `Non-Saleable & Write-Offs (${batchReport.nonSaleableBatches.length})` },
                      { key: 'returns', label: `Dmg/Exp Returns (${batchReport.damagedExpiredReturns.length})` },
                      { key: 'counts', label: `Stock Counts (${batchReport.recentStockCounts.length})` },
                      { key: 'purchases', label: `Batch Purchases (${batchReport.batchWisePurchases.length})` },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => setBatchTab(t.key)}
                      className={`rounded-md px-2.5 py-1 font-medium ${
                        batchTab === t.key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              {batchTab === 'batches' && (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="px-5 py-3">Batch #</th>
                        <th className="px-3 py-3">Product</th>
                        <th className="px-3 py-3">Supplier</th>
                        <th className="px-3 py-3">Expiry (PKT)</th>
                        <th className="px-3 py-3">Status</th>
                        <th className="px-3 py-3 text-right">Remaining</th>
                        <th className="px-3 py-3 text-right">Unit Cost</th>
                        <th className="px-5 py-3 text-right">Cost Value</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {batchReport.stockByBatch.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="px-5 py-8 text-center text-xs text-slate-500">
                            No non-depleted batches found.
                          </td>
                        </tr>
                      ) : (
                        batchReport.stockByBatch.slice(0, 60).map((b) => (
                          <tr
                            key={b.id}
                            onClick={() => onNavigate(`/owner/products/${b.productId}`)}
                            className="hover:bg-slate-50 cursor-pointer"
                          >
                            <td className="px-5 py-2.5 font-mono text-xs font-semibold text-blue-700">
                              {b.batchNumber}
                            </td>
                            <td className="px-3 py-2.5 text-xs">
                              <div className="font-medium text-slate-900">{b.productName}</div>
                              <div className="font-mono text-[11px] text-slate-400">{b.sku}</div>
                            </td>
                            <td className="px-3 py-2.5 text-xs text-slate-600">{b.supplierName || '—'}</td>
                            <td className="px-3 py-2.5 font-mono text-xs text-slate-700">
                              {b.expiryDate || 'No Expiry'}
                              {b.daysUntilExpiry !== null && (
                                <span className="ml-1 text-[11px] text-slate-400">({b.daysUntilExpiry}d)</span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-xs capitalize">{b.effectiveStatus}</td>
                            <td className="px-3 py-2.5 text-right font-mono text-xs tabular-nums">
                              {b.remainingQuantity} {b.unit}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono text-xs tabular-nums text-slate-600">
                              {formatPKR(b.unitCostSnapshotPaisa)}
                            </td>
                            <td className="px-5 py-2.5 text-right font-mono text-xs font-semibold tabular-nums">
                              {formatPKR(b.remainingCostValuePaisa)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {batchTab === 'nonsaleable' && (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="px-5 py-3">Batch #</th>
                        <th className="px-3 py-3">Product</th>
                        <th className="px-3 py-3">Status</th>
                        <th className="px-3 py-3">Reason</th>
                        <th className="px-3 py-3 text-right">Units</th>
                        <th className="px-5 py-3 text-right">Cost Impact</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {batchReport.nonSaleableBatches.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-5 py-8 text-center text-xs text-slate-500">
                            No quarantined, expired, or written-off batches recorded.
                          </td>
                        </tr>
                      ) : (
                        batchReport.nonSaleableBatches.map((b) => (
                          <tr key={b.id} className="hover:bg-slate-50">
                            <td className="px-5 py-2.5 font-mono text-xs font-semibold">{b.batchNumber}</td>
                            <td className="px-3 py-2.5 text-xs">
                              <div className="font-medium text-slate-900">{b.productName}</div>
                              <div className="font-mono text-[11px] text-slate-400">{b.sku}</div>
                            </td>
                            <td className="px-3 py-2.5 text-xs capitalize font-medium text-rose-700">
                              {b.effectiveStatus.replace('_', ' ')}
                              {b.writtenOffType ? ` (${b.writtenOffType})` : ''}
                            </td>
                            <td className="px-3 py-2.5 text-xs text-slate-600">
                              {b.writtenOffReason || b.quarantineReason || (b.expiryDate ? `Expired ${b.expiryDate}` : '—')}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono text-xs tabular-nums">
                              {b.affectedUnits} {b.unit}
                            </td>
                            <td className="px-5 py-2.5 text-right font-mono text-xs font-semibold tabular-nums text-rose-700">
                              {formatPKR(b.affectedCostPaisa)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {batchTab === 'returns' && (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="px-5 py-3">Return #</th>
                        <th className="px-3 py-3">Product</th>
                        <th className="px-3 py-3">Disposition</th>
                        <th className="px-3 py-3">Date (PKT)</th>
                        <th className="px-3 py-3 text-right">Qty</th>
                        <th className="px-5 py-3 text-right">Unit Cost</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {batchReport.damagedExpiredReturns.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-5 py-8 text-center text-xs text-slate-500">
                            No damaged or expired customer returns recorded.
                          </td>
                        </tr>
                      ) : (
                        batchReport.damagedExpiredReturns.map((r) => (
                          <tr
                            key={r.id}
                            onClick={() => onNavigate(`/owner/returns/${r.returnId}`)}
                            className="hover:bg-slate-50 cursor-pointer"
                          >
                            <td className="px-5 py-2.5 font-mono text-xs font-semibold text-blue-700">
                              {r.returnNumber}
                            </td>
                            <td className="px-3 py-2.5 text-xs">
                              <div className="font-medium text-slate-900">{r.productName}</div>
                              <div className="font-mono text-[11px] text-slate-400">{r.sku}</div>
                            </td>
                            <td className="px-3 py-2.5 text-xs capitalize text-rose-700">{r.disposition}</td>
                            <td className="px-3 py-2.5 font-mono text-xs text-slate-500">
                              {formatDateTimeKarachi(r.createdAt)}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono text-xs tabular-nums">{r.quantity}</td>
                            <td className="px-5 py-2.5 text-right font-mono text-xs tabular-nums">
                              {formatPKR(r.unitPurchaseCostPaisa)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {batchTab === 'counts' && (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="px-5 py-3">Count #</th>
                        <th className="px-3 py-3">Scope</th>
                        <th className="px-3 py-3">Status</th>
                        <th className="px-3 py-3">Started By</th>
                        <th className="px-3 py-3 text-right">Items</th>
                        <th className="px-3 py-3 text-right">Abs. Variance</th>
                        <th className="px-5 py-3">Started (PKT)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {batchReport.recentStockCounts.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="px-5 py-8 text-center text-xs text-slate-500">
                            No stock counts started yet.
                          </td>
                        </tr>
                      ) : (
                        batchReport.recentStockCounts.map((c) => (
                          <tr
                            key={c.id}
                            onClick={() => onNavigate(`/owner/inventory/stock-counts/${c.id}`)}
                            className="hover:bg-slate-50 cursor-pointer"
                          >
                            <td className="px-5 py-2.5 font-mono text-xs font-semibold text-blue-700">
                              {c.countNumber}
                            </td>
                            <td className="px-3 py-2.5 text-xs capitalize">{c.scopeType}</td>
                            <td className="px-3 py-2.5 text-xs capitalize">{c.status.replace('_', ' ')}</td>
                            <td className="px-3 py-2.5 text-xs text-slate-600">{c.startedByName || '—'}</td>
                            <td className="px-3 py-2.5 text-right font-mono text-xs tabular-nums">{c.itemCount}</td>
                            <td className="px-3 py-2.5 text-right font-mono text-xs tabular-nums">
                              {c.varianceUnits}
                            </td>
                            <td className="px-5 py-2.5 font-mono text-xs text-slate-500">
                              {formatDateTimeKarachi(c.startedAt)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {batchTab === 'purchases' && (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="px-5 py-3">Purchase #</th>
                        <th className="px-3 py-3">Supplier</th>
                        <th className="px-3 py-3">Product</th>
                        <th className="px-3 py-3">Batch #</th>
                        <th className="px-3 py-3">Expiry</th>
                        <th className="px-3 py-3 text-right">Qty</th>
                        <th className="px-5 py-3 text-right">Unit Cost</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {batchReport.batchWisePurchases.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="px-5 py-8 text-center text-xs text-slate-500">
                            No batch-wise purchase allocations recorded yet.
                          </td>
                        </tr>
                      ) : (
                        batchReport.batchWisePurchases.map((bp) => (
                          <tr
                            key={bp.allocationId}
                            onClick={() => onNavigate(`/owner/purchases/${bp.purchaseId}`)}
                            className="hover:bg-slate-50 cursor-pointer"
                          >
                            <td className="px-5 py-2.5 font-mono text-xs font-semibold text-blue-700">
                              {bp.purchaseNumber}
                            </td>
                            <td className="px-3 py-2.5 text-xs text-slate-600">{bp.supplierName || '—'}</td>
                            <td className="px-3 py-2.5 text-xs">
                              <div className="font-medium text-slate-900">{bp.productName}</div>
                              <div className="font-mono text-[11px] text-slate-400">{bp.sku}</div>
                            </td>
                            <td className="px-3 py-2.5 font-mono text-xs">{bp.batchNumber}</td>
                            <td className="px-3 py-2.5 font-mono text-xs text-slate-600">
                              {bp.expiryDate || '—'}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono text-xs tabular-nums">
                              {bp.quantity}
                            </td>
                            <td className="px-5 py-2.5 text-right font-mono text-xs tabular-nums">
                              {formatPKR(bp.unitCostPaisa)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};
