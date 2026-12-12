import React, { useEffect, useState } from 'react';
import { ArrowLeft, Eye, HelpCircle, Receipt } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import { useAuth } from '../context/AuthContext.tsx';
import {
  SalesInvoicePrint,
  type CurrentPaymentStatement,
  type InvoiceLayoutStyle,
  type InvoiceSnapshotRecord,
  type PrintableOrderItem,
  type PrintablePaymentReceipt,
  type PrintPaperSize,
} from '../components/PrintViews.tsx';

interface InvoiceDetailResponse {
  invoice: InvoiceSnapshotRecord;
  items: PrintableOrderItem[];
  currentPaymentStatement: CurrentPaymentStatement;
  receipts: PrintablePaymentReceipt[];
}

export const InvoicePreviewPage: React.FC<{
  invoiceId: number;
  onNavigate: (path: string) => void;
}> = ({ invoiceId, onNavigate }) => {
  const { user, settings } = useAuth();
  const isOwner = user?.role === 'owner';

  const [data, setData] = useState<InvoiceDetailResponse | null>(null);
  const [paperSize, setPaperSize] = useState<PrintPaperSize>('80mm');
  const [layout, setLayout] = useState<InvoiceLayoutStyle>('classic');
  const [showPrintGuide, setShowPrintGuide] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDetail = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<InvoiceDetailResponse>(`/api/invoices/${invoiceId}`);
      setData(res);
      setPaperSize(res.invoice.paperSizeSnapshot || settings?.thermalPaperWidth || '80mm');
      setLayout(res.invoice.layoutSnapshot || settings?.defaultInvoiceLayout || 'classic');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load invoice');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDetail();
  }, [invoiceId]);

  const handleReprintAudit = async (opts: { paperSize: PrintPaperSize; layout: InvoiceLayoutStyle }) => {
    const res = await apiFetch<{ invoice: InvoiceSnapshotRecord }>(
      `/api/invoices/${invoiceId}/reprint`,
      {
        method: 'POST',
        body: JSON.stringify(opts),
      }
    );
    if (res.invoice) {
      setData((prev) => (prev ? { ...prev, invoice: res.invoice } : prev));
    }
  };

  if (loading) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
        Loading invoice snapshot...
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={() => onNavigate(isOwner ? '/owner/invoices' : '/seller/invoices')}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Invoices
        </button>
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700">
          {error || 'Invoice not found'}
        </div>
      </div>
    );
  }

  const { invoice, items, currentPaymentStatement, receipts } = data;

  return (
    <div className="space-y-5">
      {/* Top Bar */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate(isOwner ? '/owner/invoices' : '/seller/invoices')}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="h-4 w-4" />
            All Invoices
          </button>
          <span className="text-slate-300">|</span>
          <button
            type="button"
            onClick={() =>
              onNavigate(isOwner ? `/owner/orders/${invoice.orderId}` : `/seller/orders/${invoice.orderId}`)
            }
            className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-700 hover:underline"
          >
            <Eye className="h-4 w-4" />
            Open Order {invoice.orderNumberSnapshot}
          </button>
        </div>

        <div className="flex items-center gap-3">
          <span className="text-xs font-mono text-slate-500">
            Reprints: {invoice.reprintCount}
            {invoice.lastReprintedAt ? ` · Last: ${formatDateTimeKarachi(invoice.lastReprintedAt)}` : ''}
          </span>
          <button
            type="button"
            onClick={() => setShowPrintGuide((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <HelpCircle className="h-3.5 w-3.5" />
            {showPrintGuide ? 'Hide Print Setup Guide' : 'Printer Setup Guide'}
          </button>
        </div>
      </div>

      {/* Collapsible Thermal & Browser Print Guide */}
      {showPrintGuide && (
        <div className="no-print rounded-xl border border-blue-200 bg-blue-50/50 p-4 text-xs text-slate-700 space-y-2">
          <div className="font-semibold text-slate-900">
            Recommended Browser Print Settings ({paperSize})
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="rounded-lg bg-white border border-slate-200 p-3">
              <div className="font-semibold text-slate-800">1. Thermal Printers (58mm / 80mm)</div>
              <p className="mt-1 text-slate-600 leading-relaxed">
                Select your installed 58mm or 80mm thermal printer driver, set Margins to{' '}
                <strong>None</strong> or <strong>Minimum</strong>, disable{' '}
                <strong>Headers and footers</strong>, and keep Scale at <strong>100%</strong>.
              </p>
            </div>
            <div className="rounded-lg bg-white border border-slate-200 p-3">
              <div className="font-semibold text-slate-800">2. A4 Office Printers</div>
              <p className="mt-1 text-slate-600 leading-relaxed">
                Switch paper selector to <strong>A4</strong>, pick Portrait orientation, Margins{' '}
                <strong>Default</strong>, and disable browser headers/footers for a clean invoice.
              </p>
            </div>
            <div className="rounded-lg bg-white border border-slate-200 p-3">
              <div className="font-semibold text-slate-800">3. Save / Share as PDF</div>
              <p className="mt-1 text-slate-600 leading-relaxed">
                Use <strong>Download PDF ({paperSize})</strong> to save a clean generated PDF
                directly for WhatsApp or email sharing, or choose <strong>Save as PDF</strong> inside
                the browser print dialog.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Main Preview + Payment Receipts Sidebar */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-8">
          <SalesInvoicePrint
            invoice={invoice}
            items={items}
            settings={settings}
            currentPaymentStatement={currentPaymentStatement}
            paperSize={paperSize}
            onPaperSizeChange={setPaperSize}
            layout={layout}
            onLayoutChange={setLayout}
            onAfterPrintAction={handleReprintAudit}
          />
        </div>

        <div className="no-print xl:col-span-4 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Snapshot & Account Summary
            </h3>
            <div className="space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Original Grand Total</span>
                <span className="font-mono font-semibold">{formatPKR(invoice.grandTotalPaisa)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Paid at Issuance</span>
                <span className="font-mono">{formatPKR(invoice.paidAtIssuancePaisa)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Balance at Issuance</span>
                <span className="font-mono">{formatPKR(invoice.balanceAtIssuancePaisa)}</span>
              </div>
              <div className="border-t border-slate-200 pt-2 mt-2 flex justify-between">
                <span className="text-slate-600 font-medium">Current Total Paid</span>
                <span className="font-mono font-semibold text-emerald-700">
                  {formatPKR(currentPaymentStatement.currentPaidPaisa)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600 font-medium">Current Balance Due</span>
                <span className="font-mono font-semibold text-amber-700">
                  {formatPKR(currentPaymentStatement.currentRemainingBalancePaisa)}
                </span>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Payment Receipts ({receipts.length})
              </h3>
              <Receipt className="h-4 w-4 text-slate-400" />
            </div>
            {receipts.length === 0 ? (
              <div className="p-4 text-xs text-slate-500">
                No follow-up payment receipts have been issued for this order yet. Collect balance
                payments from Order Details to generate separate payment receipts.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {receipts.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() =>
                      onNavigate(
                        isOwner ? `/owner/payment-receipts/${r.id}` : `/seller/payment-receipts/${r.id}`
                      )
                    }
                    className="w-full px-4 py-3 text-left flex items-center justify-between hover:bg-slate-50 transition-colors"
                  >
                    <div>
                      <div className="font-mono text-xs font-semibold text-blue-700">
                        {r.receiptNumber}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {r.paymentMethod} · {formatDateTimeKarachi(r.receivedAt)}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="font-mono text-xs font-semibold text-emerald-700">
                        +{formatPKR(r.amountReceivedPaisa)}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        Bal: {formatPKR(r.remainingBalanceAfterPaisa)}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
