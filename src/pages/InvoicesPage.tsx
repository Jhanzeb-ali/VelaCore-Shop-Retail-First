import React, { useEffect, useState } from 'react';
import { Download, Eye, FileText, Printer, QrCode, Search } from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { TableRowsSkeleton } from '../components/Loaders.tsx';
import { BarcodeScannerModal } from '../components/BarcodeScannerModal.tsx';
import { extractLookupCodeFromQr } from '../shared/qr.ts';

interface InvoiceRow {
  id: number;
  invoiceNumber: string;
  orderId: number;
  orderNumber: string;
  sellerId: number;
  sellerName: string;
  customerId: number;
  customerName: string;
  customerPhone: string | null;
  invoiceStatus: 'issued' | 'void';
  grandTotalPaisa: number;
  paidAtIssuancePaisa: number;
  balanceAtIssuancePaisa: number;
  paymentStatusAtIssuance: string;
  currentPaymentStatus: string;
  currentPaidAmountPaisa: number;
  currentOrderStatus: string;
  paperSizeSnapshot: '58mm' | '80mm' | 'A4';
  reprintCount: number;
  issuedAt: string;
}

interface InvoiceListResponse {
  invoices: InvoiceRow[];
  summary: {
    totalInvoices: number;
    issuedCount: number;
    voidCount: number;
    totalInvoicedPaisa: number;
    unpaidOrPartialCount: number;
  };
  pagination: {
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  };
}

interface SellerOption {
  id: number;
  fullName: string;
}

export const InvoicesPage: React.FC<{
  onNavigate: (path: string) => void;
  initialQuery?: string;
}> = ({ onNavigate, initialQuery = '' }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';

  const [preset, setPreset] = useState('last30days');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [search, setSearch] = useState(initialQuery);
  const [paymentStatus, setPaymentStatus] = useState<'all' | 'paid' | 'partial' | 'unpaid'>('all');
  const [invoiceStatus, setInvoiceStatus] = useState<'all' | 'issued' | 'void'>('all');
  const [sellerId, setSellerId] = useState<string>('all');
  const [page, setPage] = useState(1);

  const [sellers, setSellers] = useState<SellerOption[]>([]);
  const [data, setData] = useState<InvoiceListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [showQrScanner, setShowQrScanner] = useState(false);

  useEffect(() => {
    if (isOwner) {
      apiFetch<{ sellers: SellerOption[] }>('/api/sellers')
        .then((res) => setSellers(res.sellers || []))
        .catch(() => {});
    }
  }, [isOwner]);

  const loadInvoices = async (overrideQuery?: string, overridePage?: number) => {
    setLoading(true);
    setError(null);
    try {
      const effectiveSearch = overrideQuery !== undefined ? overrideQuery : search;
      const effectivePage = overridePage !== undefined ? overridePage : page;
      const qs = new URLSearchParams({
        preset,
        paymentStatus,
        invoiceStatus,
        page: String(effectivePage),
        pageSize: '25',
      });
      if (effectiveSearch.trim()) qs.set('q', effectiveSearch.trim());
      if (isOwner && sellerId !== 'all') qs.set('sellerId', sellerId);
      if (preset === 'custom' && startDate && endDate) {
        qs.set('start', startDate);
        qs.set('end', endDate);
      }
      const res = await apiFetch<InvoiceListResponse>(`/api/invoices?${qs.toString()}`);
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load invoices');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadInvoices();
  }, [preset, startDate, endDate, paymentStatus, invoiceStatus, sellerId, page]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    loadInvoices();
  };

  const handleQuickDownloadPdf = async (inv: InvoiceRow) => {
    setDownloadingId(inv.id);
    try {
      await apiDownload(
        `/api/invoices/${inv.id}/pdf?paperSize=${encodeURIComponent(inv.paperSizeSnapshot || 'A4')}`,
        `VelaCore-Invoice-${inv.invoiceNumber}-${inv.paperSizeSnapshot || 'A4'}.pdf`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'PDF download failed');
    } finally {
      setDownloadingId(null);
    }
  };

  const invoices = data?.invoices || [];
  const summary = data?.summary;
  const pagination = data?.pagination;

  return (
    <div className="space-y-5">
      {/* Top Action & Title Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900">
            {isOwner ? 'Shop Invoices & Print Archive' : 'Branch Issued Invoices'}
          </h2>
          <p className="text-xs text-slate-500">
            Immutable sale snapshots with thermal (58mm/80mm) & A4 PDF printing.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() =>
              onNavigate(isOwner ? '/owner/payment-receipts' : '/seller/payment-receipts')
            }
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Payment Receipts
          </button>
        </div>
      </div>

      {/* Summary Cards */}
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Matching Invoices</div>
            <div className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums">
              {summary.totalInvoices}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              {summary.issuedCount} issued · {summary.voidCount} void
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Issued Invoiced Total</div>
            <div className="mt-1 font-mono text-lg font-semibold text-blue-700 tabular-nums">
              {formatPKR(summary.totalInvoicedPaisa)}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Open Balance Invoices</div>
            <div className="mt-1 font-mono text-lg font-semibold text-amber-700 tabular-nums">
              {summary.unpaidOrPartialCount}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Cancelled / Void</div>
            <div className="mt-1 font-mono text-lg font-semibold text-rose-700 tabular-nums">
              {summary.voidCount}
            </div>
          </div>
        </div>
      )}

      {/* Filter Bar */}
      <form
        onSubmit={handleSearchSubmit}
        className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-end gap-3"
      >
        <div className="flex-1 min-w-[240px]">
          <label className="block text-xs font-medium text-slate-600 mb-1">
            Search Invoice, Order or Customer
          </label>
          <div className="flex gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="INV-..., VEL-..., customer or phone..."
                className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => setShowQrScanner(true)}
              title="Scan invoice or receipt QR code"
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
            >
              <QrCode className="h-3.5 w-3.5 shrink-0" />
              <span>Scan QR</span>
            </button>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">Date Range</label>
          <select
            value={preset}
            onChange={(e) => {
              setPreset(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="today">Today (PKT)</option>
            <option value="last7days">Last 7 Days</option>
            <option value="last30days">Last 30 Days</option>
            <option value="all">All Time</option>
            <option value="custom">Custom Range</option>
          </select>
        </div>

        {preset === 'custom' && (
          <>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Start</label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">End</label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>
          </>
        )}

        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">Payment Status</label>
          <select
            value={paymentStatus}
            onChange={(e) => {
              setPaymentStatus(e.target.value as 'all' | 'paid' | 'partial' | 'unpaid');
              setPage(1);
            }}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="all">All Payments</option>
            <option value="paid">Paid</option>
            <option value="partial">Partial</option>
            <option value="unpaid">Unpaid</option>
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">Invoice Status</label>
          <select
            value={invoiceStatus}
            onChange={(e) => {
              setInvoiceStatus(e.target.value as 'all' | 'issued' | 'void');
              setPage(1);
            }}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="all">All Statuses</option>
            <option value="issued">Issued</option>
            <option value="void">Void / Cancelled</option>
          </select>
        </div>

        {isOwner && (
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Shopkeeper</label>
            <select
              value={sellerId}
              onChange={(e) => {
                setSellerId(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="all">All Shopkeepers</option>
              {sellers.map((s) => (
                <option key={s.id} value={String(s.id)}>
                  {s.fullName}
                </option>
              ))}
            </select>
          </div>
        )}

        <button
          type="submit"
          className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
        >
          Apply
        </button>
      </form>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}

      {/* Invoices Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        {loading ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <tbody className="divide-y divide-slate-100">
                <TableRowsSkeleton columns={6} rows={6} />
              </tbody>
            </table>
          </div>
        ) : invoices.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <FileText className="h-8 w-8 text-slate-300 mx-auto" />
            <div className="text-sm font-medium text-slate-700">No invoices found</div>
            <div className="text-xs text-slate-500">
              Adjust your filters or complete a POS sale to issue a new invoice.
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">Invoice #</th>
                  <th className="px-4 py-3">Issued (PKT)</th>
                  <th className="px-4 py-3">Customer</th>
                  <th className="px-4 py-3">Shopkeeper</th>
                  <th className="px-4 py-3 text-right">Invoiced Total</th>
                  <th className="px-4 py-3">Payment</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Reprints</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invoices.map((inv) => {
                  const previewPath = isOwner
                    ? `/owner/invoices/${inv.id}`
                    : `/seller/invoices/${inv.id}`;
                  const orderPath = isOwner
                    ? `/owner/orders/${inv.orderId}`
                    : `/seller/orders/${inv.orderId}`;
                  return (
                    <tr key={inv.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => onNavigate(previewPath)}
                          className="font-mono text-xs font-semibold text-blue-700 hover:underline"
                        >
                          {inv.invoiceNumber}
                        </button>
                        <div className="text-[11px] font-mono text-slate-500">
                          {inv.orderNumber}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600 whitespace-nowrap">
                        {formatDateTimeKarachi(inv.issuedAt)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{inv.customerName}</div>
                        {inv.customerPhone && (
                          <div className="text-xs font-mono text-slate-500">{inv.customerPhone}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700">{inv.sellerName}</td>
                      <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                        {formatPKR(inv.grandTotalPaisa)}
                      </td>
                      <td className="px-4 py-3 text-xs capitalize font-medium text-slate-700">
                        {inv.currentPaymentStatus}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block rounded px-2 py-0.5 text-[11px] font-semibold uppercase ${
                            inv.invoiceStatus === 'void'
                              ? 'bg-rose-50 text-rose-700 border border-rose-200'
                              : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          }`}
                        >
                          {inv.invoiceStatus}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs text-slate-600 tabular-nums">
                        {inv.reprintCount}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => onNavigate(previewPath)}
                            title="Preview & Print Invoice"
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                          >
                            <Printer className="h-3.5 w-3.5" />
                            Preview
                          </button>
                          <button
                            type="button"
                            disabled={downloadingId === inv.id}
                            onClick={() => handleQuickDownloadPdf(inv)}
                            title="Download PDF"
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                          >
                            <Download className="h-3.5 w-3.5" />
                            PDF
                          </button>
                          <button
                            type="button"
                            onClick={() => onNavigate(orderPath)}
                            title="Open Order Detail"
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600 hover:bg-slate-100"
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {pagination && pagination.totalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span>
              Page {pagination.page} of {pagination.totalPages} ({pagination.total} invoices)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="rounded border border-slate-300 px-3 py-1 disabled:opacity-50"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={page >= pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="rounded border border-slate-300 px-3 py-1 disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      <BarcodeScannerModal
        open={showQrScanner}
        onClose={() => setShowQrScanner(false)}
        title="Scan Invoice / Receipt QR"
        defaultContinuous={false}
        showModeToggle={false}
        hideSessionCount
        doneLabel="Close"
        inputPlaceholder="Scan or type invoice # / receipt # / order #..."
        helperText="Point your camera at the QR code printed on any VelaCore invoice or payment receipt to open it immediately."
        onSearchFallback={(raw) => {
          const { code } = extractLookupCodeFromQr(raw);
          setSearch(code);
          setPage(1);
          void loadInvoices(code, 1);
        }}
        onScanCode={async (rawCode) => {
          const { code, kind } = extractLookupCodeFromQr(rawCode);
          if (!code) {
            return { status: 'error', code: rawCode, detail: 'Empty QR code payload.' };
          }
          const lower = code.toLowerCase();

          const tryFindReceipt = async () => {
            const receiptRes = await apiFetch<{
              receipts: Array<{
                id: number;
                receiptNumber: string;
                invoiceNumberSnapshot: string;
                orderNumberSnapshot: string;
                customerNameSnapshot: string;
                amountReceivedPaisa: number;
              }>;
            }>(`/api/payment-receipts?pageSize=20&q=${encodeURIComponent(code)}`);
            const exactReceipt =
              receiptRes.receipts.find(
                (r) => r.receiptNumber.toLowerCase() === lower
              ) || (receiptRes.receipts.length === 1 ? receiptRes.receipts[0] : null);
            return { exactReceipt, count: receiptRes.receipts.length };
          };

          if (kind === 'receipt') {
            const { exactReceipt } = await tryFindReceipt();
            if (exactReceipt) {
              const targetPath = isOwner
                ? `/owner/payment-receipts/${exactReceipt.id}`
                : `/seller/payment-receipts/${exactReceipt.id}`;
              window.setTimeout(() => onNavigate(targetPath), 220);
              return {
                status: 'added',
                code,
                productName: `${exactReceipt.receiptNumber} · ${exactReceipt.invoiceNumberSnapshot}`,
                detail: `Opening payment receipt for ${exactReceipt.customerNameSnapshot}`,
                priceLabel: formatPKR(exactReceipt.amountReceivedPaisa),
              };
            }
          }

          const params = new URLSearchParams({
            preset: 'custom',
            start: '2020-01-01',
            end: '2099-12-31',
            paymentStatus: 'all',
            invoiceStatus: 'all',
            page: '1',
            pageSize: '20',
            q: code,
          });
          const res = await apiFetch<InvoiceListResponse>(`/api/invoices?${params.toString()}`);
          const exact =
            res.invoices.find(
              (inv) =>
                inv.invoiceNumber.toLowerCase() === lower ||
                inv.orderNumber.toLowerCase() === lower
            ) || (res.invoices.length === 1 ? res.invoices[0] : null);
          if (exact) {
            const targetPath = isOwner
              ? `/owner/invoices/${exact.id}`
              : `/seller/invoices/${exact.id}`;
            window.setTimeout(() => onNavigate(targetPath), 220);
            return {
              status: 'added',
              code,
              productName: `${exact.invoiceNumber} · ${exact.orderNumber}`,
              detail: `Opening invoice for ${exact.customerName}`,
              priceLabel: formatPKR(exact.grandTotalPaisa),
            };
          }
          if (res.invoices.length > 1) {
            setSearch(code);
            setPage(1);
            setData(res);
            setShowQrScanner(false);
            return {
              status: 'added',
              code,
              productName: `${res.invoices.length} invoices found`,
              detail: `Filtered list by "${code}"`,
            };
          }

          if (kind !== 'receipt') {
            const { exactReceipt } = await tryFindReceipt();
            if (exactReceipt) {
              const targetPath = isOwner
                ? `/owner/payment-receipts/${exactReceipt.id}`
                : `/seller/payment-receipts/${exactReceipt.id}`;
              window.setTimeout(() => onNavigate(targetPath), 220);
              return {
                status: 'added',
                code,
                productName: `${exactReceipt.receiptNumber} · ${exactReceipt.invoiceNumberSnapshot}`,
                detail: `Opening payment receipt for ${exactReceipt.customerNameSnapshot}`,
                priceLabel: formatPKR(exactReceipt.amountReceivedPaisa),
              };
            }
          }

          return {
            status: 'not_found',
            code,
            detail: 'No invoice or receipt found matching that QR code in your accessible shop(s).',
          };
        }}
      />
    </div>
  );
};
