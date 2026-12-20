import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, ChevronLeft, ChevronRight, Info } from 'lucide-react';
import { apiFetch, apiPostDownload } from '../lib/api.ts';
import { formatDateKarachi, formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import { useAuth } from '../context/AuthContext.tsx';
import {
  ReportFilterBar,
  type ReportCategoryId,
  type ReportFilterOptionsPayload,
  type ReportFiltersState,
} from '../components/ReportFilterBar.tsx';
import type { AnalyticsPreset } from '../components/AnalyticsControls.tsx';
import { TableSectionSkeleton } from '../components/Loaders.tsx';

interface ReportTabDef {
  id: ReportCategoryId;
  label: string;
  group: 'Sales & Customers' | 'Inventory & Stock' | 'Finance & Accounting' | 'Compliance';
}

const REPORT_TABS: ReportTabDef[] = [
  { id: 'sales', label: 'Sales', group: 'Sales & Customers' },
  { id: 'returns', label: 'Returns', group: 'Sales & Customers' },
  { id: 'refunds', label: 'Refunds', group: 'Sales & Customers' },
  { id: 'products', label: 'Products', group: 'Sales & Customers' },
  { id: 'categories', label: 'Categories', group: 'Sales & Customers' },
  { id: 'sellers', label: 'Shopkeepers', group: 'Sales & Customers' },
  { id: 'customers', label: 'Customers', group: 'Sales & Customers' },
  { id: 'inventory', label: 'Stock & Valuation', group: 'Inventory & Stock' },
  { id: 'inventory-movements', label: 'Movements', group: 'Inventory & Stock' },
  { id: 'expiry', label: 'Batch & Expiry', group: 'Inventory & Stock' },
  { id: 'suppliers', label: 'Suppliers', group: 'Inventory & Stock' },
  { id: 'purchases', label: 'Purchases', group: 'Inventory & Stock' },
  { id: 'profit-loss', label: 'Profit & Loss', group: 'Finance & Accounting' },
  { id: 'expenses', label: 'Expenses', group: 'Finance & Accounting' },
  { id: 'payments', label: 'Payments & Cash', group: 'Finance & Accounting' },
  { id: 'receivables', label: 'Receivables Aging', group: 'Finance & Accounting' },
  { id: 'payables', label: 'Payables Aging', group: 'Finance & Accounting' },
  { id: 'tax', label: 'Tax Status', group: 'Compliance' },
];

const REPORT_ENDPOINTS: Record<ReportCategoryId, string> = {
  sales: '/api/reports/sales',
  returns: '/api/reports/returns',
  refunds: '/api/reports/refunds',
  'profit-loss': '/api/reports/profit-loss',
  inventory: '/api/reports/inventory',
  'inventory-movements': '/api/reports/inventory-movements',
  expiry: '/api/reports/expiry',
  products: '/api/reports/products',
  categories: '/api/reports/categories',
  sellers: '/api/reports/sellers',
  customers: '/api/reports/customers',
  suppliers: '/api/reports/suppliers',
  purchases: '/api/reports/purchases',
  expenses: '/api/reports/expenses',
  payments: '/api/reports/payments',
  receivables: '/api/reports/receivables',
  payables: '/api/reports/payables',
  tax: '/api/reports/tax-status',
};

const DEFAULT_FILTERS: ReportFiltersState = {
  preset: 'last30days',
  start: '',
  end: '',
  viewMode: 'transaction_date',
  granularity: 'daily',
  sellerId: '',
  categoryId: '',
  productId: '',
  customerId: '',
  supplierId: '',
  paymentMethod: '',
  orderStatus: 'all',
  paymentStatus: 'all',
  returnStatus: 'all',
  refundStatus: 'all',
  purchaseStatus: 'all',
  expiryWindow: 'all',
  movementType: 'all',
  sortBy: 'netRevenuePaisa',
  sortDir: 'desc',
  q: '',
};

function readInitialFilters(): ReportFiltersState {
  const sp = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
  return {
    ...DEFAULT_FILTERS,
    preset: (sp.get('preset') as AnalyticsPreset) || 'last30days',
    start: sp.get('start') || '',
    end: sp.get('end') || '',
    viewMode: (sp.get('viewMode') as 'transaction_date' | 'original_order') || 'transaction_date',
    sellerId: sp.get('sellerId') || '',
    categoryId: sp.get('categoryId') || '',
    productId: sp.get('productId') || '',
    customerId: sp.get('customerId') || '',
    supplierId: sp.get('supplierId') || '',
    paymentMethod: sp.get('paymentMethod') || '',
    orderStatus: sp.get('orderStatus') || 'all',
    paymentStatus: sp.get('paymentStatus') || 'all',
    returnStatus: sp.get('returnStatus') || 'all',
    purchaseStatus: sp.get('purchaseStatus') || 'all',
    expiryWindow: sp.get('expiryWindow') || 'all',
    movementType: sp.get('movementType') || 'all',
    q: sp.get('q') || '',
  };
}

function buildFilterPayload(f: ReportFiltersState, page: number, pageSize: number) {
  const payload: Record<string, unknown> = {
    preset: f.preset,
    viewMode: f.viewMode,
    granularity: f.granularity,
    orderStatus: f.orderStatus,
    paymentStatus: f.paymentStatus,
    returnStatus: f.returnStatus,
    refundStatus: f.refundStatus,
    purchaseStatus: f.purchaseStatus,
    expiryWindow: f.expiryWindow,
    movementType: f.movementType,
    sortBy: f.sortBy,
    sortDir: f.sortDir,
    page,
    pageSize,
  };
  if (f.preset === 'custom' && f.start && f.end) {
    payload.start = f.start;
    payload.end = f.end;
  }
  if (f.sellerId) payload.sellerId = Number(f.sellerId);
  if (f.categoryId) payload.categoryId = Number(f.categoryId);
  if (f.productId) payload.productId = Number(f.productId);
  if (f.customerId) payload.customerId = Number(f.customerId);
  if (f.supplierId) payload.supplierId = Number(f.supplierId);
  if (f.paymentMethod) payload.paymentMethod = f.paymentMethod;
  if (f.q.trim()) payload.q = f.q.trim();
  return payload;
}

const KpiBox: React.FC<{
  label: string;
  value: string;
  sub?: string;
  tone?: 'default' | 'positive' | 'negative' | 'accent';
}> = ({ label, value, sub, tone = 'default' }) => {
  const toneCls =
    tone === 'positive'
      ? 'text-emerald-700'
      : tone === 'negative'
      ? 'text-rose-700'
      : tone === 'accent'
      ? 'text-blue-700'
      : 'text-slate-900';
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="text-xs text-slate-500">{label}</div>
      <div className={`mt-1 font-mono text-lg font-semibold tabular-nums ${toneCls}`}>{value}</div>
      {sub && <div className="mt-1 text-xs text-slate-500 font-mono tabular-nums">{sub}</div>}
    </div>
  );
};

const SHOPKEEPER_REPORT_IDS = new Set<ReportCategoryId>([
  'sales',
  'returns',
  'refunds',
  'products',
  'customers',
]);

export const ReportsHubPage: React.FC<{
  initialCategory?: ReportCategoryId;
  onNavigate: (path: string) => void;
}> = ({ initialCategory = 'sales', onNavigate }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const base = isOwner ? '/owner' : '/seller';

  const visibleTabs = useMemo(
    () => (isOwner ? REPORT_TABS : REPORT_TABS.filter((t) => SHOPKEEPER_REPORT_IDS.has(t.id))),
    [isOwner]
  );

  const safeInitialCategory: ReportCategoryId =
    !isOwner && !SHOPKEEPER_REPORT_IDS.has(initialCategory) ? 'sales' : initialCategory;

  const [category, setCategory] = useState<ReportCategoryId>(safeInitialCategory);
  const [filters, setFilters] = useState<ReportFiltersState>(() => readInitialFilters());
  const [page, setPage] = useState(1);
  const pageSize = 25;

  const [options, setOptions] = useState<ReportFilterOptionsPayload | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<'csv' | 'xlsx' | 'pdf' | 'workbook' | null>(
    null
  );
  const [exportMessage, setExportMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    setCategory(!isOwner && !SHOPKEEPER_REPORT_IDS.has(initialCategory) ? 'sales' : initialCategory);
    setPage(1);
  }, [initialCategory, isOwner]);

  useEffect(() => {
    apiFetch<ReportFilterOptionsPayload>('/api/reports/options')
      .then(setOptions)
      .catch(() => {
        // Non-fatal fallback if options temporarily fail
      });
  }, []);

  const syncUrl = useCallback(
    (nextCat: ReportCategoryId, nextFilters: ReportFiltersState) => {
      const sp = new URLSearchParams();
      sp.set('preset', nextFilters.preset);
      if (nextFilters.preset === 'custom' && nextFilters.start && nextFilters.end) {
        sp.set('start', nextFilters.start);
        sp.set('end', nextFilters.end);
      }
      if (nextFilters.sellerId) sp.set('sellerId', nextFilters.sellerId);
      if (nextFilters.categoryId) sp.set('categoryId', nextFilters.categoryId);
      if (nextFilters.customerId) sp.set('customerId', nextFilters.customerId);
      if (nextFilters.supplierId) sp.set('supplierId', nextFilters.supplierId);
      if (nextFilters.paymentMethod) sp.set('paymentMethod', nextFilters.paymentMethod);
      if (nextFilters.q.trim()) sp.set('q', nextFilters.q.trim());
      onNavigate(`${base}/reports/${nextCat}?${sp.toString()}`);
    },
    [base, onNavigate]
  );

  const loadReport = useCallback(async () => {
    if (filters.preset === 'custom' && (!filters.start || !filters.end)) return;
    setLoading(true);
    setError(null);
    try {
      const endpoint = REPORT_ENDPOINTS[category];
      if (category === 'tax') {
        const res = await apiFetch(endpoint);
        setData(res);
      } else {
        const payload = buildFilterPayload(filters, page, pageSize);
        const sp = new URLSearchParams();
        for (const [k, v] of Object.entries(payload)) {
          if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
        }
        const res = await apiFetch(`${endpoint}?${sp.toString()}`);
        setData(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load report');
    } finally {
      setLoading(false);
    }
  }, [category, filters, page]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const handleCategorySwitch = (nextCat: ReportCategoryId) => {
    setPage(1);
    setExportMessage(null);
    syncUrl(nextCat, filters);
  };

  const handleFiltersChange = (patch: Partial<ReportFiltersState>) => {
    setPage(1);
    setFilters((prev) => ({ ...prev, ...patch }));
  };

  const handleReset = () => {
    setPage(1);
    setFilters(DEFAULT_FILTERS);
    setExportMessage(null);
  };

  const handleExport = async (format: 'csv' | 'xlsx' | 'pdf') => {
    if (filters.preset === 'custom' && (!filters.start || !filters.end)) {
      setExportMessage({ type: 'error', text: 'Select valid custom start and end dates first.' });
      return;
    }
    setExportingFormat(format);
    setExportMessage(null);
    try {
      const res = await apiPostDownload(
        '/api/reports/export',
        {
          reportType: category,
          format,
          filters: buildFilterPayload(filters, 1, 25),
        },
        `velacore-${category}.${format}`
      );
      setExportMessage({
        type: 'success',
        text: res.truncated
          ? `Downloaded ${res.filename} (${res.rowCount.toLocaleString('en-PK')} rows — truncated at server export cap of 10,000 rows).`
          : `Downloaded ${res.filename} (${res.rowCount.toLocaleString('en-PK')} rows).`,
      });
    } catch (err) {
      setExportMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to generate export',
      });
    } finally {
      setExportingFormat(null);
    }
  };

  const handleExportWorkbook = async (
    workbookType: 'sales_workbook' | 'inventory_workbook' | 'accounting_workbook'
  ) => {
    if (filters.preset === 'custom' && (!filters.start || !filters.end)) {
      setExportMessage({ type: 'error', text: 'Select valid custom start and end dates first.' });
      return;
    }
    setExportingFormat('workbook');
    setExportMessage(null);
    try {
      const res = await apiPostDownload(
        '/api/reports/export',
        {
          reportType: workbookType,
          format: 'xlsx',
          filters: buildFilterPayload(filters, 1, 25),
        },
        `velacore-${workbookType}.xlsx`
      );
      setExportMessage({
        type: 'success',
        text: `Downloaded multi-sheet workbook ${res.filename} (${res.rowCount.toLocaleString('en-PK')} total rows).`,
      });
    } catch (err) {
      setExportMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to generate workbook export',
      });
    } finally {
      setExportingFormat(null);
    }
  };

  const appliedRangeText = useMemo(() => {
    if (data?.meta?.range) {
      return `${data.meta.range.label} (${data.meta.range.startYmd} to ${data.meta.range.endYmd})`;
    }
    if (data?.range?.startYmd && data?.range?.endYmd) {
      return `${data.range.label} (${data.range.startYmd} to ${data.range.endYmd})`;
    }
    return filters.preset === 'custom' && filters.start && filters.end
      ? `${filters.start} to ${filters.end}`
      : filters.preset.replace(/_/g, ' ');
  }, [data, filters]);

  const pagination = data?.pagination as
    | { total: number; page: number; pageSize: number; totalPages: number }
    | undefined;

  return (
    <div className="space-y-5">
      {/* Category Navigation Matrix */}
      <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {visibleTabs.map((tab) => {
            const active = tab.id === category;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleCategorySwitch(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-blue-700 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Filter & Export Toolbar */}
      <ReportFilterBar
        category={category}
        filters={filters}
        options={options}
        appliedRangeText={appliedRangeText}
        exportingFormat={exportingFormat}
        isOwner={isOwner}
        onChange={handleFiltersChange}
        onReset={handleReset}
        onExport={handleExport}
        onExportWorkbook={handleExportWorkbook}
      />

      {exportMessage && (
        <div
          className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-xs font-medium ${
            exportMessage.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {exportMessage.type === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <AlertCircle className="h-4 w-4 shrink-0" />
          )}
          <span>{exportMessage.text}</span>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Server Methodology / Caveats Banner */}
      {data?.meta?.notes?.length > 0 && !loading && (
        <div className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
          <Info className="h-4 w-4 text-slate-400 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            {(data.meta.notes as string[]).map((n, i) => (
              <div key={i}>{n}</div>
            ))}
          </div>
        </div>
      )}

      {loading ? (
        <TableSectionSkeleton rows={6} columns={5} showKpis />
      ) : !data ? null : (
        <>
          {category === 'sales' && <SalesSection data={data} base={base} onNavigate={onNavigate} />}
          {category === 'returns' && <ReturnsSection data={data} base={base} onNavigate={onNavigate} />}
          {category === 'refunds' && <RefundsSection data={data} base={base} onNavigate={onNavigate} />}
          {category === 'profit-loss' && <ProfitLossSection data={data} />}
          {category === 'inventory' && <InventoryStockSection data={data} base={base} onNavigate={onNavigate} />}
          {category === 'inventory-movements' && <MovementsSection data={data} />}
          {category === 'expiry' && <ExpirySection data={data} base={base} onNavigate={onNavigate} />}
          {category === 'products' && <ProductPerfSection data={data} base={base} onNavigate={onNavigate} />}
          {category === 'categories' && <CategoryPerfSection data={data} />}
          {category === 'sellers' && <SellerPerfSection data={data} onNavigate={onNavigate} />}
          {category === 'customers' && <CustomerSection data={data} base={base} onNavigate={onNavigate} />}
          {category === 'suppliers' && <SupplierSection data={data} base={base} onNavigate={onNavigate} />}
          {category === 'purchases' && <PurchaseSection data={data} base={base} onNavigate={onNavigate} />}
          {category === 'expenses' && <ExpenseSection data={data} />}
          {category === 'payments' && <PaymentCashSection data={data} />}
          {category === 'receivables' && <ReceivablesSection data={data} onNavigate={onNavigate} />}
          {category === 'payables' && <PayablesSection data={data} onNavigate={onNavigate} />}
          {category === 'tax' && <TaxStatusSection data={data} />}

          {/* Shared Pagination */}
          {pagination && pagination.totalPages > 1 && category !== 'tax' && (
            <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600">
              <span className="font-mono tabular-nums">
                Showing page {pagination.page} of {pagination.totalPages} ({pagination.total.toLocaleString('en-PK')} total records)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={pagination.page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 hover:bg-slate-50 disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Prev
                </button>
                <button
                  type="button"
                  disabled={pagination.page >= pagination.totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 hover:bg-slate-50 disabled:opacity-40"
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const SalesSection: React.FC<{ data: any; base: string; onNavigate: (p: string) => void }> = ({ data, base, onNavigate }) => (
  <div className="space-y-5">
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <KpiBox label="Gross Sales" value={formatPKR(data.summary.grossSalesPaisa)} sub={`${data.summary.orderCount} orders · ${data.summary.unitsSold} units`} />
      <KpiBox label="Customer Returns" value={formatPKR(data.summary.returnsPaisa)} sub={`${data.summary.returnedOrderCount} order(s) returned`} tone="negative" />
      <KpiBox label="Net Sales" value={formatPKR(data.summary.netSalesPaisa)} sub={`Avg Order ${formatPKR(data.summary.averageOrderValuePaisa)}`} tone="accent" />
      <KpiBox label="Collected / Due" value={formatPKR(data.summary.collectedPaisa)} sub={`Due: ${formatPKR(data.summary.outstandingPaisa)}`} tone="positive" />
    </div>

    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="px-5 py-3.5 border-b border-slate-200 font-display text-sm font-semibold">
        Orders Ledger ({data.pagination?.total ?? data.orders.length})
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
            <tr>
              <th className="px-4 py-2.5">Invoice / Order</th>
              <th className="px-4 py-2.5">Date (PKT)</th>
              <th className="px-4 py-2.5">Customer</th>
              <th className="px-4 py-2.5">Shopkeeper</th>
              <th className="px-4 py-2.5">Method / Status</th>
              <th className="px-4 py-2.5 text-right">Grand Total</th>
              <th className="px-4 py-2.5 text-right">Returned</th>
              <th className="px-4 py-2.5 text-right">Due</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.orders.length === 0 ? (
              <tr><td colSpan={8} className="px-5 py-8 text-center text-xs text-slate-500">No sales matched your filters.</td></tr>
            ) : (
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              data.orders.map((o: any) => (
                <tr key={o.id} onClick={() => onNavigate(`${base}/orders/${o.id}`)} className="hover:bg-slate-50 cursor-pointer">
                  <td className="px-4 py-2.5 font-mono text-xs text-blue-700 font-medium">{o.invoiceNumber}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{formatDateTimeKarachi(o.soldAt)}</td>
                  <td className="px-4 py-2.5 text-slate-800">{o.customerName}</td>
                  <td className="px-4 py-2.5 text-slate-600">{o.sellerName}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-600">{o.paymentMethodSummary || '—'} · {o.paymentStatus}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPKR(o.grandTotalPaisa)}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-rose-700">{o.returnedAmountPaisa > 0 ? formatPKR(o.returnedAmountPaisa) : '—'}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium">{o.balanceDuePaisa > 0 ? formatPKR(o.balanceDuePaisa) : '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  </div>
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ReturnsSection: React.FC<{ data: any; base: string; onNavigate: (p: string) => void }> = ({ data, base, onNavigate }) => (
  <div className="space-y-5">
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <KpiBox label="Return Transactions" value={String(data.summary.returnCount)} sub={`${data.summary.totalUnitsReturned} units returned`} />
      <KpiBox label="Total Return Value" value={formatPKR(data.summary.totalReturnValuePaisa)} tone="negative" />
      <KpiBox label="Dispositions" value={`${data.summary.dispositionTotals.restock} restock`} sub={`${data.summary.dispositionTotals.damaged} damaged · ${data.summary.dispositionTotals.expired} expired`} />
      <KpiBox label="Pending Refund Liability" value={formatPKR(data.summary.pendingLiabilityPaisa)} sub={`Settled: ${formatPKR(data.summary.refundedAgainstReturnsPaisa)}`} tone="accent" />
    </div>
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
            <tr>
              <th className="px-4 py-2.5">Return #</th>
              <th className="px-4 py-2.5">Invoice #</th>
              <th className="px-4 py-2.5">Date (PKT)</th>
              <th className="px-4 py-2.5">Orig Shopkeeper / Processed By</th>
              <th className="px-4 py-2.5">Reason / Status</th>
              <th className="px-4 py-2.5 text-right">Units</th>
              <th className="px-4 py-2.5 text-right">Return Total</th>
              <th className="px-4 py-2.5 text-right">Pending</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.returns.length === 0 ? (
              <tr><td colSpan={8} className="px-5 py-8 text-center text-xs text-slate-500">No returns found in this period.</td></tr>
            ) : (
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              data.returns.map((r: any) => (
                <tr key={r.id} onClick={() => onNavigate(`${base}/returns/${r.id}`)} className="hover:bg-slate-50 cursor-pointer">
                  <td className="px-4 py-2.5 font-mono text-xs font-medium text-blue-700">{r.returnNumber}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{r.invoiceNumber}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{formatDateTimeKarachi(r.createdAt)}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-700">{r.originalSellerName} / {r.processedByName}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-600">{r.reason} · {r.refundStatus}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{r.totalUnitsReturned}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-rose-700">{formatPKR(r.totalRefundPaisa)}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPKR(r.remainingLiabilityPaisa)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  </div>
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const RefundsSection: React.FC<{ data: any; base: string; onNavigate: (p: string) => void }> = ({ data, base, onNavigate }) => (
  <div className="space-y-5">
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <KpiBox label="Refund Payouts" value={String(data.summary.refundCount)} sub="Settled refund ledger entries" />
      <KpiBox label="Total Disbursed" value={formatPKR(data.summary.totalRefundsPaidPaisa)} tone="negative" />
      <KpiBox label="Cash & Bank Outflow" value={formatPKR(data.summary.cashBankOutflowPaisa)} sub={`Store Credit: ${formatPKR(data.summary.storeCreditIssuedPaisa)}`} />
      <KpiBox label="Unrefunded Returns Liability" value={formatPKR(data.summary.pendingReturnLiabilityPaisa)} sub={`${data.summary.pendingUnrefundedReturnsCount} pending returns`} tone="accent" />
    </div>
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
            <tr>
              <th className="px-4 py-2.5">Refund #</th>
              <th className="px-4 py-2.5">Return #</th>
              <th className="px-4 py-2.5">Customer</th>
              <th className="px-4 py-2.5">Method</th>
              <th className="px-4 py-2.5">Processed By</th>
              <th className="px-4 py-2.5">Date (PKT)</th>
              <th className="px-4 py-2.5 text-right">Amount</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.refunds.length === 0 ? (
              <tr><td colSpan={7} className="px-5 py-8 text-center text-xs text-slate-500">No settled refunds found in this period.</td></tr>
            ) : (
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              data.refunds.map((rf: any) => (
                <tr key={rf.id} onClick={() => onNavigate(`${base}/returns/${rf.returnId}`)} className="hover:bg-slate-50 cursor-pointer">
                  <td className="px-4 py-2.5 font-mono text-xs font-medium text-blue-700">{rf.refundNumber}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{rf.returnNumber}</td>
                  <td className="px-4 py-2.5 text-slate-800">{rf.customerName}</td>
                  <td className="px-4 py-2.5 text-xs capitalize text-slate-700">{String(rf.refundMethod).replace(/_/g, ' ')}</td>
                  <td className="px-4 py-2.5 text-slate-600">{rf.processedByName}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{formatDateTimeKarachi(rf.refundedAt)}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium text-rose-700">{formatPKR(rf.amountPaisa)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  </div>
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ProfitLossSection: React.FC<{ data: any }> = ({ data }) => {
  const s = data.statement;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiBox label="Net Sales Revenue" value={formatPKR(s.netSalesRevenuePaisa)} sub={`${s.orderCount} orders · ${s.returnCount} returns`} />
        <KpiBox label="Gross Profit" value={formatPKR(s.grossProfitPaisa)} sub={s.grossMarginPercent !== null ? `Margin ${s.grossMarginPercent}%` : undefined} tone="accent" />
        <KpiBox label="Operating Expenses" value={formatPKR(s.operatingExpensesPaisa)} sub="Posted expenses only" tone="negative" />
        <KpiBox label="Estimated Net Profit" value={formatPKR(s.netProfitEstimatePaisa)} sub={s.netMarginPercent !== null ? `Margin ${s.netMarginPercent}%` : undefined} tone={s.netProfitEstimatePaisa >= 0 ? 'positive' : 'negative'} />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-5 divide-y divide-slate-100 text-sm">
          <div className="pb-3 font-display font-semibold text-slate-900">Income Statement Breakdown</div>
          <Row label="Gross List Sales + Extra Charges" value={formatPKR(s.grossListSalesPaisa)} />
          <Row label="Less: Sales Discounts" value={`-${formatPKR(s.salesDiscountsPaisa)}`} negative />
          <Row label="Invoiced Gross Sales" value={formatPKR(s.invoicedGrossSalesPaisa)} bold />
          <Row label="Less: Customer Returns" value={`-${formatPKR(s.salesReturnsPaisa)}`} negative />
          <Row label="Net Sales Revenue" value={formatPKR(s.netSalesRevenuePaisa)} bold />
          <Row label="Gross Cost of Goods Sold (COGS)" value={formatPKR(s.grossCogsPaisa)} />
          <Row label="Less: Restocked Returns COGS Reversal" value={`-${formatPKR(s.restockedCogsReversalPaisa)}`} positive />
          <Row label="Net Retained COGS" value={`-${formatPKR(s.retainedCogsPaisa)}`} bold />
          <Row label="Gross Profit" value={formatPKR(s.grossProfitPaisa)} bold />
          <Row label="Less: Posted Operating Expenses" value={`-${formatPKR(s.operatingExpensesPaisa)}`} negative />
          <Row label="Less: Net Inventory Write-Offs" value={`-${formatPKR(s.inventoryWriteOffPaisa)}`} negative />
          <Row label="Estimated Net Profit" value={formatPKR(s.netProfitEstimatePaisa)} bold positive={s.netProfitEstimatePaisa >= 0} negative={s.netProfitEstimatePaisa < 0} />
          <Row label="Memo: Received Inventory Purchases (Asset, Not Expense)" value={formatPKR(s.inventoryPurchasedAssetPaisa)} />
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="pb-3 border-b border-slate-100 font-display text-sm font-semibold">Expenses by Category</div>
          <div className="divide-y divide-slate-100 text-sm mt-2">
            {data.expenseBreakdown.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-500">No posted expenses in this period.</div>
            ) : (
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              data.expenseBreakdown.map((e: any) => (
                <div key={e.categoryName} className="py-2 flex justify-between">
                  <span className="text-slate-700">{e.categoryName}</span>
                  <span className="font-mono tabular-nums font-medium">{formatPKR(e.amountPaisa)}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

const Row: React.FC<{ label: string; value: string; bold?: boolean; positive?: boolean; negative?: boolean }> = ({
  label,
  value,
  bold,
  positive,
  negative,
}) => (
  <div className={`py-2.5 flex justify-between ${bold ? 'font-semibold text-slate-900' : 'text-slate-600'}`}>
    <span>{label}</span>
    <span className={`font-mono tabular-nums ${positive ? 'text-emerald-700' : negative ? 'text-rose-700' : ''}`}>{value}</span>
  </div>
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const InventoryStockSection: React.FC<{ data: any; base: string; onNavigate: (p: string) => void }> = ({ data, base, onNavigate }) => (
  <div className="space-y-5">
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <KpiBox label="Active SKUs / Units" value={`${data.summary.activeProducts} / ${data.summary.totalUnits}`} sub={`Saleable: ${data.summary.saleableUnits} · Exp/Quar: ${data.summary.expiredUnits + data.summary.quarantinedUnits}`} />
      <KpiBox label="WAC Cost Value" value={formatPKR(data.summary.totalCostValuePaisa)} />
      <KpiBox label="Retail Sales Value" value={formatPKR(data.summary.totalRetailValuePaisa)} tone="accent" />
      <KpiBox label="Potential Margin" value={formatPKR(data.summary.potentialGrossProfitPaisa)} sub={`Low: ${data.summary.lowStockCount} · Out: ${data.summary.outOfStockCount}`} tone="positive" />
    </div>
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
            <tr>
              <th className="px-4 py-2.5">Product</th>
              <th className="px-4 py-2.5">Category</th>
              <th className="px-4 py-2.5 text-right">Qty / Saleable</th>
              <th className="px-4 py-2.5 text-right">WAC Cost</th>
              <th className="px-4 py-2.5 text-right">Cost Value</th>
              <th className="px-4 py-2.5 text-right">Retail Value</th>
              <th className="px-4 py-2.5 text-right">Est. Margin</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.items.length === 0 ? (
              <tr><td colSpan={7} className="px-5 py-8 text-center text-xs text-slate-500">No inventory items matched.</td></tr>
            ) : (
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              data.items.map((item: any) => (
                <tr key={item.id} onClick={() => onNavigate(`${base}/products/${item.id}`)} className="hover:bg-slate-50 cursor-pointer">
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-slate-900">{item.name}</div>
                    <div className="font-mono text-xs text-slate-400">{item.sku}</div>
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{item.categoryName || 'Uncategorized'}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{item.currentQty} / {item.saleableQty} {item.unit}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPKR(item.purchasePricePaisa)}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPKR(item.costValuePaisa)}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPKR(item.retailValuePaisa)}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-emerald-700 font-medium">{formatPKR(item.potentialMarginPaisa)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  </div>
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const MovementsSection: React.FC<{ data: any }> = ({ data }) => (
  <div className="space-y-5">
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <KpiBox label="Movements" value={String(data.summary.movementCount)} />
      <KpiBox label="Units In" value={`+${data.summary.unitsIn}`} sub={formatPKR(data.summary.costInPaisa)} tone="positive" />
      <KpiBox label="Units Out" value={`-${data.summary.unitsOut}`} sub={formatPKR(data.summary.costOutPaisa)} tone="negative" />
      <KpiBox label="Net Unit Change" value={String(data.summary.netUnits)} />
    </div>
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
            <tr>
              <th className="px-4 py-2.5">Date (PKT)</th>
              <th className="px-4 py-2.5">Product / Batch</th>
              <th className="px-4 py-2.5">Type</th>
              <th className="px-4 py-2.5 text-right">Change</th>
              <th className="px-4 py-2.5 text-right">New Qty</th>
              <th className="px-4 py-2.5 text-right">Total Cost</th>
              <th className="px-4 py-2.5">Staff / Reason</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.movements.length === 0 ? (
              <tr><td colSpan={7} className="px-5 py-8 text-center text-xs text-slate-500">No inventory movements in this period.</td></tr>
            ) : (
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              data.movements.map((m: any) => (
                <tr key={m.id}>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{formatDateTimeKarachi(m.createdAt)}</td>
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-slate-900">{m.productName}</div>
                    <div className="font-mono text-xs text-slate-400">{m.sku}{m.batchNumber ? ` · ${m.batchNumber}` : ''}</div>
                  </td>
                  <td className="px-4 py-2.5 text-xs text-slate-700">{String(m.movementType).replace(/_/g, ' ')}</td>
                  <td className={`px-4 py-2.5 text-right font-mono tabular-nums font-medium ${m.quantityChange >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>{m.quantityChange >= 0 ? `+${m.quantityChange}` : m.quantityChange}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{m.newQty}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPKR(m.totalCostPaisa)}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-600">{m.userName} · {m.reason}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  </div>
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ExpirySection: React.FC<{ data: any; base: string; onNavigate: (p: string) => void }> = ({ data, base, onNavigate }) => (
  <div className="space-y-5">
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <KpiBox label="Expired Stock" value={`${data.summary.expiredBatches} batches / ${data.summary.expiredUnits} u`} sub={formatPKR(data.summary.expiredCostPaisa)} tone="negative" />
      <KpiBox label="Expiring <= 7d" value={`${data.summary.within7DaysBatches} batches / ${data.summary.within7DaysUnits} u`} sub={formatPKR(data.summary.within7DaysCostPaisa)} />
      <KpiBox label="Expiring <= 30d" value={`${data.summary.within30DaysBatches} batches / ${data.summary.within30DaysUnits} u`} sub={formatPKR(data.summary.within30DaysCostPaisa)} tone="accent" />
      <KpiBox label="Missing Expiry Dates" value={String(data.summary.missingExpiryBatches)} sub={`Expiring <= 90d: ${data.summary.within90DaysUnits} u`} />
    </div>
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
            <tr>
              <th className="px-4 py-2.5">Batch #</th>
              <th className="px-4 py-2.5">Product</th>
              <th className="px-4 py-2.5">Supplier</th>
              <th className="px-4 py-2.5">Expiry Date</th>
              <th className="px-4 py-2.5">Status</th>
              <th className="px-4 py-2.5 text-right">Remaining</th>
              <th className="px-4 py-2.5 text-right">Cost Value</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.items.length === 0 ? (
              <tr><td colSpan={7} className="px-5 py-8 text-center text-xs text-slate-500">No batches matched expiry filter.</td></tr>
            ) : (
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              data.items.map((b: any) => (
                <tr key={b.id} onClick={() => onNavigate(`${base}/products/${b.productId}`)} className="hover:bg-slate-50 cursor-pointer">
                  <td className="px-4 py-2.5 font-mono text-xs font-medium text-blue-700">{b.batchNumber}</td>
                  <td className="px-4 py-2.5">{b.productName}</td>
                  <td className="px-4 py-2.5 text-slate-600">{b.supplierName || '—'}</td>
                  <td className="px-4 py-2.5 font-mono text-xs">{b.expiryDate || 'Not set'}{b.daysUntilExpiry !== null ? ` (${b.daysUntilExpiry}d)` : ''}</td>
                  <td className="px-4 py-2.5 text-xs capitalize text-slate-700">{b.effectiveStatus}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{b.remainingQuantity}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPKR(b.remainingCostValuePaisa)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  </div>
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ProductPerfSection: React.FC<{ data: any; base: string; onNavigate: (p: string) => void }> = ({ data, base, onNavigate }) => (
  <div className="space-y-5">
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <KpiBox label="Catalog Evaluated" value={String(data.summary.totalProducts)} sub={`Zero-sale: ${data.summary.zeroSaleProducts}`} />
      <KpiBox label="Units Sold / Returned" value={`${data.summary.totalUnitsSold} / ${data.summary.totalUnitsReturned}`} />
      <KpiBox label="Net Revenue" value={formatPKR(data.summary.totalNetRevenuePaisa)} tone="accent" />
      <KpiBox label="Gross Profit" value={formatPKR(data.summary.totalGrossProfitPaisa || 0)} sub={`COGS: ${formatPKR(data.summary.totalCogsPaisa || 0)}`} tone="positive" />
    </div>
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
            <tr>
              <th className="px-4 py-2.5">Product</th>
              <th className="px-4 py-2.5">Category</th>
              <th className="px-4 py-2.5 text-right">Stock</th>
              <th className="px-4 py-2.5 text-right">Sold / Ret</th>
              <th className="px-4 py-2.5 text-right">Net Sales</th>
              <th className="px-4 py-2.5 text-right">COGS</th>
              <th className="px-4 py-2.5 text-right">Gross Profit</th>
              <th className="px-4 py-2.5 text-right">Margin</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.products.length === 0 ? (
              <tr><td colSpan={8} className="px-5 py-8 text-center text-xs text-slate-500">No matching products found.</td></tr>
            ) : (
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              data.products.map((p: any) => (
                <tr key={p.id} onClick={() => onNavigate(`${base}/products/${p.id}`)} className="hover:bg-slate-50 cursor-pointer">
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-slate-900">{p.name}</div>
                    <div className="font-mono text-xs text-slate-400">{p.sku}</div>
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{p.categoryName}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{p.currentQty}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{p.unitsSold} / {p.unitsReturned}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPKR(p.netRevenuePaisa)}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-500">{formatPKR(p.retainedCogsPaisa || 0)}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium text-emerald-700">{formatPKR(p.grossProfitPaisa || 0)}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-xs">{p.marginPercent !== null ? `${p.marginPercent}%` : '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  </div>
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const CategoryPerfSection: React.FC<{ data: any }> = ({ data }) => (
  <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
    <div className="overflow-x-auto">
      <table className="w-full text-sm text-left">
        <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
          <tr>
            <th className="px-4 py-2.5">Category</th>
            <th className="px-4 py-2.5 text-right">Products</th>
            <th className="px-4 py-2.5 text-right">Units Sold</th>
            <th className="px-4 py-2.5 text-right">Gross Sales</th>
            <th className="px-4 py-2.5 text-right">Returns</th>
            <th className="px-4 py-2.5 text-right">Net Sales</th>
            <th className="px-4 py-2.5 text-right">Gross Profit</th>
            <th className="px-4 py-2.5 text-right">Share</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {data.categories.length === 0 ? (
            <tr><td colSpan={8} className="px-5 py-8 text-center text-xs text-slate-500">No category performance data.</td></tr>
          ) : (
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            data.categories.map((c: any) => (
              <tr key={c.categoryName}>
                <td className="px-4 py-2.5 font-medium text-slate-900">{c.categoryName}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums">{c.productCount}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums">{c.unitsSold}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPKR(c.grossRevenuePaisa)}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums text-rose-700">{formatPKR(c.returnsPaisa)}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium">{formatPKR(c.netRevenuePaisa)}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums text-emerald-700">{formatPKR(c.grossProfitPaisa)}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums">{c.revenueSharePercent}%</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  </div>
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const SellerPerfSection: React.FC<{ data: any; onNavigate: (p: string) => void }> = ({ data, onNavigate }) => (
  <div className="space-y-5">
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <KpiBox label="Total Orders Sold" value={String(data.summary.totalOrders)} sub={`${data.summary.staffCount} staff accounts`} />
      <KpiBox label="Gross Sales" value={formatPKR(data.summary.totalGrossSalesPaisa)} />
      <KpiBox label="Net Sales (Orig Shopkeeper)" value={formatPKR(data.summary.totalNetSalesPaisa)} sub={`Orig returns: ${formatPKR(data.summary.totalOriginalReturnsPaisa)}`} tone="accent" />
      <KpiBox label="Counter Returns Handled" value={formatPKR(data.summary.totalReturnsProcessedPaisa)} sub={`Refunds paid: ${formatPKR(data.summary.totalRefundsDisbursedPaisa)}`} />
    </div>
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
            <tr>
              <th className="px-4 py-2.5">Staff Member</th>
              <th className="px-4 py-2.5 text-right">Orders</th>
              <th className="px-4 py-2.5 text-right">Gross Sales</th>
              <th className="px-4 py-2.5 text-right">Orig Returns</th>
              <th className="px-4 py-2.5 text-right">Net Sales</th>
              <th className="px-4 py-2.5 text-right">Collected</th>
              <th className="px-4 py-2.5 text-right">Proc. Returns</th>
              <th className="px-4 py-2.5 text-right">Refunds Paid</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
            {data.sellers.map((s: any) => (
              <tr key={s.sellerId} onClick={() => onNavigate(`/owner/analytics/sellers/${s.sellerId}`)} className="hover:bg-slate-50 cursor-pointer">
                <td className="px-4 py-2.5">
                  <div className="font-medium text-slate-900">{s.fullName}</div>
                  <div className="text-xs text-slate-400">@{s.username} · {s.role === 'owner' ? 'Owner' : 'Shopkeeper'}</div>
                </td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums">{s.ordersCount}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPKR(s.grossSalesPaisa)}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums text-rose-700">{formatPKR(s.originalOrderReturnsPaisa)}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium">{formatPKR(s.netSalesAfterOrigReturnsPaisa)}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums text-emerald-700">{formatPKR(s.paymentReceiptsCollectedPaisa)}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums">{s.returnsProcessedCount} ({formatPKR(s.returnsProcessedPaisa)})</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPKR(s.refundsDisbursedPaisa)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  </div>
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const CustomerSection: React.FC<{ data: any; base: string; onNavigate: (p: string) => void }> = ({ data, base, onNavigate }) => (
  <div className="space-y-5">
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <KpiBox label="Customers" value={String(data.summary.totalCustomers)} sub={`Buying: ${data.summary.periodBuyingCustomers} · Dormant: ${data.summary.dormantCustomersCount}`} />
      <KpiBox label="Period Net Purchases" value={formatPKR(data.summary.periodNetSalesPaisa)} tone="accent" />
      <KpiBox label="Open Receivables" value={formatPKR(data.summary.totalReceivablesPaisa)} sub={`${data.summary.customersWithBalanceCount} customers`} tone="negative" />
      <KpiBox label="Repeat Customers" value={String(data.summary.repeatCustomersCount)} />
    </div>
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
            <tr>
              <th className="px-4 py-2.5">Customer</th>
              <th className="px-4 py-2.5">Phone / City</th>
              <th className="px-4 py-2.5 text-right">Period Orders</th>
              <th className="px-4 py-2.5 text-right">Period Net Spend</th>
              <th className="px-4 py-2.5 text-right">Lifetime Spend</th>
              <th className="px-4 py-2.5 text-right">Receivable Due</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
            {data.customers.map((c: any) => (
              <tr key={c.id} onClick={() => onNavigate(`${base}/customers/${c.id}`)} className="hover:bg-slate-50 cursor-pointer">
                <td className="px-4 py-2.5">
                  <div className="font-medium text-slate-900">{c.name}</div>
                  <div className="font-mono text-xs text-slate-400">{c.customerCode || `#${c.id}`} · {c.status}</div>
                </td>
                <td className="px-4 py-2.5 text-xs text-slate-600">{c.phone || '—'} · {c.city || '—'}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums">{c.periodOrderCount}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPKR(c.periodNetPurchasesPaisa)}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPKR(c.lifetimeNetPurchasesPaisa)}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium text-rose-700">{c.outstandingBalancePaisa > 0 ? formatPKR(c.outstandingBalancePaisa) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  </div>
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const SupplierSection: React.FC<{ data: any; base: string; onNavigate: (p: string) => void }> = ({ data, base, onNavigate }) => (
  <div className="space-y-5">
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <KpiBox label="Suppliers" value={String(data.summary.totalSuppliers)} sub={`Active: ${data.summary.activeSuppliers}`} />
      <KpiBox label="Period Received Bills" value={String(data.summary.periodReceivedCount)} />
      <KpiBox label="Period Purchased" value={formatPKR(data.summary.periodTotalPurchasedPaisa)} tone="accent" />
      <KpiBox label="Outstanding Payables" value={formatPKR(data.summary.totalOutstandingPayablesPaisa)} sub={`${data.summary.suppliersWithPayablesCount} suppliers`} tone="negative" />
    </div>
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
            <tr>
              <th className="px-4 py-2.5">Supplier</th>
              <th className="px-4 py-2.5">Contact / City</th>
              <th className="px-4 py-2.5 text-right">Bills</th>
              <th className="px-4 py-2.5 text-right">Period Purchased</th>
              <th className="px-4 py-2.5 text-right">Period Paid</th>
              <th className="px-4 py-2.5 text-right">Payable Due</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
            {data.suppliers.map((s: any) => (
              <tr key={s.id} onClick={() => onNavigate(`${base}/suppliers/${s.id}`)} className="hover:bg-slate-50 cursor-pointer">
                <td className="px-4 py-2.5">
                  <div className="font-medium text-slate-900">{s.name}</div>
                  <div className="font-mono text-xs text-slate-400">{s.supplierCode || `#${s.id}`} · {s.status}</div>
                </td>
                <td className="px-4 py-2.5 text-xs text-slate-600">{s.phone || '—'} · {s.city || '—'}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums">{s.periodReceivedCount}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPKR(s.periodPurchasedPaisa)}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums text-emerald-700">{formatPKR(s.periodCashPaidPaisa)}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium text-rose-700">{s.outstandingPayablePaisa > 0 ? formatPKR(s.outstandingPayablePaisa) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  </div>
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const PurchaseSection: React.FC<{ data: any; base: string; onNavigate: (p: string) => void }> = ({ data, base, onNavigate }) => (
  <div className="space-y-5">
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <KpiBox label="Purchase Orders" value={String(data.summary.purchaseCount)} sub={`Received: ${data.summary.receivedCount} · Draft: ${data.summary.draftCount}`} />
      <KpiBox label="Units Received" value={String(data.summary.totalUnitsReceived)} />
      <KpiBox label="Received Total" value={formatPKR(data.summary.receivedTotalPaisa)} tone="accent" />
      <KpiBox label="Payable Balance" value={formatPKR(data.summary.totalPayablePaisa)} sub={`Paid: ${formatPKR(data.summary.receivedPaidPaisa)}`} tone="negative" />
    </div>
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
            <tr>
              <th className="px-4 py-2.5">Purchase #</th>
              <th className="px-4 py-2.5">Supplier</th>
              <th className="px-4 py-2.5">Date (PKT)</th>
              <th className="px-4 py-2.5">Status</th>
              <th className="px-4 py-2.5 text-right">Units</th>
              <th className="px-4 py-2.5 text-right">Total</th>
              <th className="px-4 py-2.5 text-right">Due</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.purchases.length === 0 ? (
              <tr><td colSpan={7} className="px-5 py-8 text-center text-xs text-slate-500">No stock purchases matched filters.</td></tr>
            ) : (
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              data.purchases.map((p: any) => (
                <tr key={p.id} onClick={() => onNavigate(`${base}/purchases/${p.id}`)} className="hover:bg-slate-50 cursor-pointer">
                  <td className="px-4 py-2.5 font-mono text-xs font-medium text-blue-700">{p.purchaseNumber}</td>
                  <td className="px-4 py-2.5">{p.supplierName}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{formatDateTimeKarachi(p.purchaseDate)}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-700">{p.purchaseStatus} · {p.paymentStatus}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{p.totalUnits}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPKR(p.totalAmountPaisa)}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-rose-700">{p.balanceDuePaisa > 0 ? formatPKR(p.balanceDuePaisa) : '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  </div>
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ExpenseSection: React.FC<{ data: any }> = ({ data }) => (
  <div className="space-y-5">
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <KpiBox label="Posted Expenses" value={String(data.summary.postedCount)} sub={`Drafts excl.: ${data.summary.draftCount}`} />
      <KpiBox label="Posted Total" value={formatPKR(data.summary.postedTotalPaisa)} tone="negative" />
      <KpiBox label="Paid" value={formatPKR(data.summary.postedPaidPaisa)} tone="positive" />
      <KpiBox label="Unpaid Payable" value={formatPKR(data.summary.postedUnpaidPaisa)} />
    </div>
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
            <tr>
              <th className="px-4 py-2.5">Expense #</th>
              <th className="px-4 py-2.5">Date (PKT)</th>
              <th className="px-4 py-2.5">Category</th>
              <th className="px-4 py-2.5">Description</th>
              <th className="px-4 py-2.5">Method / Status</th>
              <th className="px-4 py-2.5 text-right">Amount</th>
              <th className="px-4 py-2.5 text-right">Due</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.expenses.length === 0 ? (
              <tr><td colSpan={7} className="px-5 py-8 text-center text-xs text-slate-500">No posted expenses matched filters.</td></tr>
            ) : (
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              data.expenses.map((e: any) => (
                <tr key={e.id}>
                  <td className="px-4 py-2.5 font-mono text-xs text-blue-700">{e.expenseNumber}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{formatDateKarachi(e.expenseDate)}</td>
                  <td className="px-4 py-2.5 text-slate-800">{e.categoryName}</td>
                  <td className="px-4 py-2.5 text-slate-600">{e.description}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-600">{e.paymentMethod} · {e.paidStatus}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPKR(e.amountPaisa)}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-rose-700">{e.remainingPayablePaisa > 0 ? formatPKR(e.remainingPayablePaisa) : '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  </div>
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const PaymentCashSection: React.FC<{ data: any }> = ({ data }) => (
  <div className="space-y-5">
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <KpiBox label="Book Cash & Bank" value={formatPKR(data.totalCashPositionPaisa)} sub="Reconciled ledger accounts" tone="accent" />
      <KpiBox label="Period Cash Inflows" value={formatPKR(data.cashFlowSummary.totalCashInflowsPaisa)} tone="positive" />
      <KpiBox label="Period Cash Outflows" value={formatPKR(data.cashFlowSummary.totalCashOutflowsPaisa)} tone="negative" />
      <KpiBox label="Net Cash Change" value={formatPKR(data.cashFlowSummary.netCashFlowPaisa)} />
    </div>
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
            <tr>
              <th className="px-4 py-2.5">Ref #</th>
              <th className="px-4 py-2.5">Date (PKT)</th>
              <th className="px-4 py-2.5">Stream</th>
              <th className="px-4 py-2.5">Method / Account</th>
              <th className="px-4 py-2.5">Counterparty / Reason</th>
              <th className="px-4 py-2.5">Staff</th>
              <th className="px-4 py-2.5 text-right">Signed Cash</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.transactions.length === 0 ? (
              <tr><td colSpan={7} className="px-5 py-8 text-center text-xs text-slate-500">No cash or payment entries in this period.</td></tr>
            ) : (
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              data.transactions.map((t: any) => (
                <tr key={t.rowKey}>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-700">{t.refNumber}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{formatDateTimeKarachi(t.occurredAt)}</td>
                  <td className="px-4 py-2.5 text-xs font-medium text-slate-800">{t.stream}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-600">{String(t.paymentMethod).replace(/_/g, ' ')}</td>
                  <td className="px-4 py-2.5 text-slate-700">{t.counterparty}</td>
                  <td className="px-4 py-2.5 text-slate-600">{t.recordedByName}</td>
                  <td className={`px-4 py-2.5 text-right font-mono tabular-nums font-medium ${t.direction === 'non_cash' ? 'text-slate-400' : t.signedAmountPaisa >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                    {t.direction === 'non_cash' ? `${formatPKR(t.amountPaisa)} (Non-Cash)` : formatPKR(t.signedAmountPaisa)}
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ReceivablesSection: React.FC<{ data: any; onNavigate: (p: string) => void }> = ({ data, onNavigate }) => {
  const b = data.summary.agingTotals;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <KpiBox label="Total Open Receivables" value={formatPKR(data.summary.totalReceivablesPaisa)} sub={`${data.summary.unpaidOrdersCount} open invoices`} tone="negative" />
        <KpiBox label="0-7 Days" value={formatPKR(b['0-7d'])} />
        <KpiBox label="8-30 Days" value={formatPKR(b['8-30d'])} />
        <KpiBox label="31-60 Days" value={formatPKR(b['31-60d'])} />
        <KpiBox label="61+ Days" value={formatPKR(b['61-90d'] + b['90+d'])} sub={`90+d: ${formatPKR(b['90+d'])}`} tone="negative" />
      </div>
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-4 py-2.5">Invoice #</th>
                <th className="px-4 py-2.5">Customer</th>
                <th className="px-4 py-2.5">Sale Date (PKT)</th>
                <th className="px-4 py-2.5 text-right">Age (Days)</th>
                <th className="px-4 py-2.5">Bucket</th>
                <th className="px-4 py-2.5 text-right">Net Order</th>
                <th className="px-4 py-2.5 text-right">Balance Due</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.orders.length === 0 ? (
                <tr><td colSpan={7} className="px-5 py-8 text-center text-xs text-slate-500">All customer invoices are settled.</td></tr>
              ) : (
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                data.orders.map((o: any) => (
                  <tr key={o.orderId} onClick={() => onNavigate(`/owner/orders/${o.orderId}`)} className="hover:bg-slate-50 cursor-pointer">
                    <td className="px-4 py-2.5 font-mono text-xs text-blue-700">{o.invoiceNumber}</td>
                    <td className="px-4 py-2.5">{o.customerName}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{formatDateTimeKarachi(o.soldAt)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{o.ageDays}d</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{o.agingBucket}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPKR(o.netOrderTotalPaisa)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium text-rose-700">{formatPKR(o.balanceDuePaisa)}</td>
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const PayablesSection: React.FC<{ data: any; onNavigate: (p: string) => void }> = ({ data, onNavigate }) => {
  const b = data.summary.agingTotals;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <KpiBox label="Total Supplier Payables" value={formatPKR(data.summary.totalPayablesPaisa)} sub={`${data.summary.unpaidPurchasesCount} unpaid bills`} tone="negative" />
        <KpiBox label="0-7 Days" value={formatPKR(b['0-7d'])} />
        <KpiBox label="8-30 Days" value={formatPKR(b['8-30d'])} />
        <KpiBox label="31-60 Days" value={formatPKR(b['31-60d'])} />
        <KpiBox label="61+ Days" value={formatPKR(b['61-90d'] + b['90+d'])} sub={`90+d: ${formatPKR(b['90+d'])}`} tone="negative" />
      </div>
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-4 py-2.5">Purchase #</th>
                <th className="px-4 py-2.5">Supplier</th>
                <th className="px-4 py-2.5">Purchase Date (PKT)</th>
                <th className="px-4 py-2.5 text-right">Age (Days)</th>
                <th className="px-4 py-2.5">Bucket</th>
                <th className="px-4 py-2.5 text-right">Total Bill</th>
                <th className="px-4 py-2.5 text-right">Balance Due</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.unpaidPurchases.length === 0 ? (
                <tr><td colSpan={7} className="px-5 py-8 text-center text-xs text-slate-500">All supplier purchase bills are settled.</td></tr>
              ) : (
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                data.unpaidPurchases.map((p: any) => (
                  <tr key={p.id} onClick={() => onNavigate(`/owner/purchases/${p.id}`)} className="hover:bg-slate-50 cursor-pointer">
                    <td className="px-4 py-2.5 font-mono text-xs text-blue-700">{p.purchaseNumber}</td>
                    <td className="px-4 py-2.5">{p.supplierName}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{formatDateTimeKarachi(p.purchaseDate)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{p.ageDays}d</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{p.agingBucket}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatPKR(p.totalAmountPaisa)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium text-rose-700">{formatPKR(p.amountDuePaisa)}</td>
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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const TaxStatusSection: React.FC<{ data: any }> = ({ data }) => (
  <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3 max-w-2xl">
    <div className="font-display text-base font-semibold text-slate-900">{data.title}</div>
    <p className="text-sm text-slate-600 leading-relaxed">{data.reason}</p>
    <p className="text-xs text-slate-500 leading-relaxed">{data.guidance}</p>
    <div className="pt-2 text-xs font-mono text-slate-400">
      Currency: {data.currency} · Timezone: {data.timezone} · Checked: {data.asOf}
    </div>
  </div>
);
