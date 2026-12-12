import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  CreditCard,
  FileText,
  Printer,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi, formatPKR, makeIdempotencyKey } from '../lib/format.ts';
import { useAuth } from '../context/AuthContext.tsx';
import {
  REFUND_METHOD_LABELS,
  REFUND_METHODS,
  REFUND_STATUS_LABELS,
  RETURN_DISPOSITION_LABELS,
  type RefundMethod,
} from '../shared/catalog.ts';
import {
  ReturnReceiptPrint,
  type PrintableReturn,
  type PrintableReturnItem,
} from '../components/PrintViews.tsx';

interface ReturnDetailRecord extends PrintableReturn {
  id: number;
  orderId: number;
  invoiceId: number | null;
  customerId: number;
  sellerId: number;
  reasonNote: string | null;
  refundStatus: 'pending' | 'partial' | 'refunded';
  refundedAmountPaisa: number;
  remainingRefundablePaisa: number;
  flaggedForReview?: boolean;
  flagReason?: string | null;
  notes?: string | null;
}

interface ReturnDetailItem extends PrintableReturnItem {
  orderItemId: number;
  productId: number;
  originalOrderQty?: number;
  allocatedDiscountPaisa?: number;
  netReturnUnitAmountPaisa?: number;
  batchAllocations?: Array<{
    id: number;
    batchId: number | null;
    batchNumberSnapshot: string;
    expiryDateSnapshot: string | null;
    quantityReturned: number;
    disposition: string;
    restockStatus: string;
  }>;
}

interface RefundTransaction {
  id: number;
  refundNumber: string;
  returnId: number;
  orderId: number;
  amountPaisa: number;
  refundMethod: string;
  status: string;
  referenceNumber: string | null;
  processedByUserId: number;
  processedByName: string;
  notes: string | null;
  refundedAt: string;
}

export const ReturnReceiptPage: React.FC<{
  returnId: number;
  onNavigate: (path: string) => void;
}> = ({ returnId, onNavigate }) => {
  const { user, settings } = useAuth();
  const isOwner = user?.role === 'owner';
  const basePath = isOwner ? '/owner' : '/seller';

  const [returnRecord, setReturnRecord] = useState<ReturnDetailRecord | null>(null);
  const [items, setItems] = useState<ReturnDetailItem[]>([]);
  const [refunds, setRefunds] = useState<RefundTransaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showPrint, setShowPrint] = useState(false);

  const allowedRefundMethods = useMemo(() => {
    const configured = settings?.supportedRefundMethods;
    if (!configured?.length) return [...REFUND_METHODS];
    const valid = REFUND_METHODS.filter((m) => configured.includes(m));
    return valid.length > 0 ? valid : [...REFUND_METHODS];
  }, [settings?.supportedRefundMethods]);

  // Record Refund state
  const [refundAmountPkr, setRefundAmountPkr] = useState('');
  const [refundMethod, setRefundMethod] = useState<RefundMethod>('cash');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [refundNotes, setRefundNotes] = useState('');
  const [refundIdemKey, setRefundIdemKey] = useState(() => makeIdempotencyKey('rfd'));
  const [submittingRefund, setSubmittingRefund] = useState(false);
  const [refundSuccessMsg, setRefundSuccessMsg] = useState<string | null>(null);

  const loadReturnDetail = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{
        returnRecord: ReturnDetailRecord;
        items: ReturnDetailItem[];
        refunds: RefundTransaction[];
      }>(`/api/returns/${returnId}`);
      setReturnRecord(res.returnRecord);
      setItems(res.items);
      setRefunds(res.refunds || []);
      if (res.returnRecord.remainingRefundablePaisa > 0) {
        setRefundAmountPkr((res.returnRecord.remainingRefundablePaisa / 100).toFixed(2));
      } else {
        setRefundAmountPkr('');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load return details');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!allowedRefundMethods.includes(refundMethod)) {
      setRefundMethod(allowedRefundMethods[0]);
    }
  }, [allowedRefundMethods, refundMethod]);

  useEffect(() => {
    loadReturnDetail();
  }, [returnId]);

  const handleRecordRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returnRecord) return;
    setError(null);
    setRefundSuccessMsg(null);

    const parsedAmount = Number(refundAmountPkr);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError('Enter a valid positive refund amount in PKR.');
      return;
    }

    setSubmittingRefund(true);
    try {
      const res = await apiFetch<{
        refund: { refundNumber: string; amountPaisa: number };
      }>(`/api/returns/${returnId}/refunds`, {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: refundIdemKey,
          amountPkr: parsedAmount,
          refundMethod,
          referenceNumber: referenceNumber.trim() || null,
          notes: refundNotes.trim() || null,
        }),
      });

      setRefundSuccessMsg(
        `Refund ${res.refund.refundNumber} (${formatPKR(res.refund.amountPaisa)}) recorded successfully.`
      );
      setReferenceNumber('');
      setRefundNotes('');
      setRefundIdemKey(makeIdempotencyKey('rfd'));
      await loadReturnDetail();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to record refund');
    } finally {
      setSubmittingRefund(false);
    }
  };

  if (loading) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
        Loading return details...
      </div>
    );
  }

  if (!returnRecord) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700">
        {error || 'Return record not found'}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => onNavigate(`${basePath}/returns`)}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Returns
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate(`${basePath}/orders/${returnRecord.orderId}`)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <FileText className="h-3.5 w-3.5" />
            Original Order ({returnRecord.orderNumber})
          </button>
          {returnRecord.invoiceId && (
            <button
              type="button"
              onClick={() => onNavigate(`${basePath}/invoices/${returnRecord.invoiceId}`)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Original Invoice ({returnRecord.invoiceNumber})
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowPrint(!showPrint)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800"
          >
            <Printer className="h-3.5 w-3.5" />
            {showPrint ? 'Hide Print Preview' : 'Print Return Receipt'}
          </button>
        </div>
      </div>

      {isOwner && returnRecord.flaggedForReview && (
        <div className="no-print flex items-center gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0" />
          <span>
            <strong>Flagged for Owner Review:</strong> {returnRecord.flagReason}
          </span>
        </div>
      )}

      {error && (
        <div className="no-print rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}

      {refundSuccessMsg && (
        <div className="no-print rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
          <span>{refundSuccessMsg}</span>
        </div>
      )}

      {showPrint && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
          <ReturnReceiptPrint returnRecord={returnRecord} items={items} settings={settings} />
        </div>
      )}

      {/* Refund Summary Cards */}
      <div className="no-print grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Total Return Value</div>
          <div className="mt-1 font-mono text-lg font-semibold text-rose-700 tabular-nums">
            {formatPKR(returnRecord.totalRefundPaisa)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Total Refunded</div>
          <div className="mt-1 font-mono text-lg font-semibold text-emerald-700 tabular-nums">
            {formatPKR(returnRecord.refundedAmountPaisa)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Remaining Refundable</div>
          <div className="mt-1 font-mono text-lg font-semibold text-amber-700 tabular-nums">
            {formatPKR(returnRecord.remainingRefundablePaisa)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Refund Status</div>
          <div
            className={`mt-1 text-lg font-semibold ${
              returnRecord.refundStatus === 'refunded'
                ? 'text-emerald-700'
                : returnRecord.refundStatus === 'partial'
                ? 'text-blue-700'
                : 'text-amber-700'
            }`}
          >
            {REFUND_STATUS_LABELS[returnRecord.refundStatus] || returnRecord.refundStatus}
          </div>
        </div>
      </div>

      {/* Return Metadata & Returned Items */}
      <div className="no-print rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              {returnRecord.returnNumber} · Orig. Invoice {returnRecord.invoiceNumber}
            </h2>
            <div className="text-xs text-slate-500 mt-0.5">
              Customer: {returnRecord.customerName}
              {returnRecord.customerPhone ? ` (${returnRecord.customerPhone})` : ''} · Processed By:{' '}
              {returnRecord.sellerName} · {formatDateTimeKarachi(returnRecord.createdAt)}
            </div>
            <div className="text-xs text-slate-600 mt-1">
              <strong>Reason:</strong> {returnRecord.reason}
              {returnRecord.reasonNote ? ` — ${returnRecord.reasonNote}` : ''}
              {returnRecord.notes ? ` · Note: ${returnRecord.notes}` : ''}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Returned Product</th>
                <th className="px-4 py-3 text-right">Qty</th>
                <th className="px-4 py-3 text-right">Orig. Unit Price</th>
                <th className="px-4 py-3 text-right">Discount Adj.</th>
                <th className="px-4 py-3">Stock Disposition</th>
                <th className="px-5 py-3 text-right">Net Return Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item) => (
                <tr key={item.id}>
                  <td className="px-5 py-3">
                    <div className="font-medium text-slate-900">{item.productName}</div>
                    <div className="text-xs font-mono text-slate-500">
                      {item.sku} · {item.unit}
                    </div>
                    {item.batchAllocations && item.batchAllocations.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {item.batchAllocations.map((b) => (
                          <span
                            key={b.id}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-mono text-slate-600"
                          >
                            Batch {b.batchNumberSnapshot}: {b.quantityReturned} unit(s) (
                            {b.restockStatus.replace(/_/g, ' ')})
                            {b.expiryDateSnapshot ? ` · Exp ${b.expiryDateSnapshot}` : ''}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">{item.quantity}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">
                    {formatPKR(item.unitSellingPricePaisa)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-500">
                    {(item.allocatedDiscountPaisa || 0) > 0
                      ? `-${formatPKR(item.allocatedDiscountPaisa || 0)}`
                      : '—'}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-700">
                    {RETURN_DISPOSITION_LABELS[item.disposition] || item.disposition}
                  </td>
                  <td className="px-5 py-3 text-right font-mono font-semibold tabular-nums text-rose-700">
                    {formatPKR(item.refundAmountPaisa)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Record Partial or Full Refund Form */}
      {returnRecord.remainingRefundablePaisa > 0 && (
        <form
          onSubmit={handleRecordRefund}
          className="no-print rounded-xl border border-blue-200 bg-blue-50/40 p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CreditCard className="h-4 w-4 text-blue-700" />
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Record Refund Payout (Remaining Refundable:{' '}
                <span className="font-mono text-blue-700 tabular-nums">
                  {formatPKR(returnRecord.remainingRefundablePaisa)}
                </span>
                )
              </h3>
            </div>
            <button
              type="button"
              onClick={() =>
                setRefundAmountPkr((returnRecord.remainingRefundablePaisa / 100).toFixed(2))
              }
              className="rounded-lg border border-blue-200 bg-white px-3 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50"
            >
              Fill Full Remaining
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Refund Amount (PKR)
              </label>
              <input
                type="number"
                required
                step="0.01"
                min={0.01}
                max={returnRecord.remainingRefundablePaisa / 100}
                value={refundAmountPkr}
                onChange={(e) => setRefundAmountPkr(e.target.value)}
                placeholder="Amount in PKR"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Refund Method
              </label>
              <select
                value={refundMethod}
                onChange={(e) => setRefundMethod(e.target.value as RefundMethod)}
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
                Reference # (Optional)
              </label>
              <input
                type="text"
                value={referenceNumber}
                onChange={(e) => setReferenceNumber(e.target.value)}
                placeholder="Bank / Transfer / Wallet Ref"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs"
              />
            </div>

            <button
              type="submit"
              disabled={submittingRefund}
              className="rounded-lg bg-blue-700 px-5 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
            >
              {submittingRefund ? 'Recording...' : 'Issue Refund'}
            </button>
          </div>

          <input
            type="text"
            value={refundNotes}
            onChange={(e) => setRefundNotes(e.target.value)}
            placeholder="Optional refund payout note..."
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs"
          />
        </form>
      )}

      {/* Refund Transactions Ledger */}
      <div className="no-print rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Refund Transactions ({refunds.length})
          </h3>
        </div>
        {refunds.length === 0 ? (
          <div className="p-6 text-center text-sm text-slate-500">
            No refund payouts have been recorded yet. Use the form above to record a partial or full
            refund.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-5 py-3">Refund #</th>
                  <th className="px-4 py-3">Method</th>
                  <th className="px-4 py-3">Reference</th>
                  <th className="px-4 py-3">Processed By</th>
                  <th className="px-4 py-3">Refunded At (PKT)</th>
                  <th className="px-4 py-3">Notes</th>
                  <th className="px-5 py-3 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {refunds.map((rf) => (
                  <tr key={rf.id}>
                    <td className="px-5 py-3 font-mono text-xs font-semibold text-slate-900">
                      {rf.refundNumber}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700">
                      {REFUND_METHOD_LABELS[rf.refundMethod] || rf.refundMethod.replace(/_/g, ' ')}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-500">
                      {rf.referenceNumber || '—'}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700">{rf.processedByName}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-500">
                      {formatDateTimeKarachi(rf.refundedAt)}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500">{rf.notes || '—'}</td>
                    <td className="px-5 py-3 text-right font-mono font-semibold tabular-nums text-emerald-700">
                      {formatPKR(rf.amountPaisa)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
