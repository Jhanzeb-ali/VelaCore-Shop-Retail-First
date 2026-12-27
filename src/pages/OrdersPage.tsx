import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Loader2, QrCode, Search } from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import { extractLookupCodeFromQr } from '../shared/qr.ts';
import type { UdharChargeCalculation } from '../shared/udhar.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { TableRowsSkeleton } from '../components/Loaders.tsx';
import { BarcodeScannerModal } from '../components/BarcodeScannerModal.tsx';

interface OrderRow {
  id: number;
  orderNumber: string;
  invoiceNumber: string;
  customerName: string;
  customerPhone: string | null;
  customerCnic?: string | null;
  sellerId: number;
  sellerName: string;
  grandTotalPaisa: number;
  returnedAmountPaisa: number;
  netAmountPaisa: number;
  paidAmountPaisa: number;
  remainingBalancePaisa: number;
  paymentStatus: string;
  paymentMethodSummary: string | null;
  returnStatus: string;
  orderStatus: 'completed' | 'cancelled';
  createdAt: string;
  udhar?: UdharChargeCalculation;
}

interface OrdersSummary {
  totalOrders: number;
  activeCount: number;
  cancelledCount: number;
  grossTotalPaisa: number;
  netTotalPaisa: number;
  collectedTotalPaisa: number;
  outstandingTotalPaisa: number;
  overdueCount?: number;
  totalLateFeesDuePaisa?: number;
}

interface SellerOption {
  id: number;
  fullName: string;
}

export const OrdersPage: React.FC<{
  onNavigate: (path: string) => void;
  initialQuery?: string;
}> = ({ onNavigate, initialQuery = '' }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';

  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [summary, setSummary] = useState<OrdersSummary | null>(null);
  const [sellers, setSellers] = useState<SellerOption[]>([]);
  const [preset, setPreset] = useState('last30days');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [search, setSearch] = useState(initialQuery);
  const [paymentStatus, setPaymentStatus] = useState('all');
  const [returnStatus, setReturnStatus] = useState('all');
  const [orderStatus, setOrderStatus] = useState('all');
  const [sellerId, setSellerId] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadOrders = async (targetPage = page) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        preset,
        page: String(targetPage),
        pageSize: '30',
      });
      if (preset === 'custom' && customStart && customEnd) {
        params.set('start', customStart);
        params.set('end', customEnd);
      }
      if (search.trim()) params.set('q', search.trim());
      if (paymentStatus !== 'all') params.set('paymentStatus', paymentStatus);
      if (returnStatus !== 'all') params.set('returnStatus', returnStatus);
      if (orderStatus !== 'all') params.set('orderStatus', orderStatus);
      if (isOwner && sellerId) params.set('sellerId', sellerId);

      const res = await apiFetch<{
        orders: OrderRow[];
        summary: OrdersSummary;
        pagination: { page: number; totalPages: number };
      }>(`/api/orders?${params.toString()}`);
      setOrders(res.orders);
      setSummary(res.summary);
      setTotalPages(res.pagination?.totalPages || 1);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load orders');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOwner) {
      apiFetch<{ sellers: SellerOption[] }>('/api/sellers')
        .then((r) => setSellers(r.sellers))
        .catch(() => {});
    }
  }, [isOwner]);

  useEffect(() => {
    if (preset === 'custom' && (!customStart || !customEnd)) return;
    setPage(1);
    loadOrders(1);
  }, [preset, customStart, customEnd, paymentStatus, returnStatus, orderStatus, sellerId]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    loadOrders(1);
  };

  return (
    <div className="space-y-4">
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Completed Sales</div>
            <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900">
              {summary.activeCount}
              {summary.cancelledCount > 0 && (
                <span className="text-xs font-normal text-slate-400">
                  {' '}
                  ({summary.cancelledCount} cancelled)
                </span>
              )}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Net Sales Value</div>
            <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-blue-700">
              {formatPKR(summary.netTotalPaisa)}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Collected Payments</div>
            <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-emerald-700">
              {formatPKR(summary.collectedTotalPaisa)}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Outstanding Receivables</div>
            <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-amber-700">
              {formatPKR(summary.outstandingTotalPaisa)}
            </div>
            {(summary.totalLateFeesDuePaisa ?? 0) > 0 && (
              <div className="text-[11px] font-mono text-rose-700 mt-0.5">
                +{formatPKR(summary.totalLateFeesDuePaisa || 0)} late fees ({summary.overdueCount || 0}{' '}
                overdue)
              </div>
            )}
          </div>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {[
              { id: 'today', label: 'Today' },
              { id: 'yesterday', label: 'Yesterday' },
              { id: 'last7days', label: 'Last 7 Days' },
              { id: 'this_month', label: 'This Month' },
              { id: 'previous_month', label: 'Prev Month' },
              { id: 'custom', label: 'Custom' },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPreset(p.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  preset === p.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {isOwner && (
            <button
              type="button"
              disabled={exportingCsv}
              onClick={async () => {
                setExportingCsv(true);
                try {
                  await apiDownload('/api/exports/orders', 'velacore-orders.csv');
                } catch (err: unknown) {
                  setError(err instanceof Error ? err.message : 'Failed to export orders CSV');
                } finally {
                  setExportingCsv(false);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {exportingCsv ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
                  Exporting...
                </>
              ) : (
                <>
                  <Download className="h-3.5 w-3.5" />
                  Export CSV
                </>
              )}
            </button>
          )}
        </div>

        {preset === 'custom' && (
          <div className="flex flex-wrap items-center gap-3 pt-1">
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

        <form
          onSubmit={handleSearchSubmit}
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3"
        >
          <div className="relative lg:col-span-2 flex gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search order #, invoice #, customer, phone, CNIC, or product..."
                className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-xs focus:border-blue-600 focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => setShowQrScanner(true)}
              title="Scan receipt or invoice QR code"
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
            >
              <QrCode className="h-3.5 w-3.5 shrink-0" />
              <span>Scan QR</span>
            </button>
          </div>

          <select
            value={paymentStatus}
            onChange={(e) => setPaymentStatus(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          >
            <option value="all">All Payment Statuses</option>
            <option value="paid">Paid</option>
            <option value="partial">Partially Paid</option>
            <option value="unpaid">Unpaid</option>
          </select>

          <select
            value={returnStatus}
            onChange={(e) => setReturnStatus(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          >
            <option value="all">All Return Statuses</option>
            <option value="none">No Returns</option>
            <option value="partial">Partial Return</option>
            <option value="full">Full Return</option>
          </select>

          <select
            value={orderStatus}
            onChange={(e) => setOrderStatus(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          >
            <option value="all">All Order Statuses</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
          </select>

          {isOwner ? (
            <select
              value={sellerId}
              onChange={(e) => setSellerId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
            >
              <option value="">All Shopkeepers</option>
              {sellers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.fullName}
                </option>
              ))}
            </select>
          ) : (
            <button
              type="submit"
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              Search Orders
            </button>
          )}
        </form>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Order / Invoice</th>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">Shopkeeper</th>
                <th className="px-4 py-3">Date (PKT)</th>
                <th className="px-4 py-3 text-right">Total</th>
                <th className="px-4 py-3 text-right">Paid</th>
                <th className="px-4 py-3 text-right">Balance</th>
                <th className="px-5 py-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <TableRowsSkeleton columns={8} rows={6} />
              ) : orders.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-5 py-10 text-center text-slate-500">
                    No orders match the selected filters.
                  </td>
                </tr>
              ) : (
                orders.map((o) => {
                  const isCancelled = o.orderStatus === 'cancelled';
                  return (
                    <tr
                      key={o.id}
                      onClick={() =>
                        onNavigate(isOwner ? `/owner/orders/${o.id}` : `/seller/orders/${o.id}`)
                      }
                      className={`hover:bg-slate-50 cursor-pointer ${
                        isCancelled ? 'opacity-65 bg-slate-50/60' : ''
                      }`}
                    >
                      <td className="px-5 py-3">
                        <div className="font-mono text-xs font-semibold text-blue-700">
                          {o.orderNumber}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {o.invoiceNumber}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="text-slate-900">{o.customerName}</div>
                        {(o.customerPhone || o.customerCnic) && (
                          <div className="text-xs font-mono text-slate-500">
                            {[o.customerPhone, o.customerCnic].filter(Boolean).join(' · ')}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-slate-600">{o.sellerName}</td>
                      <td className="px-4 py-3 text-xs font-mono text-slate-500 tabular-nums">
                        {formatDateTimeKarachi(o.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {formatPKR(o.grandTotalPaisa)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-700">
                        {formatPKR(o.paidAmountPaisa)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                        {isCancelled ? (
                          '—'
                        ) : (
                          <>
                            <div>{formatPKR(o.remainingBalancePaisa)}</div>
                            {(o.udhar?.outstandingLateFeePaisa ?? 0) > 0 && (
                              <div className="text-[11px] text-rose-700">
                                +{formatPKR(o.udhar!.outstandingLateFeePaisa)} fee
                              </div>
                            )}
                          </>
                        )}
                      </td>
                      <td className="px-5 py-3 text-xs">
                        {isCancelled ? (
                          <span className="text-rose-700 font-semibold">CANCELLED</span>
                        ) : (
                          <div className="space-y-0.5">
                            <div>
                              <span
                                className={
                                  o.paymentStatus === 'paid'
                                    ? 'text-emerald-700 font-medium'
                                    : o.paymentStatus === 'partial'
                                    ? 'text-amber-700 font-medium'
                                    : 'text-rose-700 font-medium'
                                }
                              >
                                {o.paymentStatus.toUpperCase()}
                              </span>
                              {o.returnStatus !== 'none' && (
                                <span className="text-slate-500"> · {o.returnStatus} return</span>
                              )}
                            </div>
                            {o.udhar?.isUdhar && (
                              <div
                                className={`text-[10px] font-mono ${
                                  o.udhar.isOverdue ? 'text-rose-700 font-semibold' : 'text-slate-500'
                                }`}
                              >
                                {o.udhar.isOverdue
                                  ? `Overdue ${o.udhar.overdueDays}d (${o.udhar.overduePeriods} ${o.udhar.chargeFrequency})`
                                  : `Grace ${o.udhar.graceRemainingDays}d left`}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {totalPages > 1 && (
          <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span className="font-mono">
              Page {page} of {totalPages}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => {
                  const next = page - 1;
                  setPage(next);
                  loadOrders(next);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Prev
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => {
                  const next = page + 1;
                  setPage(next);
                  loadOrders(next);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 disabled:opacity-40"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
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
        inputPlaceholder="Scan or type invoice # / order #..."
        helperText="Point your camera at the QR code printed on any VelaCore invoice or receipt to open the order immediately."
        onSearchFallback={(raw) => {
          const { code } = extractLookupCodeFromQr(raw);
          setSearch(code);
          setPage(1);
          void loadOrders(1);
        }}
        onScanCode={async (rawCode) => {
          const { code } = extractLookupCodeFromQr(rawCode);
          if (!code) {
            return { status: 'error', code: rawCode, detail: 'Empty QR code payload.' };
          }
          const params = new URLSearchParams({
            preset: 'custom',
            start: '2020-01-01',
            end: '2099-12-31',
            page: '1',
            pageSize: '20',
            q: code,
          });
          const res = await apiFetch<{ orders: OrderRow[] }>(`/api/orders?${params.toString()}`);
          const exact =
            res.orders.find(
              (o) =>
                o.invoiceNumber.toLowerCase() === code.toLowerCase() ||
                o.orderNumber.toLowerCase() === code.toLowerCase()
            ) || (res.orders.length === 1 ? res.orders[0] : null);
          if (exact) {
            const targetPath = isOwner ? `/owner/orders/${exact.id}` : `/seller/orders/${exact.id}`;
            window.setTimeout(() => onNavigate(targetPath), 220);
            return {
              status: 'added',
              code,
              productName: `${exact.invoiceNumber} · ${exact.orderNumber}`,
              detail: `Opening order for ${exact.customerName}`,
              priceLabel: formatPKR(exact.grandTotalPaisa),
            };
          }
          if (res.orders.length > 1) {
            setSearch(code);
            setOrders(res.orders);
            setTotalPages(1);
            setShowQrScanner(false);
            return {
              status: 'added',
              code,
              productName: `${res.orders.length} orders found`,
              detail: `Filtered list by "${code}"`,
            };
          }
          return {
            status: 'not_found',
            code,
            detail: 'No order found matching that QR code in your accessible shop(s).',
          };
        }}
      />
    </div>
  );
};
