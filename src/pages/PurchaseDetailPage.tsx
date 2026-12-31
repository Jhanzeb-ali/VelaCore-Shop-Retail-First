import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Ban,
  CheckCircle2,
  CreditCard,
  Edit2,
  PackageCheck,
  Plus,
  Trash2,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import {
  formatDateKarachi,
  formatDateTimeKarachi,
  formatPKR,
  makeIdempotencyKey,
} from '../lib/format.ts';
import { DetailPageSkeleton } from '../components/Loaders.tsx';
import { OwnerPasswordConfirmModal } from '../components/OwnerPasswordConfirmModal.tsx';
import {
  PURCHASE_PAYMENT_METHODS,
  PURCHASE_PAYMENT_METHOD_LABELS,
  addQty,
  compareQty,
  formatPurchasePaymentMethod,
  formatQty,
  parsePkrToPaisaStrict,
  parseQuantityStrict,
  type PurchasePaymentMethod,
} from '../shared/catalog.ts';

interface PurchaseDetailResponse {
  purchase: {
    id: number;
    purchaseNumber: string;
    supplierId: number | null;
    supplierName: string | null;
    supplierPhone: string | null;
    supplierInvoiceNumber: string | null;
    purchaseDate: string;
    subtotalPaisa: number;
    discountAmountPaisa: number;
    additionalExpensesPaisa: number;
    totalAmountPaisa: number;
    paidAmountPaisa: number;
    amountDuePaisa: number;
    paymentStatus: string;
    purchaseStatus: string;
    notes: string | null;
    createdByName: string;
    receivedByName: string | null;
    receivedAt: string | null;
    cancelledByName: string | null;
    cancelledAt: string | null;
    cancelReason: string | null;
    createdAt: string;
  };
  items: Array<{
    id: number;
    productId: number;
    productName: string;
    sku: string;
    unit: string;
    batchTrackingEnabled?: boolean;
    expiryTrackingEnabled?: boolean;
    quantity: number;
    purchasePricePaisa: number;
    discountAmountPaisa: number;
    lineTotalPaisa: number;
    batches?: Array<{
      id: number;
      batchId: number | null;
      batchNumber: string;
      manufacturingDate: string | null;
      expiryDate: string | null;
      quantity: number;
      notes: string | null;
    }>;
  }>;
  payments: Array<{
    id: number;
    paymentNumber: string;
    amountPaisa: number;
    entryType: string;
    paymentMethod: string;
    referenceNumber: string | null;
    notes: string | null;
    paidAt: string;
    recordedByName: string | null;
  }>;
}

export const PurchaseDetailPage: React.FC<{
  purchaseId: number;
  onNavigate: (path: string) => void;
}> = ({ purchaseId, onNavigate }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const base = isOwner ? '/owner' : '/seller';

  const [data, setData] = useState<PurchaseDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Receive modal state
  const [receiveModalOpen, setReceiveModalOpen] = useState(false);
  const [receivePaidPkr, setReceivePaidPkr] = useState('');
  const [receiveMethod, setReceiveMethod] = useState<PurchasePaymentMethod>('cash');
  const [receiveRef, setReceiveRef] = useState('');
  const [receiveNotes, setReceiveNotes] = useState('');
  const [receiveBatches, setReceiveBatches] = useState<
    Record<
      number,
      Array<{ batchNumber: string; manufacturingDate: string; expiryDate: string; quantity: string }>
    >
  >({});
  const [receiving, setReceiving] = useState(false);

  // Cancel modal state
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [confirmCancelAuthOpen, setConfirmCancelAuthOpen] = useState(false);

  // Payment entry form state
  const [entryType, setEntryType] = useState<'payment' | 'reversal' | 'adjustment'>('payment');
  const [payAmountPkr, setPayAmountPkr] = useState('');
  const [payMethod, setPayMethod] = useState<PurchasePaymentMethod>('cash');
  const [payRef, setPayRef] = useState('');
  const [payDate, setPayDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [payNotes, setPayNotes] = useState('');
  const [recordingPayment, setRecordingPayment] = useState(false);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<PurchaseDetailResponse>(`/api/purchases/${purchaseId}`);
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load purchase detail');
    } finally {
      setLoading(false);
    }
  }, [purchaseId]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  const handleReceive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data || receiving) return;
    setError(null);

    let paidToSend: string | undefined;
    if (receivePaidPkr.trim() !== '') {
      try {
        const paisa = parsePkrToPaisaStrict(receivePaidPkr.trim());
        if (paisa > data.purchase.totalAmountPaisa) {
          setError('Initial payment cannot exceed Grand Total.');
          return;
        }
        paidToSend = receivePaidPkr.trim();
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Invalid payment amount');
        return;
      }
    }

    const itemBatchesPayload: Array<{
      purchaseItemId: number;
      batches: Array<{
        batchNumber: string;
        manufacturingDate: string | null;
        expiryDate: string | null;
        quantity: number;
      }>;
    }> = [];

    for (const item of data.items) {
      const allocs = receiveBatches[item.id] || [];
      if (allocs.length > 0) {
        let sum = 0;
        const parsed = [];
        for (const a of allocs) {
          if (!a.batchNumber.trim()) {
            setError(`Batch number is required for "${item.productName}".`);
            return;
          }
          let q: number;
          try {
            q = parseQuantityStrict(a.quantity, {
              allowZero: false,
              label: `Batch quantity for "${item.productName}"`,
            });
          } catch (err) {
            setError(
              err instanceof Error ? err.message : `Invalid batch quantity for "${item.productName}".`
            );
            return;
          }
          if (item.expiryTrackingEnabled && !a.expiryDate) {
            setError(`Expiry date is required for batch ${a.batchNumber} of "${item.productName}".`);
            return;
          }
          sum = addQty(sum, q);
          parsed.push({
            batchNumber: a.batchNumber.trim(),
            manufacturingDate: a.manufacturingDate || null,
            expiryDate: a.expiryDate || null,
            quantity: q,
          });
        }
        if (compareQty(sum, item.quantity) !== 0) {
          setError(
            `Batch quantities (${formatQty(sum)}) for "${item.productName}" must equal item quantity (${formatQty(item.quantity)}).`
          );
          return;
        }
        itemBatchesPayload.push({ purchaseItemId: item.id, batches: parsed });
      } else if (item.expiryTrackingEnabled) {
        setError(`"${item.productName}" requires expiry date allocation before receiving.`);
        return;
      }
    }

    setReceiving(true);
    try {
      await apiFetch(`/api/purchases/${purchaseId}/receive`, {
        method: 'POST',
        body: JSON.stringify({
          paidAmountPkr: paidToSend,
          paymentMethod: receiveMethod,
          paymentReference: receiveRef.trim() || null,
          paymentNotes: receiveNotes.trim() || null,
          ...(itemBatchesPayload.length > 0 ? { itemBatches: itemBatchesPayload } : {}),
          idempotencyKey: makeIdempotencyKey(`rcv_${purchaseId}`),
        }),
      });
      setReceiveModalOpen(false);
      setSuccessMsg('Stock received into inventory and Weighted Average Cost updated.');
      await loadDetail();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to receive purchase');
      setReceiveModalOpen(false);
    } finally {
      setReceiving(false);
    }
  };

  const handleCancel = (e: React.FormEvent) => {
    e.preventDefault();
    if (!data) return;
    if (!cancelReason.trim()) {
      setError('Enter a cancellation reason.');
      return;
    }
    setCancelModalOpen(false);
    setConfirmCancelAuthOpen(true);
  };

  const executeAuthorizedCancel = async (confirmationToken: string) => {
    setError(null);
    await apiFetch(`/api/purchases/${purchaseId}/cancel`, {
      method: 'POST',
      headers: { 'X-Owner-Action-Token': confirmationToken },
      body: JSON.stringify({
        reason: cancelReason.trim() || 'Cancelled by owner',
      }),
    });
    setCancelReason('');
    setSuccessMsg('Draft purchase cancelled. No inventory balances were modified.');
    await loadDetail();
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data || recordingPayment) return;
    setError(null);
    setSuccessMsg(null);

    try {
      const paisa = parsePkrToPaisaStrict(payAmountPkr.trim());
      if (paisa <= 0) {
        setError('Amount must be greater than zero.');
        return;
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Invalid amount');
      return;
    }

    setRecordingPayment(true);
    try {
      await apiFetch(`/api/purchases/${purchaseId}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          amountPkr: payAmountPkr.trim(),
          entryType,
          paymentMethod: payMethod,
          referenceNumber: payRef.trim() || null,
          notes: payNotes.trim() || null,
          paidAt: payDate || null,
          idempotencyKey: makeIdempotencyKey(`ppay_${purchaseId}`),
        }),
      });
      setPayAmountPkr('');
      setPayRef('');
      setPayNotes('');
      setSuccessMsg('Purchase payment entry recorded.');
      await loadDetail();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to record purchase payment');
    } finally {
      setRecordingPayment(false);
    }
  };

  if (loading) {
    return <DetailPageSkeleton />;
  }

  if (!data) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={() => onNavigate(`${base}/purchases`)}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Purchases
        </button>
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700">
          {error || 'Purchase not found'}
        </div>
      </div>
    );
  }

  const { purchase, items, payments } = data;
  const isDraft = purchase.purchaseStatus === 'draft';
  const isReceived = purchase.purchaseStatus === 'received';

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate(`${base}/purchases`)}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="h-4 w-4" />
            All Purchases
          </button>
          <span className="text-slate-300">|</span>
          <span className="font-mono text-sm font-bold text-slate-900">
            {purchase.purchaseNumber}
          </span>
          <span
            className={`rounded-md border px-2 py-0.5 text-xs font-medium capitalize ${
              purchase.purchaseStatus === 'received'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : purchase.purchaseStatus === 'draft'
                ? 'border-amber-200 bg-amber-50 text-amber-800'
                : 'border-slate-200 bg-slate-100 text-slate-600'
            }`}
          >
            {purchase.purchaseStatus}
          </span>
          <span
            className={`rounded-md border px-2 py-0.5 text-xs font-medium capitalize ${
              purchase.paymentStatus === 'paid'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : purchase.paymentStatus === 'partial'
                ? 'border-blue-200 bg-blue-50 text-blue-800'
                : 'border-rose-200 bg-rose-50 text-rose-700'
            }`}
          >
            {purchase.paymentStatus}
          </span>
        </div>

        {isDraft && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigate(`${base}/purchases/${purchase.id}/edit`)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Edit2 className="h-3.5 w-3.5" />
              Edit Draft
            </button>
            {isOwner && (
              <button
                type="button"
                onClick={() => setCancelModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100"
              >
                <Ban className="h-3.5 w-3.5" />
                Cancel Draft
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setReceivePaidPkr('');
                setReceiveMethod('cash');
                setReceiveRef('');
                setReceiveNotes('');
                const initBatches: Record<
                  number,
                  Array<{ batchNumber: string; manufacturingDate: string; expiryDate: string; quantity: string }>
                > = {};
                for (const item of items) {
                  if (item.batches && item.batches.length > 0) {
                    initBatches[item.id] = item.batches.map((b) => ({
                      batchNumber: b.batchNumber,
                      manufacturingDate: b.manufacturingDate || '',
                      expiryDate: b.expiryDate || '',
                      quantity: String(b.quantity),
                    }));
                  } else if (item.expiryTrackingEnabled) {
                    initBatches[item.id] = [
                      {
                        batchNumber: `PUR-${purchase.purchaseNumber}-${item.id}`,
                        manufacturingDate: '',
                        expiryDate: '',
                        quantity: String(item.quantity),
                      },
                    ];
                  } else {
                    initBatches[item.id] = [];
                  }
                }
                setReceiveBatches(initBatches);
                setReceiveModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800"
            >
              <PackageCheck className="h-3.5 w-3.5" />
              Receive Stock
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}
      {successMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Metadata & Financial Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Purchase Details & Audit Trail
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-xs">
            <div>
              <div className="text-slate-500">Supplier</div>
              <div className="font-medium text-slate-900 mt-0.5">
                {purchase.supplierName || 'No Supplier'}
              </div>
              {purchase.supplierPhone && (
                <div className="text-slate-500 font-mono">{purchase.supplierPhone}</div>
              )}
            </div>
            <div>
              <div className="text-slate-500">Supplier Invoice #</div>
              <div className="font-mono font-medium text-slate-900 mt-0.5">
                {purchase.supplierInvoiceNumber || '—'}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Purchase Date</div>
              <div className="font-medium text-slate-900 mt-0.5">
                {formatDateKarachi(purchase.purchaseDate)}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Created By</div>
              <div className="font-medium text-slate-900 mt-0.5">{purchase.createdByName}</div>
              <div className="text-slate-400">{formatDateTimeKarachi(purchase.createdAt)}</div>
            </div>
            {purchase.receivedAt && (
              <div>
                <div className="text-slate-500">Received By</div>
                <div className="font-medium text-emerald-800 mt-0.5">
                  {purchase.receivedByName || 'Owner'}
                </div>
                <div className="text-slate-400">{formatDateTimeKarachi(purchase.receivedAt)}</div>
              </div>
            )}
            {purchase.cancelledAt && (
              <div>
                <div className="text-slate-500">Cancelled By</div>
                <div className="font-medium text-rose-700 mt-0.5">
                  {purchase.cancelledByName || 'Owner'}
                </div>
                <div className="text-slate-400">{formatDateTimeKarachi(purchase.cancelledAt)}</div>
              </div>
            )}
          </div>
          {purchase.cancelReason && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
              <strong>Cancellation Reason:</strong> {purchase.cancelReason}
            </div>
          )}
          {purchase.notes && (
            <div className="border-t border-slate-100 pt-3 text-xs text-slate-600">
              <span className="font-medium text-slate-700">Notes:</span> {purchase.notes}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-2.5 text-sm">
          <h3 className="font-display text-sm font-semibold text-slate-900 mb-2">
            Financial Summary
          </h3>
          <div className="flex justify-between text-slate-600 text-xs">
            <span>Items Subtotal</span>
            <span className="font-mono tabular-nums">{formatPKR(purchase.subtotalPaisa)}</span>
          </div>
          <div className="flex justify-between text-slate-600 text-xs">
            <span>Purchase Discount</span>
            <span className="font-mono tabular-nums text-emerald-700">
              -{formatPKR(purchase.discountAmountPaisa)}
            </span>
          </div>
          <div className="flex justify-between text-slate-600 text-xs">
            <span>Freight / Additional Charges</span>
            <span className="font-mono tabular-nums">
              +{formatPKR(purchase.additionalExpensesPaisa)}
            </span>
          </div>
          <div className="border-t border-slate-200 pt-2 flex justify-between font-semibold text-slate-900">
            <span>Grand Total</span>
            <span className="font-mono tabular-nums">{formatPKR(purchase.totalAmountPaisa)}</span>
          </div>
          <div className="flex justify-between text-xs text-emerald-800">
            <span>Total Paid</span>
            <span className="font-mono tabular-nums font-medium">
              {formatPKR(purchase.paidAmountPaisa)}
            </span>
          </div>
          <div className="flex justify-between text-xs font-semibold">
            <span className="text-slate-700">Remaining Payable</span>
            <span
              className={`font-mono tabular-nums ${
                purchase.amountDuePaisa > 0 && purchase.purchaseStatus !== 'cancelled'
                  ? 'text-rose-700'
                  : 'text-slate-600'
              }`}
            >
              {formatPKR(
                purchase.purchaseStatus === 'cancelled' ? 0 : purchase.amountDuePaisa
              )}
            </span>
          </div>
        </div>
      </div>

      {/* Line Items Snapshot Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Purchased Items ({items.length})
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Product (Snapshot)</th>
                <th className="px-4 py-3">SKU</th>
                <th className="px-4 py-3 text-right">Quantity</th>
                <th className="px-4 py-3 text-right">Unit Cost</th>
                <th className="px-4 py-3 text-right">Item Discount</th>
                <th className="px-5 py-3 text-right">Line Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50">
                  <td className="px-5 py-3">
                    <button
                      type="button"
                      onClick={() => onNavigate(`${base}/products/${item.productId}`)}
                      className="font-medium text-slate-900 hover:text-blue-700 text-left"
                    >
                      {item.productName}
                    </button>
                    {item.batches && item.batches.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {item.batches.map((b) => (
                          <span
                            key={b.id}
                            className="inline-flex items-center rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] text-slate-600"
                          >
                            {b.batchNumber} ({formatQty(b.quantity)}
                            {b.expiryDate ? ` · Exp ${formatDateKarachi(b.expiryDate)}` : ''})
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-500">{item.sku}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">
                    {formatQty(item.quantity)} <span className="text-xs text-slate-400">{item.unit}</span>
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">
                    {formatPKR(item.purchasePricePaisa)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-500">
                    {formatPKR(item.discountAmountPaisa)}
                  </td>
                  <td className="px-5 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                    {formatPKR(item.lineTotalPaisa)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Purchase Payments & Payable Settlement */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Supplier Payment Ledger ({payments.length})
            </h3>
          </div>
          <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
            {payments.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No supplier payments recorded for this purchase yet.
              </div>
            ) : (
              payments.map((pay) => (
                <div key={pay.id} className="px-5 py-3 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-mono font-semibold text-slate-900">
                      {pay.paymentNumber} ·{' '}
                      <span className="capitalize font-sans font-medium">
                        {pay.entryType} ({formatPurchasePaymentMethod(pay.paymentMethod)})
                      </span>
                    </div>
                    <div className="text-slate-500">
                      {formatDateTimeKarachi(pay.paidAt)} · {pay.recordedByName || 'Owner'}
                      {pay.referenceNumber ? ` · Ref: ${pay.referenceNumber}` : ''}
                    </div>
                    {pay.notes && <div className="text-slate-500 mt-0.5">{pay.notes}</div>}
                  </div>
                  <div
                    className={`font-mono font-semibold tabular-nums ${
                      pay.amountPaisa < 0 ? 'text-rose-700' : 'text-emerald-800'
                    }`}
                  >
                    {formatPKR(pay.amountPaisa)}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-center gap-2">
            <CreditCard className="h-4 w-4 text-slate-500" />
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Record Supplier Payment / Adjustment
            </h3>
          </div>

          {!isReceived ? (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
              Payments can only be recorded after a purchase is received.
            </div>
          ) : (
            <form onSubmit={handleRecordPayment} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Entry Type
                  </label>
                  <select
                    value={entryType}
                    onChange={(e) =>
                      setEntryType(e.target.value as 'payment' | 'reversal' | 'adjustment')
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                  >
                    <option value="payment">Supplier Payment</option>
                    <option value="adjustment">Additional Settlement</option>
                    <option value="reversal">Payment Reversal (-)</option>
                  </select>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-medium text-slate-700">Amount (PKR)</label>
                    {entryType !== 'reversal' && purchase.amountDuePaisa > 0 && (
                      <button
                        type="button"
                        onClick={() => setPayAmountPkr((purchase.amountDuePaisa / 100).toFixed(2))}
                        className="text-[11px] font-medium text-blue-700 hover:underline"
                      >
                        Fill Due
                      </button>
                    )}
                  </div>
                  <input
                    type="number"
                    required
                    min={0.01}
                    step="0.01"
                    value={payAmountPkr}
                    onChange={(e) => setPayAmountPkr(e.target.value)}
                    placeholder="0.00"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Payment Method
                  </label>
                  <select
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value as PurchasePaymentMethod)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                  >
                    {PURCHASE_PAYMENT_METHODS.map((m) => (
                      <option key={m} value={m}>
                        {PURCHASE_PAYMENT_METHOD_LABELS[m]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Payment Date
                  </label>
                  <input
                    type="date"
                    value={payDate}
                    onChange={(e) => setPayDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Reference # (Optional)
                  </label>
                  <input
                    type="text"
                    value={payRef}
                    onChange={(e) => setPayRef(e.target.value)}
                    placeholder="Cheque / Transfer #"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Notes (Optional)
                  </label>
                  <input
                    type="text"
                    value={payNotes}
                    onChange={(e) => setPayNotes(e.target.value)}
                    placeholder="Settlement note"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
              </div>

              <p className="text-[11px] text-slate-500">
                Purchase payments settle supplier payables for inventory acquisition and are kept
                strictly separate from operating expenses.
              </p>

              <button
                type="submit"
                disabled={recordingPayment}
                className="w-full rounded-lg bg-blue-700 py-2.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
              >
                {recordingPayment ? 'Recording Entry...' : 'Record Payment Entry'}
              </button>
            </form>
          )}
        </div>
      </div>

      {/* Receive Draft Modal */}
      {receiveModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <form
            onSubmit={handleReceive}
            className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-lg"
          >
            <h3 className="font-display text-base font-semibold text-slate-900">
              Receive Purchase {purchase.purchaseNumber}
            </h3>
            <p className="text-xs text-slate-600">
              Receiving this draft will add{' '}
              {formatQty(items.reduce((s, i) => addQty(s, i.quantity), 0))} units into
              stock, recalculate Weighted Average Cost, and lock this purchase against editing.
            </p>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex justify-between text-xs font-mono">
              <span>Grand Total Payable</span>
              <span className="font-semibold text-slate-900">
                {formatPKR(purchase.totalAmountPaisa)}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-medium text-slate-700">Paid Now (PKR)</label>
                  <button
                    type="button"
                    onClick={() => setReceivePaidPkr((purchase.totalAmountPaisa / 100).toFixed(2))}
                    className="text-[11px] font-medium text-blue-700 hover:underline"
                  >
                    Pay Full
                  </button>
                </div>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={receivePaidPkr}
                  onChange={(e) => setReceivePaidPkr(e.target.value)}
                  placeholder="0.00 (Unpaid)"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Payment Method
                </label>
                <select
                  value={receiveMethod}
                  onChange={(e) => setReceiveMethod(e.target.value as PurchasePaymentMethod)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                >
                  {PURCHASE_PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {PURCHASE_PAYMENT_METHOD_LABELS[m]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Payment Reference (Optional)
              </label>
              <input
                type="text"
                value={receiveRef}
                onChange={(e) => setReceiveRef(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>

            {/* Item Batch & Expiry Verification */}
            <div className="space-y-2.5 border-t border-slate-100 pt-3">
              <div className="text-xs font-semibold text-slate-800">
                Batch &amp; Expiry Allocations on Receipt
              </div>
              {items.map((item) => {
                const list = receiveBatches[item.id] || [];
                return (
                  <div key={item.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div>
                        <span className="font-medium text-slate-900">{item.productName}</span>
                        <span className="ml-2 font-mono text-slate-500">
                          Total Qty: {formatQty(item.quantity)} {item.unit}
                        </span>
                        {item.expiryTrackingEnabled && (
                          <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                            Expiry Required
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setReceiveBatches((prev) => ({
                            ...prev,
                            [item.id]: [
                              ...(prev[item.id] || []),
                              {
                                batchNumber: `PUR-${purchase.purchaseNumber}-${item.id}-${(prev[item.id]?.length || 0) + 1}`,
                                manufacturingDate: '',
                                expiryDate: '',
                                quantity:
                                  (prev[item.id]?.length || 0) === 0 ? String(item.quantity) : '1',
                              },
                            ],
                          }))
                        }
                        className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                      >
                        <Plus className="h-3 w-3" />
                        Add Batch
                      </button>
                    </div>
                    {list.length === 0 ? (
                      <div className="text-[11px] text-slate-500">
                        Auto-assigned default batch on receipt unless customized.
                      </div>
                    ) : (
                      list.map((b, bi) => (
                        <div key={bi} className="grid grid-cols-2 sm:grid-cols-12 gap-1.5 items-center">
                          <input
                            type="text"
                            value={b.batchNumber}
                            onChange={(e) =>
                              setReceiveBatches((prev) => ({
                                ...prev,
                                [item.id]: prev[item.id].map((r, ri) =>
                                  ri === bi ? { ...r, batchNumber: e.target.value } : r
                                ),
                              }))
                            }
                            placeholder="Batch #"
                            className="sm:col-span-4 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs"
                          />
                          <input
                            type="date"
                            title="Mfg Date"
                            value={b.manufacturingDate}
                            onChange={(e) =>
                              setReceiveBatches((prev) => ({
                                ...prev,
                                [item.id]: prev[item.id].map((r, ri) =>
                                  ri === bi ? { ...r, manufacturingDate: e.target.value } : r
                                ),
                              }))
                            }
                            className="sm:col-span-3 rounded border border-slate-300 bg-white px-1.5 py-1 text-xs"
                          />
                          <input
                            type="date"
                            title="Expiry Date"
                            value={b.expiryDate}
                            onChange={(e) =>
                              setReceiveBatches((prev) => ({
                                ...prev,
                                [item.id]: prev[item.id].map((r, ri) =>
                                  ri === bi ? { ...r, expiryDate: e.target.value } : r
                                ),
                              }))
                            }
                            className="sm:col-span-3 rounded border border-slate-300 bg-white px-1.5 py-1 text-xs"
                          />
                          <div className="sm:col-span-2 flex items-center gap-1">
                            <input
                              type="number"
                              min={0.001}
                              max={1000000}
                              step="any"
                              value={b.quantity}
                              onChange={(e) =>
                                setReceiveBatches((prev) => ({
                                  ...prev,
                                  [item.id]: prev[item.id].map((r, ri) =>
                                    ri === bi ? { ...r, quantity: e.target.value } : r
                                  ),
                                }))
                              }
                              className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setReceiveBatches((prev) => ({
                                  ...prev,
                                  [item.id]: prev[item.id].filter((_, ri) => ri !== bi),
                                }))
                              }
                              className="text-slate-400 hover:text-rose-600 p-0.5"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setReceiveModalOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={receiving}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
              >
                {receiving ? 'Receiving...' : 'Confirm & Receive Stock'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Cancel Draft Modal */}
      {cancelModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <form
            onSubmit={handleCancel}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-lg"
          >
            <h3 className="font-display text-base font-semibold text-slate-900">
              Cancel Draft {purchase.purchaseNumber}?
            </h3>
            <p className="text-xs text-slate-600">
              Cancelling this draft marks it permanently cancelled without touching stock levels.
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Cancellation Reason
              </label>
              <input
                type="text"
                required
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="e.g. Supplier out of stock or order replaced"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCancelModalOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Keep Draft
              </button>
              <button
                type="submit"
                className="rounded-lg bg-rose-700 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-800"
              >
                Continue to Password Verification
              </button>
            </div>
          </form>
        </div>
      )}

      <OwnerPasswordConfirmModal
        open={confirmCancelAuthOpen}
        title={`Authorize Cancel Draft ${purchase.purchaseNumber}`}
        description="Cancelling this draft purchase marks it void permanently without changing inventory."
        actionLabel="Cancel Draft Purchase"
        danger
        actionType="void"
        entityType="purchase"
        entityId={purchaseId}
        onConfirm={executeAuthorizedCancel}
        onClose={() => setConfirmCancelAuthOpen(false)}
      />
    </div>
  );
};
