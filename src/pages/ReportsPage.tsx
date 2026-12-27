import React, { useEffect, useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import { TableSectionSkeleton } from '../components/Loaders.tsx';
import { formatQty } from '../shared/catalog.ts';

const DATE_PRESETS = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'last7days', label: 'Last 7 Days' },
  { id: 'last30days', label: 'Last 30 Days' },
  { id: 'current_week', label: 'This Week' },
  { id: 'previous_week', label: 'Prev Week' },
  { id: 'current_month', label: 'This Month' },
  { id: 'previous_month', label: 'Prev Month' },
  { id: 'custom', label: 'Custom' },
] as const;

interface SalesReportResponse {
  range: { label: string; viewMode: string };
  summary: {
    grossSalesPaisa: number;
    returnsPaisa: number;
    netSalesPaisa: number;
    orderCount: number;
    returnedOrderCount: number;
    distinctProductsSold: number;
    unitsSold: number;
    averageOrderValuePaisa: number;
    discountsPaisa: number;
  };
  paymentBreakdown: Array<{ method: string; collectedPaisa: number; refundedPaisa: number }>;
  sellerBreakdown: Array<{
    sellerId: number;
    sellerName: string;
    orderCount: number;
    grossSalesPaisa: number;
    returnsCount: number;
    returnsPaisa: number;
    netSalesPaisa: number;
  }>;
  orders: Array<{
    id: number;
    orderNumber: string;
    invoiceNumber: string;
    sellerName: string;
    grandTotalPaisa: number;
    returnedAmountPaisa: number;
    createdAt: string;
  }>;
}

export const SalesReportPage: React.FC<{ onNavigate: (path: string) => void }> = ({
  onNavigate,
}) => {
  const [preset, setPreset] = useState('last30days');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [viewMode, setViewMode] = useState<'transaction_date' | 'original_order'>('transaction_date');
  const [data, setData] = useState<SalesReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [exportingCsv, setExportingCsv] = useState(false);

  useEffect(() => {
    if (preset === 'custom' && (!customStart || !customEnd)) return;
    setLoading(true);
    const params = new URLSearchParams({ preset, viewMode });
    if (preset === 'custom') {
      params.set('start', customStart);
      params.set('end', customEnd);
    }
    apiFetch<SalesReportResponse>(`/api/reports/sales?${params.toString()}`)
      .then(setData)
      .finally(() => setLoading(false));
  }, [preset, customStart, customEnd, viewMode]);

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {DATE_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPreset(p.id)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md ${
                  preset === p.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs">
              <button
                type="button"
                onClick={() => setViewMode('transaction_date')}
                className={`px-2.5 py-1 rounded-md font-medium ${
                  viewMode === 'transaction_date' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                Transaction Date
              </button>
              <button
                type="button"
                onClick={() => setViewMode('original_order')}
                className={`px-2.5 py-1 rounded-md font-medium ${
                  viewMode === 'original_order' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                Original Order Date
              </button>
            </div>
            <button
              type="button"
              disabled={exportingCsv}
              onClick={async () => {
                setExportingCsv(true);
                try {
                  await apiDownload('/api/exports/orders', 'velacore-sales-report.csv');
                } finally {
                  setExportingCsv(false);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {exportingCsv ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {exportingCsv ? 'Exporting...' : 'CSV'}
            </button>
          </div>
        </div>

        {preset === 'custom' && (
          <div className="flex items-center gap-3">
            <input
              type="date"
              value={customStart}
              onChange={(e) => setCustomStart(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
            />
            <span className="text-xs text-slate-500">to</span>
            <input
              type="date"
              value={customEnd}
              onChange={(e) => setCustomEnd(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
            />
          </div>
        )}
      </div>

      {loading || !data ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-400">
          Calculating sales report...
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Gross Sales</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
                {formatPKR(data.summary.grossSalesPaisa)}
              </div>
              <div className="text-xs text-slate-400 mt-0.5">
                {data.summary.orderCount} orders · {formatQty(data.summary.unitsSold, { grouped: true })} units
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Returns ({data.range.viewMode.replace('_', ' ')})</div>
              <div className="mt-1 font-mono text-lg font-semibold text-rose-700 tabular-nums">
                {formatPKR(data.summary.returnsPaisa)}
              </div>
              <div className="text-xs text-slate-400 mt-0.5">
                {data.summary.returnedOrderCount} order(s) affected
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Net Sales</div>
              <div className="mt-1 font-mono text-lg font-semibold text-blue-700 tabular-nums">
                {formatPKR(data.summary.netSalesPaisa)}
              </div>
              <div className="text-xs text-slate-400 mt-0.5">
                Avg Order {formatPKR(data.summary.averageOrderValuePaisa)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs text-slate-500">Discounts Given</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
                {formatPKR(data.summary.discountsPaisa)}
              </div>
              <div className="text-xs text-slate-400 mt-0.5">
                {data.summary.distinctProductsSold} distinct products
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 font-display text-sm font-semibold">
                Shopkeeper-Wise Sales &amp; Returns
              </div>
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-5 py-3">Shopkeeper</th>
                    <th className="px-4 py-3 text-right">Orders</th>
                    <th className="px-4 py-3 text-right">Gross</th>
                    <th className="px-4 py-3 text-right">Returns</th>
                    <th className="px-5 py-3 text-right">Net</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.sellerBreakdown.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-5 py-6 text-center text-xs text-slate-500">
                        No shopkeeper activity in this period.
                      </td>
                    </tr>
                  ) : (
                    data.sellerBreakdown.map((s) => (
                      <tr key={s.sellerId}>
                        <td className="px-5 py-3 font-medium text-slate-900">{s.sellerName}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">{s.orderCount}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">
                          {formatPKR(s.grossSalesPaisa)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-rose-700">
                          {formatPKR(s.returnsPaisa)}
                        </td>
                        <td className="px-5 py-3 text-right font-mono font-semibold tabular-nums">
                          {formatPKR(s.netSalesPaisa)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 font-display text-sm font-semibold">
                Payment Method Breakdown
              </div>
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-5 py-3">Method</th>
                    <th className="px-4 py-3 text-right">Collected</th>
                    <th className="px-5 py-3 text-right">Refunded</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.paymentBreakdown.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="px-5 py-6 text-center text-xs text-slate-500">
                        No payment ledger entries in this period.
                      </td>
                    </tr>
                  ) : (
                    data.paymentBreakdown.map((pm) => (
                      <tr key={pm.method}>
                        <td className="px-5 py-3 font-medium capitalize text-slate-900">
                          {pm.method.replace('_', ' ')}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-700">
                          {formatPKR(pm.collectedPaisa)}
                        </td>
                        <td className="px-5 py-3 text-right font-mono tabular-nums text-rose-700">
                          {formatPKR(pm.refundedPaisa)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 font-display text-sm font-semibold">
              Orders in Period ({data.orders.length})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-5 py-3">Invoice</th>
                    <th className="px-4 py-3">Shopkeeper</th>
                    <th className="px-4 py-3">Date (PKT)</th>
                    <th className="px-4 py-3 text-right">Original</th>
                    <th className="px-5 py-3 text-right">Returned</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.orders.map((o) => (
                    <tr
                      key={o.id}
                      onClick={() => onNavigate(`/owner/orders/${o.id}`)}
                      className="hover:bg-slate-50 cursor-pointer"
                    >
                      <td className="px-5 py-3 font-mono text-xs font-semibold text-blue-700">
                        {o.invoiceNumber}
                      </td>
                      <td className="px-4 py-3 text-slate-700">{o.sellerName}</td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-500">
                        {formatDateTimeKarachi(o.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {formatPKR(o.grandTotalPaisa)}
                      </td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums text-rose-700">
                        {o.returnedAmountPaisa > 0 ? formatPKR(o.returnedAmountPaisa) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export const InventoryReportPage: React.FC = () => {
  const [data, setData] = useState<{
    summary: {
      activeProducts: number;
      totalUnits: number;
      totalCostValuePaisa: number;
      totalRetailValuePaisa: number;
      potentialGrossProfitPaisa: number;
      lowStockCount: number;
      outOfStockCount: number;
    };
    items: Array<{
      id: number;
      sku: string;
      name: string;
      categoryName: string | null;
      unit: string;
      currentQty: number;
      minStockLevel: number;
      purchasePricePaisa: number;
      sellingPricePaisa: number;
      costValuePaisa: number;
      retailValuePaisa: number;
      potentialMarginPaisa: number;
    }>;
  } | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);

  useEffect(() => {
    apiFetch<typeof data>('/api/reports/inventory').then(setData);
  }, []);

  if (!data) {
    return <TableSectionSkeleton rows={6} columns={5} showKpis />;
  }

  return (
    <div className="space-y-5">
      <div className="flex justify-end">
        <button
          type="button"
          disabled={exportingCsv}
          onClick={async () => {
            setExportingCsv(true);
            try {
              await apiDownload('/api/exports/products', 'velacore-inventory-valuation.csv');
            } finally {
              setExportingCsv(false);
            }
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
        >
          {exportingCsv ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          {exportingCsv ? 'Exporting...' : 'Export Valuation CSV'}
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Inventory Cost Value</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
            {formatPKR(data.summary.totalCostValuePaisa)}
          </div>
          <div className="text-xs text-slate-400 mt-0.5">
            {formatQty(data.summary.totalUnits, { grouped: true })} total units
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Retail Value</div>
          <div className="mt-1 font-mono text-lg font-semibold text-blue-700 tabular-nums">
            {formatPKR(data.summary.totalRetailValuePaisa)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Potential Gross Margin</div>
          <div className="mt-1 font-mono text-lg font-semibold text-emerald-700 tabular-nums">
            {formatPKR(data.summary.potentialGrossProfitPaisa)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Low / Out of Stock</div>
          <div className="mt-1 font-mono text-lg font-semibold text-amber-700 tabular-nums">
            {data.summary.lowStockCount} / {data.summary.outOfStockCount}
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Product</th>
                <th className="px-4 py-3 text-right">Qty</th>
                <th className="px-4 py-3 text-right">Unit Cost</th>
                <th className="px-4 py-3 text-right">Cost Value</th>
                <th className="px-4 py-3 text-right">Retail Value</th>
                <th className="px-5 py-3 text-right">Est. Margin</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.map((item) => (
                <tr key={item.id}>
                  <td className="px-5 py-3">
                    <div className="font-medium text-slate-900">{item.name}</div>
                    <div className="text-xs font-mono text-slate-400">
                      {item.sku} · {item.categoryName || 'Uncategorized'}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">
                    {formatQty(item.currentQty)} {item.unit}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">
                    {formatPKR(item.purchasePricePaisa)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">
                    {formatPKR(item.costValuePaisa)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">
                    {formatPKR(item.retailValuePaisa)}
                  </td>
                  <td className="px-5 py-3 text-right font-mono font-medium tabular-nums text-emerald-700">
                    {formatPKR(item.potentialMarginPaisa)}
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

export const ProfitLossReportPage: React.FC = () => {
  const [preset, setPreset] = useState('current_month');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [data, setData] = useState<{
    range: { label: string };
    costingMethod: string;
    statement: {
      grossSalesPaisa: number;
      totalDiscountsPaisa: number;
      returnsPaisa: number;
      netRevenuePaisa: number;
      grossCogsPaisa: number;
      restockedCogsReversalPaisa: number;
      damagedReturnCostLossPaisa: number;
      retainedCogsPaisa: number;
      grossProfitPaisa: number;
      operatingExpensesPaisa: number;
      netProfitEstimatePaisa: number;
    };
    expenseBreakdown: Array<{ category: string; amountPaisa: number }>;
  } | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);

  useEffect(() => {
    if (preset === 'custom' && (!customStart || !customEnd)) return;
    const params = new URLSearchParams({ preset });
    if (preset === 'custom') {
      params.set('start', customStart);
      params.set('end', customEnd);
    }
    apiFetch<typeof data>(`/api/reports/profit-loss?${params.toString()}`).then(setData);
  }, [preset, customStart, customEnd]);

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {DATE_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPreset(p.id)}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-md ${
                preset === p.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          disabled={exportingCsv}
          onClick={async () => {
            setExportingCsv(true);
            try {
              await apiDownload('/api/exports/financial', 'velacore-expenses.csv');
            } finally {
              setExportingCsv(false);
            }
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
        >
          {exportingCsv ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          {exportingCsv ? 'Exporting...' : 'Export Expenses CSV'}
        </button>

        {preset === 'custom' && (
          <div className="w-full flex items-center gap-3 pt-1">
            <input
              type="date"
              value={customStart}
              onChange={(e) => setCustomStart(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
            />
            <span className="text-xs text-slate-500">to</span>
            <input
              type="date"
              value={customEnd}
              onChange={(e) => setCustomEnd(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
            />
          </div>
        )}
      </div>

      {!data ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-400">
          Computing Profit & Loss statement...
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Owner Profit & Loss Statement ({data.range.label})
              </h2>
              <p className="text-xs text-slate-500 mt-1">{data.costingMethod}</p>
            </div>

            <div className="divide-y divide-slate-100 text-sm">
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-600">Gross Sales (Completed Original Sales)</span>
                <span className="font-mono font-medium tabular-nums">
                  {formatPKR(data.statement.grossSalesPaisa)}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-600">Less: Customer Returns</span>
                <span className="font-mono text-rose-700 tabular-nums">
                  -{formatPKR(data.statement.returnsPaisa)}
                </span>
              </div>
              <div className="py-3 flex justify-between font-semibold text-slate-900 bg-slate-50 px-3 rounded-lg">
                <span>Net Revenue</span>
                <span className="font-mono tabular-nums">
                  {formatPKR(data.statement.netRevenuePaisa)}
                </span>
              </div>

              <div className="py-2.5 flex justify-between pt-4">
                <span className="text-slate-600">Cost of Goods Sold (Original Sales)</span>
                <span className="font-mono tabular-nums">
                  {formatPKR(data.statement.grossCogsPaisa)}
                </span>
              </div>
              <div className="py-2.5 flex justify-between">
                <span className="text-slate-600">Less: COGS Reversed on Restocked Returns</span>
                <span className="font-mono text-emerald-700 tabular-nums">
                  -{formatPKR(data.statement.restockedCogsReversalPaisa)}
                </span>
              </div>
              <div className="py-2.5 flex justify-between text-xs text-slate-500">
                <span>
                  Note: Damaged / Non-Resaleable Return Cost Absorbed (not reversed)
                </span>
                <span className="font-mono tabular-nums">
                  {formatPKR(data.statement.damagedReturnCostLossPaisa)}
                </span>
              </div>
              <div className="py-3 flex justify-between font-semibold text-slate-900">
                <span>Retained Cost of Goods Sold</span>
                <span className="font-mono tabular-nums">
                  -{formatPKR(data.statement.retainedCogsPaisa)}
                </span>
              </div>

              <div className="py-3 flex justify-between font-semibold text-blue-700 bg-blue-50/60 px-3 rounded-lg">
                <span>Gross Profit</span>
                <span className="font-mono tabular-nums">
                  {formatPKR(data.statement.grossProfitPaisa)}
                </span>
              </div>

              <div className="py-2.5 flex justify-between pt-4">
                <span className="text-slate-600">Less: Operating Expenses</span>
                <span className="font-mono text-rose-700 tabular-nums">
                  -{formatPKR(data.statement.operatingExpensesPaisa)}
                </span>
              </div>

              <div className="py-3.5 flex justify-between text-base font-bold text-slate-900 border-t-2 border-slate-200">
                <span>Net Profit Estimate</span>
                <span
                  className={`font-mono tabular-nums ${
                    data.statement.netProfitEstimatePaisa >= 0
                      ? 'text-emerald-700'
                      : 'text-rose-700'
                  }`}
                >
                  {formatPKR(data.statement.netProfitEstimatePaisa)}
                </span>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Operating Expense Breakdown
            </h3>
            {data.expenseBreakdown.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500">
                No operating expenses recorded in this period.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 text-sm">
                {data.expenseBreakdown.map((eb) => (
                  <div key={eb.category} className="py-2.5 flex justify-between">
                    <span className="text-slate-700">{eb.category}</span>
                    <span className="font-mono font-medium tabular-nums">
                      {formatPKR(eb.amountPaisa)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
