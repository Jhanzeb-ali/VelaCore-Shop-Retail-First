import React, { useEffect, useState } from 'react';
import { ArrowLeft, Ban, FileText, Printer, Receipt, RotateCcw, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi, formatPKR, makeIdempotencyKey } from '../lib/format.ts';
import type { UdharChargeCalculation } from '../shared/udhar.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { SalesInvoicePrint, type PrintableOrderItem } from '../components/PrintViews.tsx';
import { DetailPageSkeleton } from '../components/Loaders.tsx';
import { OwnerPasswordConfirmModal } from '../components/OwnerPasswordConfirmModal.tsx';
import { formatQty, subQty } from '../shared/catalog.ts';

interface OrderDetailResponse {
  order: {
    id: number;
    orderNumber: string;
    invoiceNumber: string;
    customerId: number;
    customerName: string;
    customerPhone: string | null;
    customerCnic?: string | null;
    sellerId: number;
    sellerName: string;
    subtotalPaisa: number;
    discountPaisa: number;
    discountType?: string | null;
    discountReason?: string | null;
    extraChargesPaisa: number;
    grandTotalPaisa: number;
    paidAmountPaisa: number;
    returnedAmountPaisa: number;
    totalRefundedPaisa?: number;
    netAmountPaisa: number;
    remainingBalancePaisa: number;
    paymentStatus: string;
    paymentMethodSummary?: string | null;
    returnStatus: string;
    orderStatus: 'completed' | 'cancelled';
    cancelReason?: string | null;
    cancelledAt?: string | null;
    notes: string | null;
    createdAt: string;
    udharFeeChargedPaisa?: number;
    udharFeePaidPaisa?: number;
    udharFeeWaivedPaisa?: number;
    udhar?: UdharChargeCalculation;
    cogsSummary?: {
      totalCostPaisa: number;
      estimatedGrossMarginPaisa: number;
    };
  };
  invoice?: {
    id: number;
    invoiceNumber: string;
    invoiceStatus: string;
    reprintCount: number;
    issuedAt: string;
  } | null;
  receipts?: Array<{
    id: number;
    receiptNumber: string;
    paymentId: number;
    amountReceivedPaisa: number;
    paymentMethod: string;
    remainingBalanceAfterPaisa: number;
    receivedAt: string;
  }>;
  items: Array<
    PrintableOrderItem & {
      remainingQty?: number;
      lineDiscountPaisa?: number;
      unitPurchaseCostPaisa?: number;
      totalCostSnapshotPaisa?: number;
      batchAllocations?: Array<{
        id: number;
        batchId: number;
        batchNumberSnapshot: string;
        expiryDateSnapshot: string | null;
        quantityAllocated: number;
        returnedQuantity: number;
      }>;
    }
  >;
  returns: Array<{
    id: number;
    returnNumber: string;
    reason: string;
    reasonNote?: string | null;
    refundMethod: string;
    refundStatus?: string;
    totalRefundPaisa: number;
    refundedAmountPaisa?: number;
    remainingRefundablePaisa?: number;
    flaggedForReview: boolean;
    sellerName: string;
    createdAt: string;
  }>;
  payments: Array<{
    id: number;
    paymentNumber: string;
    paymentMethod: string;
    transactionType: string;
    entryType?: string;
    amountPaisa: number;
    lateFeePortionPaisa?: number;
    referenceNumber?: string | null;
    notes: string | null;
    userName: string;
    createdAt: string;
  }>;
}

export const OrderDetailPage: React.FC<{
  orderId: number;
  onNavigate: (path: string) => void;
}> = ({ orderId, onNavigate }) => {
  const { user, settings } = useAuth();
  const isOwner = user?.role === 'owner';

  const [data, setData] = useState<OrderDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showPrint, setShowPrint] = useState(false);

  // Follow-up payment form
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('Cash');
  const [payEntryType, setPayEntryType] = useState<'payment' | 'reversal'>('payment');
  const [payReference, setPayReference] = useState('');
  const [payNotes, setPayNotes] = useState('');
  const [waiveLateFee, setWaiveLateFee] = useState(false);
  const [payIdemKey, setPayIdemKey] = useState(() => makeIdempotencyKey('ordpay'));
  const [paying, setPaying] = useState(false);

  // Owner cancel order modal + password confirmation
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [confirmCancelAuthOpen, setConfirmCancelAuthOpen] = useState(false);
  const [issuingReceiptId, setIssuingReceiptId] = useState<number | null>(null);

  const loadOrder = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<OrderDetailResponse>(`/api/orders/${orderId}`);
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load order');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadOrder();
  }, [orderId]);

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    setPaying(true);
    setError(null);
    try {
      await apiFetch(`/api/orders/${orderId}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: payIdemKey,
          amountPkr: Number(payAmount),
          entryType: payEntryType,
          paymentMethod: payMethod,
          referenceNumber: payReference.trim() || null,
          notes: payNotes.trim() || null,
          waiveLateFee: isOwner && payEntryType === 'payment' ? waiveLateFee : false,
        }),
      });
      setPayAmount('');
      setPayReference('');
      setPayNotes('');
      setWaiveLateFee(false);
      setPayEntryType('payment');
      setPayIdemKey(makeIdempotencyKey('ordpay'));
      await loadOrder();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Payment recording failed');
    } finally {
      setPaying(false);
    }
  };

  const handleCancelOrder = (e: React.FormEvent) => {
    e.preventDefault();
    if (cancelReason.trim().length < 3) {
      setError('Enter a cancellation reason (at least 3 characters).');
      return;
    }
    setShowCancelModal(false);
    setConfirmCancelAuthOpen(true);
  };

  const executeAuthorizedCancelOrder = async (confirmationToken: string) => {
    setError(null);
    await apiFetch(`/api/orders/${orderId}/cancel`, {
      method: 'POST',
      headers: { 'X-Owner-Action-Token': confirmationToken },
      body: JSON.stringify({ reason: cancelReason.trim() }),
    });
    setCancelReason('');
    await loadOrder();
  };

  if (loading) {
    return <DetailPageSkeleton />;
  }

  if (error && !data) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700">
        {error}
      </div>
    );
  }

  const handleIssueOrViewReceipt = async (paymentId: number, existingReceiptId?: number) => {
    if (existingReceiptId) {
      onNavigate(
        isOwner ? `/owner/payment-receipts/${existingReceiptId}` : `/seller/payment-receipts/${existingReceiptId}`
      );
      return;
    }
    setIssuingReceiptId(paymentId);
    setError(null);
    try {
      const res = await apiFetch<{ receipt: { id: number } }>('/api/payment-receipts/issue', {
        method: 'POST',
        body: JSON.stringify({ paymentId }),
      });
      onNavigate(
        isOwner ? `/owner/payment-receipts/${res.receipt.id}` : `/seller/payment-receipts/${res.receipt.id}`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to issue payment receipt');
    } finally {
      setIssuingReceiptId(null);
    }
  };

  if (!data) return null;
  const { order, invoice, receipts = [], items, returns, payments } = data;
  const isCancelled = order.orderStatus === 'cancelled';

  return (
    <div className="space-y-6">
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => onNavigate(isOwner ? '/owner/orders' : '/seller/orders')}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Orders
        </button>

        <div className="flex flex-wrap items-center gap-2">
          {!isCancelled && order.returnStatus !== 'full' && (
            <button
              type="button"
              onClick={() =>
                onNavigate(
                  `${isOwner ? '/owner/returns' : '/seller/returns'}?q=${encodeURIComponent(
                    order.invoiceNumber
                  )}`
                )
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Process Return
            </button>
          )}
          {isOwner && !isCancelled && order.returnStatus === 'none' && (
            <button
              type="button"
              onClick={() => setShowCancelModal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100"
            >
              <Ban className="h-3.5 w-3.5" />
              Cancel Order
            </button>
          )}
          {invoice?.id && (
            <button
              type="button"
              onClick={() =>
                onNavigate(isOwner ? `/owner/invoices/${invoice.id}` : `/seller/invoices/${invoice.id}`)
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800"
            >
              <FileText className="h-3.5 w-3.5" />
              Invoice Preview & PDF
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowPrint(!showPrint)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Printer className="h-3.5 w-3.5" />
            {showPrint ? 'Hide Quick Print' : 'Quick Print'}
          </button>
        </div>
      </div>

      {isCancelled && (
        <div className="no-print rounded-xl border border-rose-200 bg-rose-50 px-5 py-4 text-sm text-rose-800">
          <div className="font-semibold">This order was cancelled</div>
          <div className="text-xs mt-1">
            Reason: {order.cancelReason || 'Cancelled by Shop Owner'}
            {order.cancelledAt ? ` · ${formatDateTimeKarachi(order.cancelledAt)}` : ''} — Sold
            inventory has been restored to stock.
          </div>
        </div>
      )}

      {error && (
        <div className="no-print rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}

      {showPrint && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
          <SalesInvoicePrint order={order} items={items} settings={settings} />
        </div>
      )}

      {/* Order Summary Cards */}
      <div className="no-print grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Original Total</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
            {formatPKR(order.grandTotalPaisa)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Total Returned</div>
          <div className="mt-1 font-mono text-lg font-semibold text-rose-700 tabular-nums">
            {formatPKR(order.returnedAmountPaisa)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Net Order Amount</div>
          <div className="mt-1 font-mono text-lg font-semibold text-blue-700 tabular-nums">
            {formatPKR(order.netAmountPaisa)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Paid So Far</div>
          <div className="mt-1 font-mono text-lg font-semibold text-emerald-700 tabular-nums">
            {formatPKR(order.paidAmountPaisa)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Remaining Balance</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
            {formatPKR(order.remainingBalancePaisa)}
          </div>
          {(order.udhar?.outstandingLateFeePaisa ?? 0) > 0 && (
            <div className="text-[11px] font-mono font-semibold text-rose-700 mt-0.5">
              +{formatPKR(order.udhar!.outstandingLateFeePaisa)} late fee
            </div>
          )}
        </div>
      </div>

      {/* Udhar Grace / Late Charge Status Banner */}
      {!isCancelled && order.udhar?.isUdhar && (
        <div
          className={`no-print rounded-xl border px-5 py-4 text-xs flex flex-wrap items-center justify-between gap-3 ${
            order.udhar.isOverdue
              ? 'border-rose-200 bg-rose-50/70 text-rose-900'
              : 'border-amber-200 bg-amber-50/70 text-amber-900'
          }`}
        >
          <div className="space-y-0.5">
            <div className="font-semibold text-sm">
              {order.udhar.isOverdue
                ? `Udhar Overdue — ${order.udhar.overdueDays} day(s) past grace period`
                : `Udhar Within Free Grace Period (${order.udhar.graceRemainingDays} of ${order.udhar.graceDays} days remaining)`}
            </div>
            <div>
              Sold: <span className="font-mono">{order.udhar.soldYmd}</span> · Grace Due Date:{' '}
              <span className="font-mono">{order.udhar.dueDateYmd}</span> · Rule:{' '}
              {order.udhar.policyEnabled
                ? `${order.udhar.chargePercent}% ${order.udhar.chargeFrequency} after ${order.udhar.graceDays}d`
                : 'Late fees paused by Owner'}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums text-right">
            <div>
              <div className="text-[11px] opacity-75">Accrued Late Fee</div>
              <div className="text-sm font-bold">
                {formatPKR(order.udhar.outstandingLateFeePaisa)}
              </div>
            </div>
            <div>
              <div className="text-[11px] opacity-75">Total Collectible</div>
              <div className="text-sm font-bold">
                {formatPKR(order.udhar.totalPayableWithFeePaisa)}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Owner-only Cost & Margin Summary */}
      {isOwner && order.cogsSummary && !isCancelled && (
        <div className="no-print rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
          <div className="text-slate-500 font-medium">
            Owner Cost Snapshot (WAC at Sale Time)
          </div>
          <div className="flex items-center gap-6">
            <div>
              <span className="text-slate-500">COGS: </span>
              <span className="font-mono font-semibold text-slate-900 tabular-nums">
                {formatPKR(order.cogsSummary.totalCostPaisa)}
              </span>
            </div>
            <div>
              <span className="text-slate-500">Est. Gross Margin: </span>
              <span
                className={`font-mono font-semibold tabular-nums ${
                  order.cogsSummary.estimatedGrossMarginPaisa >= 0
                    ? 'text-emerald-700'
                    : 'text-rose-700'
                }`}
              >
                {formatPKR(order.cogsSummary.estimatedGrossMarginPaisa)}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Original Sale Metadata & Items */}
      <div className="no-print rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              {order.orderNumber} · {order.invoiceNumber}
            </h2>
            <div className="text-xs text-slate-500 mt-0.5">
              Customer: {order.customerName}
              {order.customerPhone ? ` (${order.customerPhone})` : ''}
              {order.customerCnic ? ` · CNIC: ${order.customerCnic}` : ''} · Shopkeeper:{' '}
              {order.sellerName} · {formatDateTimeKarachi(order.createdAt)}
            </div>
            {order.discountPaisa > 0 && order.discountReason && (
              <div className="text-xs text-slate-500 mt-0.5">
                Discount Note: {order.discountReason}
              </div>
            )}
          </div>
          <div className="text-xs font-medium text-slate-600 capitalize">
            Order: {order.orderStatus} · Payment: {order.paymentStatus} · Returns:{' '}
            {order.returnStatus}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Product</th>
                <th className="px-4 py-3 text-right">Orig. Qty</th>
                <th className="px-4 py-3 text-right">Returned Qty</th>
                <th className="px-4 py-3 text-right">Remaining</th>
                <th className="px-4 py-3 text-right">Unit Price (Snapshot)</th>
                {isOwner && <th className="px-4 py-3 text-right">Unit Cost (WAC)</th>}
                <th className="px-4 py-3 text-right">Discount</th>
                <th className="px-5 py-3 text-right">Net Line Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item) => {
                const remaining =
                  item.remainingQty ?? Math.max(0, subQty(item.quantity, item.returnedQty || 0));
                return (
                  <tr key={item.id}>
                    <td className="px-5 py-3">
                      <div className="font-medium text-slate-900">{item.productNameSnapshot}</div>
                      <div className="text-xs font-mono text-slate-500">
                        {item.skuSnapshot} · {item.unitSnapshot}
                      </div>
                      {item.batchAllocations && item.batchAllocations.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {item.batchAllocations.map((b) => (
                            <span
                              key={b.id}
                              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-mono text-slate-600"
                            >
                              Batch {b.batchNumberSnapshot}: {formatQty(b.quantityAllocated)} unit(s)
                              {b.expiryDateSnapshot ? ` · Exp ${b.expiryDateSnapshot}` : ''}
                              {b.returnedQuantity > 0 ? ` (${formatQty(b.returnedQuantity)} ret)` : ''}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{formatQty(item.quantity)}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-rose-700">
                      {formatQty(item.returnedQty || 0)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                      {formatQty(remaining)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      {formatPKR(item.unitSellingPricePaisa)}
                    </td>
                    {isOwner && (
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-500">
                        {item.unitPurchaseCostPaisa !== undefined
                          ? formatPKR(item.unitPurchaseCostPaisa)
                          : '—'}
                      </td>
                    )}
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-500">
                      {item.allocatedDiscountPaisa
                        ? `-${formatPKR(item.allocatedDiscountPaisa)}`
                        : '—'}
                    </td>
                    <td className="px-5 py-3 text-right font-mono font-medium tabular-nums">
                      {formatPKR(item.netLineTotalPaisa ?? item.lineSubtotalPaisa)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Record Balance Payment / Owner Reversal */}
      {!isCancelled &&
        (order.remainingBalancePaisa > 0 ||
          (order.udhar?.outstandingLateFeePaisa ?? 0) > 0 ||
          (isOwner && order.paidAmountPaisa > 0)) && (
          <form
            onSubmit={handleRecordPayment}
            className="no-print rounded-xl border border-blue-200 bg-blue-50/40 p-5 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                {payEntryType === 'reversal'
                  ? 'Record Payment Reversal (Owner)'
                  : order.remainingBalancePaisa > 0 || (order.udhar?.outstandingLateFeePaisa ?? 0) > 0
                  ? `Collect Payment (Principal: ${formatPKR(order.remainingBalancePaisa)}${
                      (order.udhar?.outstandingLateFeePaisa ?? 0) > 0 && !waiveLateFee
                        ? ` + Late Fee: ${formatPKR(order.udhar!.outstandingLateFeePaisa)} = Total: ${formatPKR(
                            order.udhar!.totalPayableWithFeePaisa
                          )}`
                        : ''
                    })`
                  : 'Order Payment Adjustment'}
              </h3>
              {isOwner && order.paidAmountPaisa > 0 && (
                <div className="flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs">
                  {(order.remainingBalancePaisa > 0 ||
                    (order.udhar?.outstandingLateFeePaisa ?? 0) > 0) && (
                    <button
                      type="button"
                      onClick={() => setPayEntryType('payment')}
                      className={`px-3 py-1 rounded-md font-medium ${
                        payEntryType === 'payment'
                          ? 'bg-blue-700 text-white'
                          : 'text-slate-600'
                      }`}
                    >
                      Collect Payment
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setPayEntryType('reversal')}
                    className={`px-3 py-1 rounded-md font-medium ${
                      payEntryType === 'reversal'
                        ? 'bg-rose-700 text-white'
                        : 'text-slate-600'
                    }`}
                  >
                    Record Reversal
                  </button>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Amount (PKR)
                </label>
                <input
                  type="number"
                  required
                  min={0.01}
                  max={
                    payEntryType === 'reversal'
                      ? order.paidAmountPaisa / 100
                      : (waiveLateFee
                          ? order.remainingBalancePaisa
                          : order.udhar?.totalPayableWithFeePaisa ?? order.remainingBalancePaisa) /
                        100
                  }
                  step="0.01"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  placeholder="Amount in PKR"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Method</label>
                <select
                  value={payMethod}
                  onChange={(e) => setPayMethod(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  {(settings?.paymentMethods || ['Cash', 'Bank Transfer', 'Digital Payment']).map(
                    (m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    )
                  )}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Reference # (optional)
                </label>
                <input
                  type="text"
                  value={payReference}
                  onChange={(e) => setPayReference(e.target.value)}
                  placeholder="Receipt / Bank Ref"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs"
                />
              </div>
              <button
                type="submit"
                disabled={paying}
                className={`rounded-lg px-5 py-2 text-sm font-medium text-white disabled:opacity-60 ${
                  payEntryType === 'reversal'
                    ? 'bg-rose-700 hover:bg-rose-800'
                    : 'bg-blue-700 hover:bg-blue-800'
                }`}
              >
                {paying
                  ? 'Saving...'
                  : payEntryType === 'reversal'
                  ? 'Confirm Reversal'
                  : 'Record Payment'}
              </button>
            </div>

            {isOwner &&
              payEntryType === 'payment' &&
              (order.udhar?.outstandingLateFeePaisa ?? 0) > 0 && (
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={waiveLateFee}
                    onChange={(e) => setWaiveLateFee(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700"
                  />
                  Waive accrued late fee ({formatPKR(order.udhar!.outstandingLateFeePaisa)}) — Owner
                  Only
                </label>
              )}

            <input
              type="text"
              value={payNotes}
              onChange={(e) => setPayNotes(e.target.value)}
              placeholder="Optional payment note..."
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs"
            />
          </form>
        )}

      {/* Linked Returns & Payment Ledger Timeline */}
      <div className="no-print grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Linked Return Transactions ({returns.length})
            </h3>
          </div>
          {returns.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500">
              No returns have been processed against this order.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {returns.map((r) => (
                <div
                  key={r.id}
                  onClick={() =>
                    onNavigate(isOwner ? `/owner/returns/${r.id}` : `/seller/returns/${r.id}`)
                  }
                  className="px-5 py-3 flex items-center justify-between hover:bg-slate-50 cursor-pointer"
                >
                  <div>
                    <div className="font-mono text-xs font-semibold text-rose-700">
                      {r.returnNumber}
                    </div>
                    <div className="text-xs text-slate-500">
                      {r.reason} · By {r.sellerName} · {formatDateTimeKarachi(r.createdAt)}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-mono text-sm font-semibold text-rose-700 tabular-nums">
                      -{formatPKR(r.totalRefundPaisa)}
                    </div>
                    <div className="text-[11px] text-slate-500 capitalize">
                      {r.refundStatus === 'refunded'
                        ? `Refunded (${r.refundMethod.replace('_', ' ')})`
                        : r.refundStatus === 'partial'
                        ? `Partial (${formatPKR(r.refundedAmountPaisa || 0)} paid)`
                        : 'Refund Pending'}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Payment & Refund Ledger ({payments.length})
            </h3>
          </div>
          {payments.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500">No payments recorded.</div>
          ) : (
            <div className="divide-y divide-slate-100">
              {payments.map((p) => {
                const isDebit =
                  p.transactionType === 'refund' ||
                  p.transactionType === 'store_credit' ||
                  p.transactionType === 'payment_reversal' ||
                  p.entryType === 'reversal';
                const linkedReceipt = receipts.find((r) => r.paymentId === p.id);
                const canHaveReceipt = !isDebit && (p.entryType === 'payment' || !p.entryType);
                return (
                  <div key={p.id} className="px-5 py-3 flex items-center justify-between gap-3">
                    <div>
                      <div className="font-mono text-xs font-medium text-slate-900">
                        {p.paymentNumber} · {p.transactionType.replace(/_/g, ' ')}
                      </div>
                      <div className="text-xs text-slate-500">
                        {p.paymentMethod}
                        {p.referenceNumber ? ` · Ref: ${p.referenceNumber}` : ''} · {p.userName}{' '}
                        · {formatDateTimeKarachi(p.createdAt)}
                      </div>
                      {p.notes && <div className="text-[11px] text-slate-400">{p.notes}</div>}
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      {canHaveReceipt && (
                        <button
                          type="button"
                          disabled={issuingReceiptId === p.id}
                          onClick={() => handleIssueOrViewReceipt(p.id, linkedReceipt?.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                        >
                          <Receipt className="h-3 w-3" />
                          {issuingReceiptId === p.id
                            ? 'Issuing...'
                            : linkedReceipt
                            ? linkedReceipt.receiptNumber
                            : 'Receipt'}
                        </button>
                      )}
                      <div className="text-right">
                        <div
                          className={`font-mono text-sm font-semibold tabular-nums ${
                            isDebit ? 'text-rose-700' : 'text-emerald-700'
                          }`}
                        >
                          {isDebit ? '-' : '+'}
                          {formatPKR(p.amountPaisa)}
                        </div>
                        {(p.lateFeePortionPaisa ?? 0) > 0 && (
                          <div className="text-[10px] font-mono text-amber-700">
                            Incl. {formatPKR(p.lateFeePortionPaisa || 0)} late fee
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Owner Cancel Order Modal */}
      {showCancelModal && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-4">
          <form
            onSubmit={handleCancelOrder}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Cancel Order {order.orderNumber}
              </h3>
              <button
                type="button"
                onClick={() => setShowCancelModal(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Cancelling this order will permanently mark it cancelled, reverse collected order
              payments in the ledger, and restore all sold quantities back into active inventory.
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Cancellation Reason (required)
              </label>
              <textarea
                required
                minLength={3}
                rows={3}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="Explain why this order is being cancelled..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCancelModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Keep Order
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
        title={`Authorize Cancel Order ${order.orderNumber}`}
        description="Cancelling a completed sale voids the invoice, reverses recorded ledger payments, and restores inventory quantities."
        actionLabel="Cancel Order & Restore Stock"
        danger
        actionType="void"
        entityType="order"
        entityId={orderId}
        onConfirm={executeAuthorizedCancelOrder}
        onClose={() => setConfirmCancelAuthOpen(false)}
      />
    </div>
  );
};
