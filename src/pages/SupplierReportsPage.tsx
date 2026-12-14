import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Download, RotateCcw, Truck } from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { formatDateKarachi, formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import {
  AnalyticsPreset,
  DatePresetSelector,
} from '../components/AnalyticsControls.tsx';
import { HorizontalMetricChart } from '../components/Charts.tsx';
import { DashboardSkeleton } from '../components/Loaders.tsx';

interface SupplierReportBreakdown {
  id: number;
  supplierCode: string | null;
  name: string;
  contactPerson: string | null;
  phone: string | null;
  city: string | null;
  status: 'active' | 'inactive' | 'archived';
  outstandingPayablePaisa: number;
  lastPurchaseDate: string | null;
  periodPurchaseCount: number;
  periodReceivedCount: number;
  periodUnitsPurchased: number;
  periodPurchasedPaisa: number;
  periodPaidOnOrdersPaisa: number;
  periodCashPaidPaisa: number;
}

interface SupplierReportsResponse {
  range: {
    preset: string;
    startYmd: string;
    endYmd: string;
    label: string;
  };
  summary: {
    totalSuppliers: number;
    activeSuppliers: number;
    inactiveSuppliers: number;
    suppliersWithPayablesCount: number;
    totalOutstandingPayablesPaisa: number;
    periodPurchaseOrdersCount: number;
    periodReceivedCount: number;
    periodTotalPurchasedPaisa: number;
    periodTotalPaidPaisa: number;
  };
  outstandingPayables: SupplierReportBreakdown[];
  topSuppliersByVolume: SupplierReportBreakdown[];
  recentPurchases: Array<{
    id: number;
    purchaseNumber: string;
    supplierId: number | null;
    supplierName: string | null;
    supplierInvoiceNumber: string | null;
    purchaseDate: string;
    totalAmountPaisa: number;
    paidAmountPaisa: number;
    remainingBalancePaisa: number;
    paymentStatus: string;
    purchaseStatus: string;
    itemCount: number;
    unitCount: number;
  }>;
  recentPayments: Array<{
    id: number;
    paymentNumber: string;
    purchaseId: number;
    purchaseNumber: string;
    supplierId: number | null;
    supplierName: string | null;
    amountPaisa: number;
    entryType: string;
    paymentMethod: string;
    referenceNumber: string | null;
    paidAt: string;
  }>;
  purchaseTrends: Array<{
    date: string;
    purchaseCount: number;
    totalPurchasedPaisa: number;
    totalPaidPaisa: number;
  }>;
  suppliers: SupplierReportBreakdown[];
}

interface SupplierOption {
  id: number;
  supplierCode: string | null;
  name: string;
}

type ReportTab = 'payables' | 'volume' | 'purchases' | 'payments';

export const SupplierReportsPage: React.FC<{ onNavigate: (path: string) => void }> = ({
  onNavigate,
}) => {
  const [preset, setPreset] = useState<AnalyticsPreset>('this_year');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [purchaseStatus, setPurchaseStatus] = useState<'all' | 'draft' | 'received' | 'cancelled'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive' | 'archived'>('all');
  const [balanceFilter, setBalanceFilter] = useState<'all' | 'has_balance' | 'clear'>('all');

  const [supplierOptions, setSupplierOptions] = useState<SupplierOption[]>([]);
  const [data, setData] = useState<SupplierReportsResponse | null>(null);
  const [activeTab, setActiveTab] = useState<ReportTab>('payables');

  const [loading, setLoading] = useState(true);
  const [exportingType, setExportingType] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ suppliers: SupplierOption[] }>('/api/suppliers?status=all&pageSize=200')
      .then((res) => setSupplierOptions(res.suppliers || []))
      .catch(() => {
        // Non-critical dropdown hydration
      });
  }, []);

  const buildQueryParams = useCallback(() => {
    const qs = new URLSearchParams({ preset });
    if (preset === 'custom') {
      if (start) qs.set('start', start);
      if (end) qs.set('end', end);
    }
    if (supplierId) qs.set('supplierId', supplierId);
    if (purchaseStatus !== 'all') qs.set('purchaseStatus', purchaseStatus);
    if (statusFilter !== 'all') qs.set('status', statusFilter);
    if (balanceFilter !== 'all') qs.set('balanceStatus', balanceFilter);
    return qs;
  }, [preset, start, end, supplierId, purchaseStatus, statusFilter, balanceFilter]);

  const loadReport = useCallback(async () => {
    if (preset === 'custom' && (!start || !end)) return;
    setLoading(true);
    setError(null);
    try {
      const qs = buildQueryParams();
      const res = await apiFetch<SupplierReportsResponse>(
        `/api/suppliers/reports?${qs.toString()}`
      );
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load supplier report');
    } finally {
      setLoading(false);
    }
  }, [preset, start, end, buildQueryParams]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const handleExportCsv = async (
    exportType: 'suppliers' | 'supplier_balances' | 'supplier_purchases' | 'supplier_payments'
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
      setToast(`Exported ${exportType.replace('_', ' ')} CSV with current filters.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to export CSV');
    } finally {
      setExportingType(null);
    }
  };

  const resetFilters = () => {
    setPreset('this_year');
    setStart('');
    setEnd('');
    setSupplierId('');
    setPurchaseStatus('all');
    setStatusFilter('all');
    setBalanceFilter('all');
  };

  const volumeChartItems = useMemo(() => {
    if (!data?.topSuppliersByVolume) return [];
    return data.topSuppliersByVolume.slice(0, 8).map((s) => ({
      label: s.name,
      sublabel: `${s.periodReceivedCount} PO(s) · ${s.periodUnitsPurchased} units`,
      value: s.periodPurchasedPaisa,
    }));
  }, [data]);

  const payablesChartItems = useMemo(() => {
    if (!data?.outstandingPayables) return [];
    return data.outstandingPayables.slice(0, 8).map((s) => ({
      label: s.name,
      sublabel: s.city || s.supplierCode || undefined,
      value: s.outstandingPayablePaisa,
    }));
  }, [data]);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate('/owner/suppliers')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Suppliers Directory
          </button>
          <div>
            <h1 className="font-display text-lg font-bold text-slate-900">
              Supplier Analytics &amp; Payables Report
            </h1>
            <p className="text-xs text-slate-500">
              Purchase volume, vendor payables, stock procurement &amp; settlement ledger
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

      {/* Filters & Exports */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <select
            aria-label="Filter by supplier"
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 focus:border-blue-600 focus:outline-none"
          >
            <option value="">All Suppliers</option>
            {supplierOptions.map((s) => (
              <option key={s.id} value={String(s.id)}>
                {s.supplierCode ? `${s.supplierCode} · ` : ''}
                {s.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by supplier status"
            value={statusFilter}
            onChange={(e) =>
              setStatusFilter(e.target.value as 'all' | 'active' | 'inactive' | 'archived')
            }
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 focus:border-blue-600 focus:outline-none"
          >
            <option value="all">All Supplier Statuses</option>
            <option value="active">Active Only</option>
            <option value="inactive">Inactive</option>
            <option value="archived">Archived</option>
          </select>

          <select
            aria-label="Filter by purchase status"
            value={purchaseStatus}
            onChange={(e) =>
              setPurchaseStatus(e.target.value as 'all' | 'draft' | 'received' | 'cancelled')
            }
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 focus:border-blue-600 focus:outline-none"
          >
            <option value="all">All Purchase Statuses</option>
            <option value="received">Received Only</option>
            <option value="draft">Drafts Only</option>
          </select>

          <select
            aria-label="Filter by payable balance"
            value={balanceFilter}
            onChange={(e) =>
              setBalanceFilter(e.target.value as 'all' | 'has_balance' | 'clear')
            }
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 focus:border-blue-600 focus:outline-none"
          >
            <option value="all">All Payable Balances</option>
            <option value="has_balance">With Payable Due</option>
            <option value="clear">Balance Clear</option>
          </select>

          <button
            type="button"
            onClick={resetFilters}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset Filters
          </button>
        </div>

        <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-slate-500">
            CSV exports apply your active supplier, status, payable, and date filters.
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'suppliers', label: 'Supplier Directory' },
                { id: 'supplier_balances', label: 'Payable Balances' },
                { id: 'supplier_purchases', label: 'Stock Purchases' },
                { id: 'supplier_payments', label: 'Supplier Payments' },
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

      {loading && !data ? (
        <DashboardSkeleton />
      ) : (
        <>
      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Matching Suppliers</div>
          <div className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {data ? data.summary.totalSuppliers : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            {data ? `${data.summary.activeSuppliers} active · ${data.summary.inactiveSuppliers} inactive` : ''}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Period Orders</div>
          <div className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
            {data ? data.summary.periodPurchaseOrdersCount : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            {data ? `${data.summary.periodReceivedCount} received` : ''}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Period Purchased</div>
          <div className="mt-1 font-mono text-lg font-bold text-blue-700 tabular-nums">
            {data ? formatPKR(data.summary.periodTotalPurchasedPaisa) : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">Received PO total</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Period Cash Paid</div>
          <div className="mt-1 font-mono text-lg font-bold text-emerald-700 tabular-nums">
            {data ? formatPKR(data.summary.periodTotalPaidPaisa) : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">Disbursed in period</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Outstanding Payables</div>
          <div className="mt-1 font-mono text-lg font-bold text-amber-700 tabular-nums">
            {data ? formatPKR(data.summary.totalOutstandingPayablesPaisa) : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            {data ? `${data.summary.suppliersWithPayablesCount} vendor(s) due` : ''}
          </div>
        </div>
      </div>

      {/* Horizontal Visual Comparison */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Top Suppliers by Purchase Volume
            </h2>
            <span className="text-xs text-slate-400">Received POs</span>
          </div>
          <HorizontalMetricChart
            items={volumeChartItems}
            barColorClass="bg-blue-700"
            emptyText="No received stock purchases in this period."
          />
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Outstanding Supplier Payables
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('/owner/accounting/payables')}
              className="text-xs font-medium text-blue-700 hover:underline"
            >
              Payables Ledger →
            </button>
          </div>
          <HorizontalMetricChart
            items={payablesChartItems}
            barColorClass="bg-amber-600"
            emptyText="All supplier accounts are settled."
          />
        </div>
      </div>

      {/* Detailed Tabs */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50/70 px-4 py-2.5 flex flex-wrap items-center gap-1.5">
          {(
            [
              {
                id: 'payables',
                label: `Outstanding Payables (${data?.outstandingPayables.length || 0})`,
              },
              {
                id: 'volume',
                label: `Top Suppliers by Volume (${data?.topSuppliersByVolume.length || 0})`,
              },
              {
                id: 'purchases',
                label: `Recent Stock Purchases (${data?.recentPurchases.length || 0})`,
              },
              {
                id: 'payments',
                label: `Payment Settlements (${data?.recentPayments.length || 0})`,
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

        {(activeTab === 'payables' || activeTab === 'volume') && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-5 py-3">Supplier</th>
                  <th className="px-4 py-3">Contact &amp; City</th>
                  <th className="px-4 py-3 text-right">Period POs</th>
                  <th className="px-4 py-3 text-right">Period Units</th>
                  <th className="px-4 py-3 text-right">Period Purchased</th>
                  <th className="px-4 py-3 text-right">Period Cash Paid</th>
                  <th className="px-4 py-3 text-right">Lifetime Payable Due</th>
                  <th className="px-4 py-3">Last Purchase</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(() => {
                  const rows =
                    activeTab === 'payables'
                      ? data?.outstandingPayables || []
                      : data?.topSuppliersByVolume || [];
                  if (rows.length === 0) {
                    return (
                      <tr>
                        <td colSpan={8} className="px-5 py-8 text-center text-slate-500">
                          <Truck className="h-5 w-5 mx-auto mb-1.5 text-slate-300" />
                          No suppliers match this breakdown for the selected filters.
                        </td>
                      </tr>
                    );
                  }
                  return rows.map((s) => (
                    <tr
                      key={s.id}
                      onClick={() => onNavigate(`/owner/suppliers/${s.id}`)}
                      className="hover:bg-slate-50 cursor-pointer"
                    >
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] text-slate-500">
                            {s.supplierCode || `#${s.id}`}
                          </span>
                          <span className="font-medium text-slate-900">{s.name}</span>
                        </div>
                        {s.contactPerson && (
                          <div className="text-[11px] text-slate-400">Attn: {s.contactPerson}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        <div className="font-mono">{s.phone || '—'}</div>
                        <div className="text-slate-400">{s.city || '—'}</div>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {s.periodReceivedCount}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {s.periodUnitsPurchased.toLocaleString('en-PK')}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900 tabular-nums">
                        {formatPKR(s.periodPurchasedPaisa)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-emerald-700 tabular-nums">
                        {formatPKR(s.periodCashPaidPaisa)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        <span
                          className={
                            s.outstandingPayablePaisa > 0
                              ? 'text-amber-700 font-semibold'
                              : 'text-slate-600'
                          }
                        >
                          {formatPKR(s.outstandingPayablePaisa)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">
                        {formatDateKarachi(s.lastPurchaseDate)}
                      </td>
                    </tr>
                  ));
                })()}
              </tbody>
            </table>
          </div>
        )}

        {activeTab === 'purchases' && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-5 py-3">Purchase #</th>
                  <th className="px-4 py-3">Supplier</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Units</th>
                  <th className="px-4 py-3 text-right">Total</th>
                  <th className="px-4 py-3 text-right">Paid</th>
                  <th className="px-4 py-3 text-right">Remaining</th>
                  <th className="px-5 py-3">Purchase Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data?.recentPurchases || []).length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-5 py-8 text-center text-slate-500">
                      No stock purchases recorded in this period.
                    </td>
                  </tr>
                ) : (
                  (data?.recentPurchases || []).map((p) => (
                    <tr
                      key={p.id}
                      onClick={() => onNavigate(`/owner/purchases/${p.id}`)}
                      className="hover:bg-slate-50 cursor-pointer"
                    >
                      <td className="px-5 py-3 font-mono text-xs font-semibold text-blue-700">
                        {p.purchaseNumber}
                      </td>
                      <td className="px-4 py-3 text-slate-900 font-medium">
                        {p.supplierName || '—'}
                      </td>
                      <td className="px-4 py-3 text-xs capitalize text-slate-600">
                        {p.purchaseStatus} · {p.paymentStatus}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {p.unitCount}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {formatPKR(p.totalAmountPaisa)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-emerald-700 tabular-nums">
                        {formatPKR(p.paidAmountPaisa)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        <span
                          className={
                            p.remainingBalancePaisa > 0
                              ? 'text-amber-700 font-semibold'
                              : 'text-slate-600'
                          }
                        >
                          {formatPKR(p.remainingBalancePaisa)}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-xs text-slate-500 whitespace-nowrap">
                        {formatDateKarachi(p.purchaseDate)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {activeTab === 'payments' && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-5 py-3">Payment #</th>
                  <th className="px-4 py-3">Supplier</th>
                  <th className="px-4 py-3">Purchase #</th>
                  <th className="px-4 py-3">Method &amp; Ref</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                  <th className="px-5 py-3">Paid At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data?.recentPayments || []).length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-5 py-8 text-center text-slate-500">
                      No supplier payments recorded in this period.
                    </td>
                  </tr>
                ) : (
                  (data?.recentPayments || []).map((pay) => (
                    <tr key={pay.id} className="hover:bg-slate-50">
                      <td className="px-5 py-3 font-mono text-xs font-semibold text-slate-800">
                        {pay.paymentNumber}
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-900">
                        {pay.supplierId ? (
                          <button
                            type="button"
                            onClick={() => onNavigate(`/owner/suppliers/${pay.supplierId}`)}
                            className="hover:underline text-left"
                          >
                            {pay.supplierName || '—'}
                          </button>
                        ) : (
                          pay.supplierName || '—'
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => onNavigate(`/owner/purchases/${pay.purchaseId}`)}
                          className="font-mono text-xs text-blue-700 hover:underline"
                        >
                          {pay.purchaseNumber}
                        </button>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600 capitalize">
                        {pay.paymentMethod.replace('_', ' ')}
                        {pay.referenceNumber ? ` (${pay.referenceNumber})` : ''}
                      </td>
                      <td className="px-4 py-3 text-xs capitalize text-slate-600">
                        {pay.entryType}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono font-semibold tabular-nums ${
                          pay.entryType === 'reversal' ? 'text-rose-700' : 'text-emerald-700'
                        }`}
                      >
                        {pay.entryType === 'reversal' ? '-' : ''}
                        {formatPKR(pay.amountPaisa)}
                      </td>
                      <td className="px-5 py-3 text-xs text-slate-500 whitespace-nowrap">
                        {formatDateTimeKarachi(pay.paidAt)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
        </>
      )}
    </div>
  );
};
