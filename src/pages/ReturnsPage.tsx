import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Loader2,
  QrCode,
  RotateCcw,
  Search,
} from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi, formatPKR, makeIdempotencyKey } from '../lib/format.ts';
import { extractLookupCodeFromQr } from '../shared/qr.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { SkeletonBlock, TableRowsSkeleton } from '../components/Loaders.tsx';
import { BarcodeScannerModal } from '../components/BarcodeScannerModal.tsx';
import {
  REFUND_METHOD_LABELS,
  REFUND_METHODS,
  REFUND_STATUS_LABELS,
  RETURN_DISPOSITION_LABELS,
  RETURN_DISPOSITIONS,
  RETURN_REASONS,
  allocateProportionalPaisa,
  compareQty,
  formatQty,
  parseQuantityStrict,
  type RefundMethod,
  type ReturnDisposition,
} from '../shared/catalog.ts';

interface LookupOrderItemBatchAllocation {
  id: number;
  batchId: number;
  batchNumberSnapshot: string;
  expiryDateSnapshot: string | null;
  quantityAllocated: number;
  returnedQuantity: number;
  remainingQty: number;
  isExpired: boolean;
}

interface LookupOrderItem {
  id: number;
  productId: number;
  productNameSnapshot: string;
  skuSnapshot: string;
  unitSnapshot: string;
  quantity: number;
  unitSellingPricePaisa: number;
  allocatedDiscountPaisa: number;
  netLineTotalPaisa: number;
  returnedQty: number;
  remainingQty: number;
  previouslyRefundedPaisa: number;
  remainingRefundablePaisa: number;
  batchAllocations?: LookupOrderItemBatchAllocation[];
  hasExpiredBatch?: boolean;
}

interface LookupOrder {
  id: number;
  orderNumber: string;
  invoiceNumber: string;
  customerId: number;
  customerName: string;
  customerPhone: string | null;
  sellerName: string;
  grandTotalPaisa: number;
  paidAmountPaisa: number;
  returnedAmountPaisa: number;
  netAmountPaisa: number;
  paymentStatus: string;
  returnStatus: string;
  hasReturnableItems?: boolean;
  createdAt: string;
  items: LookupOrderItem[];
  returns: Array<{
    id: number;
    returnNumber: string;
    reason: string;
    refundMethod: string;
    refundStatus: string;
    totalRefundPaisa: number;
    refundedAmountPaisa: number;
    remainingRefundablePaisa: number;
    sellerName: string;
    createdAt: string;
  }>;
}

interface ReturnListRow {
  id: number;
  returnNumber: string;
  orderId: number;
  orderNumber: string;
  invoiceNumber: string;
  sellerId: number;
  sellerName: string;
  customerName: string;
  customerPhone: string | null;
  reason: string;
  reasonNote: string | null;
  refundMethod: string;
  refundStatus: 'pending' | 'partial' | 'refunded';
  totalRefundPaisa: number;
  refundedAmountPaisa: number;
  remainingRefundablePaisa: number;
  flaggedForReview: boolean;
  flagReason: string | null;
  createdAt: string;
}

interface ReturnsDashboardSummary {
  todayReturnCount: number;
  todayReturnValuePaisa: number;
  pendingRefundCount: number;
  pendingRefundAmountPaisa: number;
  partialRefundCount: number;
  partialRemainingPaisa: number;
  outstandingRefundAmountPaisa: number;
  flaggedCount: number;
  totalReturnsCount: number;
  totalReturnValuePaisa: number;
  totalRefundedPaisa: number;
}

interface ReturnsListResponse {
  returns: ReturnListRow[];
  summary: {
    totalReturns: number;
    totalValuePaisa: number;
    totalRefundedPaisa: number;
    outstandingRefundPaisa: number;
    pendingCount: number;
    partialCount: number;
    refundedCount: number;
    flaggedCount: number;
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

const DATE_PRESETS = [
  { value: 'all', label: 'All Dates' },
  { value: 'today', label: 'Today' },
  { value: 'last7days', label: 'Last 7 Days' },
  { value: 'last30days', label: 'Last 30 Days' },
  { value: 'current_month', label: 'Current Month' },
  { value: 'previous_month', label: 'Previous Month' },
] as const;

export const ReturnsPage: React.FC<{
  onNavigate: (path: string) => void;
  initialQuery?: string;
  initialFlaggedOnly?: boolean;
}> = ({ onNavigate, initialQuery = '', initialFlaggedOnly = false }) => {
  const { user, settings } = useAuth();
  const isOwner = user?.role === 'owner';
  const basePath = isOwner ? '/owner' : '/seller';

  const allowedRefundMethods = useMemo(() => {
    const configured = settings?.supportedRefundMethods;
    if (!configured?.length) return [...REFUND_METHODS];
    const valid = REFUND_METHODS.filter((m) => configured.includes(m));
    return valid.length > 0 ? valid : [...REFUND_METHODS];
  }, [settings?.supportedRefundMethods]);

  // Dashboard summary
  const [dashSummary, setDashSummary] = useState<ReturnsDashboardSummary | null>(null);

  // Lookup & Return Builder State
  const [lookupQuery, setLookupQuery] = useState(initialQuery);
  const [lookupResults, setLookupResults] = useState<LookupOrder[]>([]);
  const [selectedOrder, setSelectedOrder] = useState<LookupOrder | null>(null);
  const [searching, setSearching] = useState(false);
  const [returnQuantities, setReturnQuantities] = useState<Record<number, number>>({});
  const [returnQtyInputs, setReturnQtyInputs] = useState<Record<number, string>>({});
  const [dispositions, setDispositions] = useState<Record<number, ReturnDisposition>>({});
  const [reason, setReason] = useState<string>(RETURN_REASONS[0]);
  const [reasonNote, setReasonNote] = useState('');
  const [notes, setNotes] = useState('');
  const [refundMode, setRefundMode] = useState<'pending' | 'now'>('pending');
  const [initialRefundMethod, setInitialRefundMethod] = useState<RefundMethod>('cash');
  const [initialRefundAmountPkr, setInitialRefundAmountPkr] = useState('');
  const [initialRefundRef, setInitialRefundRef] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(() => makeIdempotencyKey('ret'));
  const [submitting, setSubmitting] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successReturn, setSuccessReturn] = useState<{
    id: number;
    returnNumber: string;
    refundStatus: string;
  } | null>(null);

  // History & Filters State
  const [returnsData, setReturnsData] = useState<ReturnsListResponse | null>(null);
  const [sellers, setSellers] = useState<SellerOption[]>([]);
  const [historySearch, setHistorySearch] = useState('');
  const [datePreset, setDatePreset] = useState('all');
  const [sellerFilter, setSellerFilter] = useState('');
  const [reasonFilter, setReasonFilter] = useState('all');
  const [refundStatusFilter, setRefundStatusFilter] = useState<'all' | 'pending' | 'partial' | 'refunded'>('all');
  const [flaggedOnly, setFlaggedOnly] = useState(initialFlaggedOnly);
  const [page, setPage] = useState(1);
  const [loadingList, setLoadingList] = useState(true);

  const loadSummary = async () => {
    try {
      const res = await apiFetch<{ summary: ReturnsDashboardSummary }>('/api/returns/summary');
      setDashSummary(res.summary);
    } catch {
      // ignore non-critical summary refresh error
    }
  };

  const loadReturnsHistory = async (targetPage = page) => {
    setLoadingList(true);
    try {
      const params = new URLSearchParams();
      params.set('page', String(targetPage));
      params.set('pageSize', '20');
      params.set('preset', datePreset);
      if (historySearch.trim()) params.set('q', historySearch.trim());
      if (isOwner && sellerFilter) params.set('sellerId', sellerFilter);
      if (reasonFilter !== 'all') params.set('reason', reasonFilter);
      if (refundStatusFilter !== 'all') params.set('refundStatus', refundStatusFilter);
      if (isOwner && flaggedOnly) params.set('flagged', 'true');

      const res = await apiFetch<ReturnsListResponse>(`/api/returns?${params.toString()}`);
      setReturnsData(res);
    } catch {
      // ignore
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    loadSummary();
    if (isOwner) {
      apiFetch<{ sellers: SellerOption[] }>('/api/sellers')
        .then((r) => setSellers(r.sellers))
        .catch(() => {});
    }
  }, [isOwner]);

  useEffect(() => {
    if (!allowedRefundMethods.includes(initialRefundMethod)) {
      setInitialRefundMethod(allowedRefundMethods[0]);
    }
  }, [allowedRefundMethods, initialRefundMethod]);

  useEffect(() => {
    loadReturnsHistory(page);
  }, [page, datePreset, sellerFilter, reasonFilter, refundStatusFilter, flaggedOnly]);

  const selectOrder = (ord: LookupOrder) => {
    setSelectedOrder(ord);
    const qtyInit: Record<number, number> = {};
    const qtyInputInit: Record<number, string> = {};
    const dispInit: Record<number, ReturnDisposition> = {};
    for (const item of ord.items) {
      qtyInit[item.id] = 0;
      qtyInputInit[item.id] = '0';
      const allocs = item.batchAllocations || [];
      const remainingAllocs = allocs.filter((a) => a.remainingQty > 0);
      const allRemainingExpired =
        remainingAllocs.length > 0 && remainingAllocs.every((a) => a.isExpired);
      dispInit[item.id] = allRemainingExpired ? 'expired' : 'restock';
    }
    setReturnQuantities(qtyInit);
    setReturnQtyInputs(qtyInputInit);
    setDispositions(dispInit);
    setRefundMode('pending');
    setInitialRefundAmountPkr('');
    setInitialRefundRef('');
    setReasonNote('');
    setNotes('');
    setIdempotencyKey(makeIdempotencyKey('ret'));
  };

  const runLookup = async (q: string) => {
    if (!q.trim()) return;
    setSearching(true);
    setError(null);
    setSuccessReturn(null);
    try {
      const res = await apiFetch<{ orders: LookupOrder[] }>(
        `/api/returns/lookup?q=${encodeURIComponent(q.trim())}`
      );
      setLookupResults(res.orders);
      if (res.orders.length === 1) {
        selectOrder(res.orders[0]);
      } else {
        setSelectedOrder(null);
      }
      if (res.orders.length === 0) {
        setError(
          isOwner
            ? `No active order found matching "${q.trim()}".`
            : `No active branch order found matching "${q.trim()}".`
        );
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Order lookup failed');
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    if (initialQuery) {
      runLookup(initialQuery);
    }
  }, [initialQuery]);

  const estimatedReturnPaisa = useMemo(() => {
    if (!selectedOrder) return 0;
    return selectedOrder.items.reduce((sum, item) => {
      const q = returnQuantities[item.id] || 0;
      if (compareQty(q, 0) <= 0) return sum;
      if (compareQty(q, item.remainingQty) === 0) return sum + item.remainingRefundablePaisa;
      return (
        sum +
        Math.min(
          item.remainingRefundablePaisa,
          allocateProportionalPaisa(item.netLineTotalPaisa, q, item.quantity)
        )
      );
    }, 0);
  }, [selectedOrder, returnQuantities]);

  const handleConfirmReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrder) return;
    setError(null);

    const selectedItems: Array<{
      orderItemId: number;
      quantity: number;
      disposition: ReturnDisposition;
    }> = [];

    for (const item of selectedOrder.items) {
      const rawDraft = (returnQtyInputs[item.id] ?? String(returnQuantities[item.id] || 0)).trim();
      if (!rawDraft || rawDraft === '0' || rawDraft === '0.' || rawDraft === '0.0' || rawDraft === '0.00' || rawDraft === '0.000') {
        continue;
      }
      try {
        const parsedQty = parseQuantityStrict(rawDraft, {
          allowZero: false,
          max: item.remainingQty,
          label: `Return quantity for "${item.productNameSnapshot}"`,
        });
        selectedItems.push({
          orderItemId: item.id,
          quantity: parsedQty,
          disposition: dispositions[item.id] || 'restock',
        });
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : `Invalid return quantity for "${item.productNameSnapshot}".`
        );
        return;
      }
    }

    if (selectedItems.length === 0) {
      setError('Enter a return quantity for at least one eligible product.');
      return;
    }

    let initialRefund:
      | {
          idempotencyKey: string;
          amountPkr: number;
          refundMethod: RefundMethod;
          referenceNumber: string | null;
        }
      | undefined;

    if (refundMode === 'now') {
      const parsedAmount = Number(initialRefundAmountPkr || estimatedReturnPaisa / 100);
      if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
        setError('Enter a valid positive refund amount in PKR.');
        return;
      }
      if (Math.round(parsedAmount * 100) > estimatedReturnPaisa) {
        setError('Immediate refund amount cannot exceed the calculated return value.');
        return;
      }
      initialRefund = {
        idempotencyKey: `${idempotencyKey}-rfd`,
        amountPkr: parsedAmount,
        refundMethod: initialRefundMethod,
        referenceNumber: initialRefundRef.trim() || null,
      };
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<{
        returnRecord: { id: number; returnNumber: string; refundStatus: string };
      }>('/api/returns', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey,
          orderId: selectedOrder.id,
          reason,
          reasonNote: reasonNote.trim() || null,
          notes: notes.trim() || null,
          items: selectedItems,
          ...(initialRefund ? { initialRefund } : {}),
        }),
      });

      setSuccessReturn(res.returnRecord);
      setIdempotencyKey(makeIdempotencyKey('ret'));
      setNotes('');
      setReasonNote('');
      await Promise.all([
        runLookup(selectedOrder.invoiceNumber),
        loadReturnsHistory(1),
        loadSummary(),
      ]);
      setPage(1);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Return processing failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Phase 7 Returns Dashboard Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Today&apos;s Returns</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {dashSummary ? formatPKR(dashSummary.todayReturnValuePaisa) : '—'}
          </div>
          <div className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
            {dashSummary ? `${dashSummary.todayReturnCount} return(s) today` : <SkeletonBlock className="h-3 w-24 mt-1" />}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Pending Refunds</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-amber-700 tabular-nums">
            {dashSummary ? formatPKR(dashSummary.pendingRefundAmountPaisa) : '—'}
          </div>
          <div className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
            {dashSummary ? `${dashSummary.pendingRefundCount} awaiting payout` : <SkeletonBlock className="h-3 w-24 mt-1" />}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Partially Refunded</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-blue-700 tabular-nums">
            {dashSummary ? formatPKR(dashSummary.partialRemainingPaisa) : '—'}
          </div>
          <div className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
            {dashSummary ? `${dashSummary.partialRefundCount} partial return(s)` : <SkeletonBlock className="h-3 w-24 mt-1" />}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">
            {isOwner ? 'Total Refunded / Flagged' : 'Total Refunded'}
          </div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-emerald-700 tabular-nums">
            {dashSummary ? formatPKR(dashSummary.totalRefundedPaisa) : '—'}
          </div>
          <div className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
            {dashSummary ? (
              isOwner ? (
                `${dashSummary.totalReturnsCount} total · ${dashSummary.flaggedCount} flagged`
              ) : (
                `${dashSummary.totalReturnsCount} return(s) processed`
              )
            ) : (
              <SkeletonBlock className="h-3 w-28 mt-1" />
            )}
          </div>
        </div>
      </div>

      {/* Step 1: Lookup Original Sale */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">
            Process Customer Return
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Step 1: Search original sale by Invoice # (INV-...), Order ID (VEL-...), Customer Name,
            or Customer Phone Number.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            runLookup(lookupQuery);
          }}
          className="flex flex-col sm:flex-row gap-3"
        >
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={lookupQuery}
              onChange={(e) => setLookupQuery(e.target.value)}
              placeholder="Invoice #, Order #, customer name, or phone (e.g. 0300-1234567)..."
              className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowQrScanner(true)}
              title="Scan invoice or receipt QR code"
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-medium text-blue-700 hover:bg-blue-100 whitespace-nowrap shrink-0"
            >
              <QrCode className="h-4 w-4 shrink-0" />
              <span>Scan QR</span>
            </button>
            <button
              type="submit"
              disabled={searching}
              className="rounded-lg bg-blue-700 px-5 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {searching ? 'Searching...' : 'Search Original Sale'}
            </button>
          </div>
        </form>

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
            {error}
          </div>
        )}

        {successReturn && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
              <span>
                Return <strong className="font-mono">{successReturn.returnNumber}</strong> recorded
                (Refund Status:{' '}
                <strong className="capitalize">
                  {REFUND_STATUS_LABELS[successReturn.refundStatus] || successReturn.refundStatus}
                </strong>
                ).
              </span>
            </div>
            <button
              type="button"
              onClick={() => onNavigate(`${basePath}/returns/${successReturn.id}`)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-800"
            >
              Open Return &amp; Process Refund
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {lookupResults.length > 1 && !selectedOrder && (
          <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
            {lookupResults.map((ord) => (
              <button
                key={ord.id}
                type="button"
                onClick={() => selectOrder(ord)}
                className="w-full px-4 py-3 text-left flex flex-wrap items-center justify-between gap-2 hover:bg-slate-50"
              >
                <div>
                  <div className="font-mono text-xs font-semibold text-blue-700">
                    {ord.invoiceNumber} · {ord.orderNumber}
                  </div>
                  <div className="text-xs text-slate-600 mt-0.5">
                    {ord.customerName}
                    {ord.customerPhone ? ` (${ord.customerPhone})` : ''} · Shopkeeper: {ord.sellerName}{' '}
                    · {formatDateTimeKarachi(ord.createdAt)}
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-mono text-sm font-semibold tabular-nums">
                    {formatPKR(ord.grandTotalPaisa)}
                  </div>
                  <div className="text-[11px] text-slate-500 capitalize">
                    {ord.hasReturnableItems ? 'Eligible for return' : 'Fully returned'}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Step 2 & 3: Selected Order Inspection, Item Selection, Reason & Disposition */}
      {selectedOrder && (
        <form
          onSubmit={handleConfirmReturn}
          className="rounded-xl border border-slate-200 bg-white overflow-hidden"
        >
          <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-semibold text-slate-900">
                  {selectedOrder.invoiceNumber} ({selectedOrder.orderNumber})
                </span>
                <button
                  type="button"
                  onClick={() => onNavigate(`${basePath}/orders/${selectedOrder.id}`)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
                >
                  <FileText className="h-3.5 w-3.5" />
                  View Original Order
                </button>
                {lookupResults.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setSelectedOrder(null)}
                    className="text-xs text-slate-500 hover:text-slate-800 underline"
                  >
                    Switch Order
                  </button>
                )}
              </div>
              <div className="text-xs text-slate-600 mt-0.5">
                Customer: {selectedOrder.customerName}
                {selectedOrder.customerPhone ? ` (${selectedOrder.customerPhone})` : ''} · Original
                Shopkeeper: {selectedOrder.sellerName} · {formatDateTimeKarachi(selectedOrder.createdAt)}
              </div>
            </div>
            <div className="text-right text-xs space-y-0.5">
              <div className="font-mono tabular-nums">
                Original: <strong>{formatPKR(selectedOrder.grandTotalPaisa)}</strong> · Returned:{' '}
                <strong className="text-rose-700">
                  {formatPKR(selectedOrder.returnedAmountPaisa)}
                </strong>
              </div>
              <div className="font-mono text-slate-600 tabular-nums">
                Net Order: <strong>{formatPKR(selectedOrder.netAmountPaisa)}</strong> · Paid:{' '}
                <strong>{formatPKR(selectedOrder.paidAmountPaisa)}</strong> (
                <span className="capitalize">{selectedOrder.paymentStatus}</span>)
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-5 py-3">Product</th>
                  <th className="px-4 py-3 text-right">Sold</th>
                  <th className="px-4 py-3 text-right">Returned</th>
                  <th className="px-4 py-3 text-right">Eligible</th>
                  <th className="px-4 py-3 text-right">Unit Price</th>
                  <th className="px-4 py-3 text-right">Net Line Value</th>
                  <th className="px-4 py-3 text-center">Return Qty</th>
                  <th className="px-5 py-3">Stock Disposition</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {selectedOrder.items.map((item) => {
                  const exhausted = item.remainingQty <= 0;
                  const qty = returnQuantities[item.id] || 0;
                  const allocs = item.batchAllocations || [];
                  const remainingAllocs = allocs.filter((a) => a.remainingQty > 0);
                  const allRemainingExpired =
                    remainingAllocs.length > 0 && remainingAllocs.every((a) => a.isExpired);
                  const currentDisp = dispositions[item.id] || (allRemainingExpired ? 'expired' : 'restock');
                  return (
                    <tr key={item.id} className={exhausted ? 'bg-slate-50/60 opacity-60' : ''}>
                      <td className="px-5 py-3">
                        <div className="font-medium text-slate-900">{item.productNameSnapshot}</div>
                        <div className="text-xs font-mono text-slate-500">
                          {item.skuSnapshot} · {item.unitSnapshot}
                        </div>
                        {allocs.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {allocs.map((b) => (
                              <span
                                key={b.id}
                                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-mono ${
                                  b.isExpired && b.remainingQty > 0
                                    ? 'bg-rose-100 text-rose-800 border border-rose-200'
                                    : 'bg-slate-100 text-slate-700 border border-slate-200'
                                }`}
                              >
                                {b.batchNumberSnapshot} ({formatQty(b.remainingQty)}/{formatQty(b.quantityAllocated)} left)
                                {b.expiryDateSnapshot ? ` · Exp ${b.expiryDateSnapshot}` : ''}
                                {b.isExpired && b.remainingQty > 0 ? ' · EXPIRED' : ''}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {formatQty(item.quantity)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-rose-700">
                        {formatQty(item.returnedQty)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                        {formatQty(item.remainingQty)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {formatPKR(item.unitSellingPricePaisa)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                        <div>{formatPKR(item.netLineTotalPaisa)}</div>
                        {item.allocatedDiscountPaisa > 0 && (
                          <div className="text-[11px] text-slate-400">
                            Disc: -{formatPKR(item.allocatedDiscountPaisa)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <input
                          type="number"
                          min={0}
                          max={item.remainingQty}
                          step="any"
                          disabled={exhausted}
                          value={returnQtyInputs[item.id] ?? String(qty)}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setReturnQtyInputs((prev) => ({ ...prev, [item.id]: raw }));
                            if (!raw.trim()) {
                              setReturnQuantities((prev) => ({ ...prev, [item.id]: 0 }));
                              return;
                            }
                            try {
                              const parsed = parseQuantityStrict(raw, {
                                allowZero: true,
                                max: item.remainingQty,
                              });
                              setReturnQuantities((prev) => ({ ...prev, [item.id]: parsed }));
                            } catch {
                              // allow intermediate decimal typing like "1." until blurred/submitted
                            }
                          }}
                          onBlur={() => {
                            const raw = (returnQtyInputs[item.id] ?? '').trim();
                            if (!raw) {
                              setReturnQuantities((prev) => ({ ...prev, [item.id]: 0 }));
                              setReturnQtyInputs((prev) => ({ ...prev, [item.id]: '0' }));
                              return;
                            }
                            const num = Number(raw);
                            if (Number.isFinite(num) && compareQty(num, item.remainingQty) > 0) {
                              setReturnQuantities((prev) => ({ ...prev, [item.id]: item.remainingQty }));
                              setReturnQtyInputs((prev) => ({
                                ...prev,
                                [item.id]: formatQty(item.remainingQty),
                              }));
                            }
                          }}
                          className="w-24 rounded-lg border border-slate-300 px-2 py-1.5 text-center font-mono text-sm tabular-nums"
                        />
                      </td>
                      <td className="px-5 py-3">
                        <select
                          disabled={exhausted}
                          value={currentDisp}
                          onChange={(e) =>
                            setDispositions((prev) => ({
                              ...prev,
                              [item.id]: e.target.value as ReturnDisposition,
                            }))
                          }
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        >
                          {RETURN_DISPOSITIONS.map((d) => (
                            <option
                              key={d}
                              value={d}
                              disabled={d === 'restock' && allRemainingExpired}
                            >
                              {RETURN_DISPOSITION_LABELS[d]}
                            </option>
                          ))}
                        </select>
                        {allRemainingExpired && !exhausted && (
                          <div className="mt-1 text-[11px] text-rose-700">
                            Expired sold batch cannot be restocked
                          </div>
                        )}
                        {item.hasExpiredBatch && !allRemainingExpired && !exhausted && (
                          <div className="mt-1 text-[11px] text-amber-700">
                            Includes expired batch units — select Expired or Damaged for expired stock
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Step 3: Return Reason, Notes, and Refund Timing */}
          <div className="p-5 border-t border-slate-200 bg-slate-50/50 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Return Reason
                </label>
                <select
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  {RETURN_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Reason Note {reason === 'Other' ? '(Recommended)' : '(Optional)'}
                </label>
                <input
                  type="text"
                  value={reasonNote}
                  onChange={(e) => setReasonNote(e.target.value)}
                  placeholder="Additional explanation for return reason"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Internal Return Notes (Optional)
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Condition notes or cashier remarks"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold text-slate-900">
                    Refund Settlement Option
                  </div>
                  <div className="text-xs text-slate-500">
                    Record return first and settle refund later, or issue an immediate refund now.
                  </div>
                </div>
                <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setRefundMode('pending')}
                    className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
                      refundMode === 'pending'
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Return Only (Refund Pending)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRefundMode('now');
                      if (!initialRefundAmountPkr && estimatedReturnPaisa > 0) {
                        setInitialRefundAmountPkr((estimatedReturnPaisa / 100).toFixed(2));
                      }
                    }}
                    className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
                      refundMode === 'now'
                        ? 'bg-blue-700 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Issue Refund Now
                  </button>
                </div>
              </div>

              {refundMode === 'now' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Refund Method
                    </label>
                    <select
                      value={initialRefundMethod}
                      onChange={(e) => setInitialRefundMethod(e.target.value as RefundMethod)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                    >
                      {allowedRefundMethods.map((m) => (
                        <option key={m} value={m}>
                          {REFUND_METHOD_LABELS[m]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Refund Amount (PKR · Max {formatPKR(estimatedReturnPaisa)})
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min={0.01}
                      max={estimatedReturnPaisa / 100}
                      value={initialRefundAmountPkr}
                      onChange={(e) => setInitialRefundAmountPkr(e.target.value)}
                      placeholder={(estimatedReturnPaisa / 100).toFixed(2)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Reference # (Optional)
                    </label>
                    <input
                      type="text"
                      value={initialRefundRef}
                      onChange={(e) => setInitialRefundRef(e.target.value)}
                      placeholder="Bank / Wallet Ref #"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
              <div className="text-sm text-slate-700">
                Calculated Return Value:{' '}
                <strong className="font-mono text-base text-rose-700 tabular-nums">
                  {formatPKR(estimatedReturnPaisa)}
                </strong>
              </div>
              <button
                type="submit"
                disabled={submitting || estimatedReturnPaisa <= 0}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-rose-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
              >
                <RotateCcw className="h-4 w-4" />
                {submitting
                  ? 'Processing Return...'
                  : refundMode === 'pending'
                  ? `Confirm Return — Refund Pending (${formatPKR(estimatedReturnPaisa)})`
                  : `Confirm Return & Refund (${formatPKR(estimatedReturnPaisa)})`}
              </button>
            </div>
          </div>

          {selectedOrder.returns.length > 0 && (
            <div className="px-5 py-3 border-t border-slate-200 bg-white text-xs text-slate-600">
              <span className="font-medium text-slate-800">Prior returns on this order: </span>
              {selectedOrder.returns.map((pr, i) => (
                <span key={pr.id}>
                  {i > 0 ? ' · ' : ''}
                  <button
                    type="button"
                    onClick={() => onNavigate(`${basePath}/returns/${pr.id}`)}
                    className="font-mono text-blue-700 underline"
                  >
                    {pr.returnNumber}
                  </button>{' '}
                  ({formatPKR(pr.totalRefundPaisa)} ·{' '}
                  {REFUND_STATUS_LABELS[pr.refundStatus] || pr.refundStatus})
                </span>
              ))}
            </div>
          )}
        </form>
      )}

      {/* Returns History & Filters */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Returns &amp; Refund Ledger History
              </h2>
              <p className="text-xs text-slate-500">
                Click any return to inspect details, issue partial/full refunds, or print a receipt.
              </p>
            </div>
            {isOwner && (
              <button
                type="button"
                disabled={exportingCsv}
                onClick={async () => {
                  setExportingCsv(true);
                  try {
                    await apiDownload('/api/exports/returns', 'velacore-returns.csv');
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
                {exportingCsv ? 'Exporting...' : 'Export CSV'}
              </button>
            )}
          </div>

          {/* Search & Multi-filter bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setPage(1);
              loadReturnsHistory(1);
            }}
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5"
          >
            <div className="relative lg:col-span-2">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Search return #, invoice #, customer..."
                className="w-full rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs focus:border-blue-600 focus:outline-none"
              />
            </div>

            <select
              value={datePreset}
              onChange={(e) => {
                setDatePreset(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            >
              {DATE_PRESETS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>

            <select
              value={refundStatusFilter}
              onChange={(e) => {
                setRefundStatusFilter(e.target.value as typeof refundStatusFilter);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Refund Statuses</option>
              <option value="pending">Pending Refund</option>
              <option value="partial">Partially Refunded</option>
              <option value="refunded">Refunded</option>
            </select>

            <select
              value={reasonFilter}
              onChange={(e) => {
                setReasonFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            >
              <option value="all">All Reasons</option>
              {RETURN_REASONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>

            {isOwner ? (
              <div className="flex items-center gap-2">
                <select
                  value={sellerFilter}
                  onChange={(e) => {
                    setSellerFilter(e.target.value);
                    setPage(1);
                  }}
                  className="flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="">All Staff</option>
                  {sellers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.fullName}
                    </option>
                  ))}
                </select>
                <label className="inline-flex items-center gap-1 text-xs text-slate-700 cursor-pointer whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={flaggedOnly}
                    onChange={(e) => {
                      setFlaggedOnly(e.target.checked);
                      setPage(1);
                    }}
                    className="rounded border-slate-300"
                  />
                  Flagged
                </label>
              </div>
            ) : (
              <button
                type="submit"
                className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                Apply Filters
              </button>
            )}
          </form>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Return #</th>
                <th className="px-4 py-3">Invoice / Order</th>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">Reason</th>
                <th className="px-4 py-3">Refund Status</th>
                <th className="px-4 py-3">Processed By</th>
                <th className="px-4 py-3">Date (PKT)</th>
                <th className="px-4 py-3 text-right">Return Value</th>
                <th className="px-5 py-3 text-right">Refunded</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loadingList ? (
                <TableRowsSkeleton columns={9} rows={5} />
              ) : !returnsData || returnsData.returns.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-5 py-8 text-center text-slate-500">
                    No return records match the selected filters.
                  </td>
                </tr>
              ) : (
                returnsData.returns.map((r) => (
                  <tr
                    key={r.id}
                    onClick={() => onNavigate(`${basePath}/returns/${r.id}`)}
                    className="hover:bg-slate-50 cursor-pointer"
                  >
                    <td className="px-5 py-3">
                      <div className="font-mono text-xs font-semibold text-rose-700 flex items-center gap-1.5">
                        {r.returnNumber}
                        {isOwner && r.flaggedForReview && (
                          <span title={r.flagReason || 'Flagged for owner review'}>
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-mono text-xs text-blue-700">{r.invoiceNumber}</div>
                      <div className="font-mono text-[11px] text-slate-400">{r.orderNumber}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-800">
                      <div>{r.customerName}</div>
                      {r.customerPhone && (
                        <div className="font-mono text-[11px] text-slate-400">{r.customerPhone}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">{r.reason}</td>
                    <td className="px-4 py-3 text-xs">
                      <span
                        className={`font-semibold ${
                          r.refundStatus === 'refunded'
                            ? 'text-emerald-700'
                            : r.refundStatus === 'partial'
                            ? 'text-blue-700'
                            : 'text-amber-700'
                        }`}
                      >
                        {REFUND_STATUS_LABELS[r.refundStatus] || r.refundStatus}
                      </span>
                      {r.remainingRefundablePaisa > 0 && (
                        <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                          Rem: {formatPKR(r.remainingRefundablePaisa)}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-600 text-xs">{r.sellerName}</td>
                    <td className="px-4 py-3 text-xs font-mono text-slate-500">
                      {formatDateTimeKarachi(r.createdAt)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-rose-700">
                      {formatPKR(r.totalRefundPaisa)}
                    </td>
                    <td className="px-5 py-3 text-right font-mono font-semibold tabular-nums text-emerald-700">
                      {formatPKR(r.refundedAmountPaisa)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {returnsData && returnsData.pagination.totalPages > 1 && (
          <div className="px-5 py-3 border-t border-slate-200 bg-slate-50/50 flex items-center justify-between text-xs text-slate-600">
            <div>
              Showing page <strong>{returnsData.pagination.page}</strong> of{' '}
              <strong>{returnsData.pagination.totalPages}</strong> (
              {returnsData.pagination.total} returns)
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 hover:bg-slate-50 disabled:opacity-50"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Prev
              </button>
              <button
                type="button"
                disabled={page >= returnsData.pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 hover:bg-slate-50 disabled:opacity-50"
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
        title="Scan Receipt QR for Return"
        defaultContinuous={false}
        showModeToggle={false}
        hideSessionCount
        doneLabel="Close"
        inputPlaceholder="Scan or type invoice # / order #..."
        helperText="Point your camera at the QR code on the customer's invoice or receipt to load it for return."
        onSearchFallback={(raw) => {
          const { code } = extractLookupCodeFromQr(raw);
          setLookupQuery(code);
          void runLookup(code);
        }}
        onScanCode={async (rawCode) => {
          const { code } = extractLookupCodeFromQr(rawCode);
          if (!code) {
            return { status: 'error', code: rawCode, detail: 'Empty QR code payload.' };
          }
          setLookupQuery(code);
          setError(null);
          setSuccessReturn(null);
          const res = await apiFetch<{ orders: LookupOrder[] }>(
            `/api/returns/lookup?q=${encodeURIComponent(code)}`
          );
          setLookupResults(res.orders);
          const exact =
            res.orders.find(
              (o) =>
                o.invoiceNumber.toLowerCase() === code.toLowerCase() ||
                o.orderNumber.toLowerCase() === code.toLowerCase()
            ) || (res.orders.length === 1 ? res.orders[0] : null);
          if (exact) {
            selectOrder(exact);
            return {
              status: 'added',
              code,
              productName: `${exact.invoiceNumber} · ${exact.customerName}`,
              detail: exact.hasReturnableItems
                ? 'Loaded order for return'
                : 'Order loaded (all items already returned)',
              priceLabel: formatPKR(exact.grandTotalPaisa),
            };
          }
          if (res.orders.length > 1) {
            setSelectedOrder(null);
            return {
              status: 'added',
              code,
              productName: `${res.orders.length} matching orders`,
              detail: 'Select the order from the search results list.',
            };
          }
          setSelectedOrder(null);
          return {
            status: 'not_found',
            code,
            detail: isOwner
              ? `No active order found matching "${code}".`
              : `No active branch order found matching "${code}".`,
          };
        }}
      />
    </div>
  );
};
