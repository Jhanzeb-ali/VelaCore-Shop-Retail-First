import React, { useState } from 'react';
import { Contrast, Download, Palette, Printer } from 'lucide-react';
import { formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import { apiDownload } from '../lib/api.ts';
import { formatQty } from '../shared/catalog.ts';
import type { ShopSettings } from '../context/AuthContext.tsx';
import { QrCodeSvg } from './QrCodeSvg.tsx';

export type PrintPaperSize = '58mm' | '80mm' | 'A4';
export type InvoiceLayoutStyle = 'classic' | 'compact' | 'modern';
export type InvoiceColorMode = 'color' | 'bw';

export interface PrintableOrderItem {
  id: number;
  productNameSnapshot: string;
  skuSnapshot: string;
  unitSnapshot: string;
  quantity: number;
  unitSellingPricePaisa: number;
  lineSubtotalPaisa: number;
  lineDiscountPaisa?: number;
  allocatedDiscountPaisa?: number;
  netLineTotalPaisa?: number;
  returnedQty?: number;
}

export interface PrintableOrder {
  orderNumber: string;
  invoiceNumber: string;
  customerName: string;
  customerPhone?: string | null;
  sellerName: string;
  subtotalPaisa: number;
  discountPaisa: number;
  extraChargesPaisa: number;
  grandTotalPaisa: number;
  paidAmountPaisa: number;
  returnedAmountPaisa?: number;
  paymentStatus: string;
  createdAt: string;
}

export interface InvoiceSnapshotRecord {
  id: number;
  invoiceNumber: string;
  orderId: number;
  orderNumberSnapshot: string;
  invoiceStatus: 'issued' | 'void';
  shopNameSnapshot: string;
  shopAddressSnapshot: string;
  shopPhoneSnapshot: string;
  shopEmailSnapshot: string | null;
  shopLogoUrlSnapshot: string | null;
  invoiceFooterSnapshot: string;
  returnPolicySnapshot: string;
  thankYouMessageSnapshot: string;
  layoutSnapshot: InvoiceLayoutStyle;
  paperSizeSnapshot: PrintPaperSize;
  showSkuSnapshot: boolean;
  showSellerSnapshot: boolean;
  customerNameSnapshot: string;
  customerPhoneSnapshot: string | null;
  sellerNameSnapshot: string;
  subtotalPaisa: number;
  discountPaisa: number;
  extraChargesPaisa: number;
  grandTotalPaisa: number;
  paidAtIssuancePaisa: number;
  balanceAtIssuancePaisa: number;
  paymentStatusAtIssuance: string;
  paymentMethodAtIssuance: string;
  reprintCount: number;
  lastReprintedAt: string | null;
  issuedAt: string;
}

export interface CurrentPaymentStatement {
  orderStatus: string;
  paymentStatus: string;
  returnStatus: string;
  returnedAmountPaisa: number;
  netOrderPaisa: number;
  currentPaidPaisa: number;
  currentRemainingBalancePaisa: number;
  hasPostIssuanceChanges: boolean;
}

export interface PrintablePaymentReceipt {
  id: number;
  receiptNumber: string;
  paymentId: number;
  orderId: number;
  invoiceId: number | null;
  invoiceNumberSnapshot: string;
  orderNumberSnapshot: string;
  customerNameSnapshot: string;
  customerPhoneSnapshot: string | null;
  shopNameSnapshot: string;
  shopAddressSnapshot: string;
  shopPhoneSnapshot: string;
  amountReceivedPaisa: number;
  paymentMethod: string;
  referenceNumber: string | null;
  receivedByNameSnapshot: string;
  remainingBalanceAfterPaisa: number;
  receivedAt: string;
}

function getDynamicPageStyle(paperSize: PrintPaperSize): string {
  if (paperSize === '58mm') {
    return '@media print { @page { size: 58mm auto; margin: 2mm; } }';
  }
  if (paperSize === '80mm') {
    return '@media print { @page { size: 80mm auto; margin: 3mm; } }';
  }
  return '@media print { @page { size: A4 portrait; margin: 10mm; } }';
}

export const SalesInvoicePrint: React.FC<{
  invoice?: InvoiceSnapshotRecord;
  order?: PrintableOrder;
  items: PrintableOrderItem[];
  settings?: ShopSettings | null;
  currentPaymentStatement?: CurrentPaymentStatement;
  paymentMethodLabel?: string;
  paperSize?: PrintPaperSize;
  onPaperSizeChange?: (size: PrintPaperSize) => void;
  layout?: InvoiceLayoutStyle;
  onLayoutChange?: (layout: InvoiceLayoutStyle) => void;
  colorMode?: InvoiceColorMode;
  onColorModeChange?: (mode: InvoiceColorMode) => void;
  showReturnPolicy?: boolean;
  onAfterPrintAction?: (opts: { paperSize: PrintPaperSize; layout: InvoiceLayoutStyle }) => Promise<void> | void;
  hideControls?: boolean;
}> = ({
  invoice,
  order,
  items,
  settings,
  currentPaymentStatement,
  paymentMethodLabel,
  paperSize: controlledPaperSize,
  onPaperSizeChange,
  layout: controlledLayout,
  onLayoutChange,
  colorMode: controlledColorMode,
  onColorModeChange,
  showReturnPolicy: controlledShowReturnPolicy,
  onAfterPrintAction,
  hideControls = false,
}) => {
  const [internalPaperSize, setInternalPaperSize] = useState<PrintPaperSize>(
    invoice?.paperSizeSnapshot || settings?.thermalPaperWidth || '80mm'
  );
  const [internalLayout, setInternalLayout] = useState<InvoiceLayoutStyle>(
    invoice?.layoutSnapshot || settings?.defaultInvoiceLayout || 'classic'
  );
  const [internalColorMode, setInternalColorMode] = useState<InvoiceColorMode>('color');
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  const paperSize = controlledPaperSize ?? internalPaperSize;
  const setPaperSize = (s: PrintPaperSize) => {
    setInternalPaperSize(s);
    onPaperSizeChange?.(s);
  };

  const layout = controlledLayout ?? internalLayout;
  const setLayout = (l: InvoiceLayoutStyle) => {
    setInternalLayout(l);
    onLayoutChange?.(l);
  };

  const colorMode = controlledColorMode ?? internalColorMode;
  const setColorMode = (m: InvoiceColorMode) => {
    setInternalColorMode(m);
    onColorModeChange?.(m);
  };
  const isBw = colorMode === 'bw';

  const shopName = invoice?.shopNameSnapshot || settings?.shopName || 'VelaCore Retail Store';
  const shopAddress = invoice?.shopAddressSnapshot || settings?.shopAddress || 'Karachi, Pakistan';
  const shopPhone = invoice?.shopPhoneSnapshot || settings?.contactNumber || '+92 300 0000000';
  const shopEmail = invoice ? invoice.shopEmailSnapshot : settings?.shopEmail || null;
  const shopLogoUrl = invoice ? invoice.shopLogoUrlSnapshot : settings?.shopLogoUrl || null;
  const invoiceFooter = invoice?.invoiceFooterSnapshot || settings?.invoiceFooter || 'Thank you for shopping with VelaCore!';
  const returnPolicy = invoice?.returnPolicySnapshot || settings?.returnPolicy || 'Valid returns accepted with original invoice.';
  const thankYouMsg = invoice?.thankYouMessageSnapshot || settings?.thankYouMessage || invoiceFooter;

  const showSku = invoice ? invoice.showSkuSnapshot : settings?.showSkuOnInvoice ?? true;
  const showSeller = invoice ? invoice.showSellerSnapshot : settings?.showSellerOnInvoice ?? true;
  const showReturnPolicy =
    controlledShowReturnPolicy ?? settings?.showReturnPolicyOnInvoice ?? true;

  const invoiceNumber = invoice?.invoiceNumber || order?.invoiceNumber || '—';
  const orderNumber = invoice?.orderNumberSnapshot || order?.orderNumber || '—';
  const customerName = invoice?.customerNameSnapshot || order?.customerName || 'Walk-in Customer';
  const customerPhone = invoice ? invoice.customerPhoneSnapshot : order?.customerPhone || null;
  const sellerName = invoice?.sellerNameSnapshot || order?.sellerName || 'Counter Staff';
  const issuedAt = invoice?.issuedAt || order?.createdAt || new Date().toISOString();

  const subtotalPaisa = invoice?.subtotalPaisa ?? order?.subtotalPaisa ?? 0;
  const discountPaisa = invoice?.discountPaisa ?? order?.discountPaisa ?? 0;
  const extraChargesPaisa = invoice?.extraChargesPaisa ?? order?.extraChargesPaisa ?? 0;
  const grandTotalPaisa = invoice?.grandTotalPaisa ?? order?.grandTotalPaisa ?? 0;
  const paidAtIssuancePaisa = invoice?.paidAtIssuancePaisa ?? order?.paidAmountPaisa ?? 0;
  const balanceAtIssuancePaisa =
    invoice?.balanceAtIssuancePaisa ?? Math.max(0, grandTotalPaisa - paidAtIssuancePaisa);
  const paymentStatusAtIssuance =
    invoice?.paymentStatusAtIssuance || order?.paymentStatus || 'paid';
  const paymentMethodAtIssuance =
    invoice?.paymentMethodAtIssuance || paymentMethodLabel || 'Cash';
  const isVoid = invoice?.invoiceStatus === 'void';

  const isThermal = paperSize === '58mm' || paperSize === '80mm';
  const sheetClass =
    paperSize === '58mm'
      ? 'print-sheet-58mm max-w-[260px] p-3.5'
      : paperSize === '80mm'
      ? 'print-sheet-80mm max-w-[340px] p-4'
      : 'print-sheet-a4 max-w-3xl p-6 sm:p-8';

  const isModern = layout === 'modern';
  const isCompact = layout === 'compact';

  const handlePrint = async () => {
    try {
      await onAfterPrintAction?.({ paperSize, layout });
    } catch {
      // Do not block browser print dialog if audit counter log fails transiently
    }
    window.print();
  };

  const handleDownloadPdf = async () => {
    if (!invoice?.id) return;
    setDownloadingPdf(true);
    try {
      await apiDownload(
        `/api/invoices/${invoice.id}/pdf?paperSize=${encodeURIComponent(paperSize)}`,
        `VelaCore-Invoice-${invoice.invoiceNumber}-${paperSize}.pdf`
      );
    } finally {
      setDownloadingPdf(false);
    }
  };

  return (
    <div className="space-y-4">
      <style media="print">{getDynamicPageStyle(paperSize)}</style>

      {!hideControls && (
        <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-lg">
              {(['58mm', '80mm', 'A4'] as PrintPaperSize[]).map((size) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => setPaperSize(size)}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                    paperSize === size
                      ? 'bg-blue-700 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {size}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-lg">
              {(['classic', 'compact', 'modern'] as InvoiceLayoutStyle[]).map((l) => (
                <button
                  key={l}
                  type="button"
                  onClick={() => setLayout(l)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md capitalize transition-colors ${
                    layout === l
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {l}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-lg">
              <button
                type="button"
                onClick={() => setColorMode('color')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                  !isBw
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Palette className="h-3 w-3" />
                Color
              </button>
              <button
                type="button"
                onClick={() => setColorMode('bw')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                  isBw
                    ? 'bg-neutral-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Contrast className="h-3 w-3" />
                B&amp;W
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {invoice?.id && (
              <button
                type="button"
                disabled={downloadingPdf}
                onClick={handleDownloadPdf}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60 transition-colors"
              >
                <Download className="h-3.5 w-3.5" />
                {downloadingPdf ? 'Generating PDF...' : `Download PDF (${paperSize})`}
              </button>
            )}
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 transition-colors"
            >
              <Printer className="h-3.5 w-3.5" />
              Print / Save as PDF ({paperSize})
            </button>
          </div>
        </div>
      )}

      {/* Printable Invoice Surface */}
      <div
        className={`${sheetClass} mx-auto rounded-lg border bg-white font-sans shadow-xs overflow-hidden ${
          isBw
            ? 'border-neutral-900 text-black grayscale'
            : isModern
              ? 'border-blue-200 text-slate-900'
              : 'border-slate-200 text-slate-900'
        }`}
      >
        {!isBw && !isThermal && (
          <div className="h-1.5 -mx-6 -mt-6 sm:-mx-8 sm:-mt-8 mb-5 bg-blue-700" />
        )}
        {!isBw && isThermal && (
          <div className="h-1 -mx-3.5 -mt-3.5 mb-2.5 bg-blue-700" />
        )}

        {isVoid && (
          <div
            className={`mb-3 rounded border px-3 py-1.5 text-center text-xs font-bold tracking-wide ${
              isBw
                ? 'border-black bg-white text-black'
                : 'border-rose-600 bg-rose-50 text-rose-800'
            }`}
          >
            VOID / CANCELLED INVOICE
          </div>
        )}

        {/* Header */}
        {isThermal ? (
          <div
            className={`text-center border-b border-dashed ${
              isBw ? 'border-black' : 'border-blue-200'
            } ${isCompact ? 'pb-2 mb-2' : 'pb-3 mb-3'}`}
          >
            {shopLogoUrl && (
              <img
                src={shopLogoUrl}
                alt={shopName}
                referrerPolicy="no-referrer"
                className={`h-10 w-10 mx-auto mb-1.5 rounded object-cover ${
                  isBw ? 'grayscale contrast-125' : ''
                }`}
              />
            )}
            <div
              className={`font-display font-bold text-base ${
                isBw ? 'text-black' : 'text-blue-900'
              }`}
            >
              {shopName}
            </div>
            <div className={`text-[11px] mt-0.5 ${isBw ? 'text-neutral-900' : 'text-slate-600'}`}>
              {shopAddress}
            </div>
            <div className={`text-[11px] font-mono ${isBw ? 'text-black' : 'text-slate-700'}`}>
              Tel: {shopPhone}
            </div>
            {shopEmail && (
              <div className={`text-[10px] ${isBw ? 'text-neutral-800' : 'text-slate-500'}`}>
                {shopEmail}
              </div>
            )}
          </div>
        ) : (
          <div
            className={`flex items-start justify-between gap-6 border-b ${
              isBw
                ? 'border-black pb-4 mb-4'
                : isModern
                  ? 'border-blue-700 pb-5 mb-5'
                  : 'border-slate-200 pb-4 mb-4'
            }`}
          >
            <div className="flex items-start gap-3.5">
              {shopLogoUrl && (
                <img
                  src={shopLogoUrl}
                  alt={shopName}
                  referrerPolicy="no-referrer"
                  className={`h-14 w-14 rounded-lg object-cover border shrink-0 ${
                    isBw ? 'border-black grayscale contrast-125' : 'border-blue-200'
                  }`}
                />
              )}
              <div>
                <div
                  className={`font-display text-xl font-bold ${
                    isBw ? 'text-black' : 'text-blue-950'
                  }`}
                >
                  {shopName}
                </div>
                <div
                  className={`text-xs mt-0.5 max-w-sm ${
                    isBw ? 'text-neutral-900' : 'text-slate-600'
                  }`}
                >
                  {shopAddress}
                </div>
                <div
                  className={`text-xs font-mono mt-0.5 ${
                    isBw ? 'text-black' : 'text-slate-600'
                  }`}
                >
                  Tel: {shopPhone}
                  {shopEmail ? ` · ${shopEmail}` : ''}
                </div>
              </div>
            </div>
            <div className="text-right shrink-0">
              <div
                className={`font-display text-xl font-bold tracking-tight ${
                  isBw ? 'text-black' : 'text-blue-700'
                }`}
              >
                SALES INVOICE
              </div>
              <div
                className={`font-mono text-sm font-semibold mt-0.5 ${
                  isBw ? 'text-black' : 'text-slate-900'
                }`}
              >
                {invoiceNumber}
              </div>
              <div className="mt-1.5">
                <span
                  className={`inline-block rounded px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide border ${
                    isBw
                      ? 'border-black bg-white text-black'
                      : isVoid
                        ? 'border-rose-300 bg-rose-50 text-rose-800'
                        : paymentStatusAtIssuance === 'paid'
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                          : paymentStatusAtIssuance === 'partial'
                            ? 'border-amber-300 bg-amber-50 text-amber-800'
                            : 'border-slate-300 bg-slate-100 text-slate-700'
                  }`}
                >
                  {isVoid ? 'VOID' : paymentStatusAtIssuance}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Customer & Sale Metadata */}
        {isThermal ? (
          <div className={`space-y-1 text-xs border-b border-dashed border-slate-300 ${isCompact ? 'pb-2 mb-2' : 'pb-2.5 mb-2.5'}`}>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Invoice:</span>
              <span className="font-mono font-semibold text-right">{invoiceNumber}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Order ID:</span>
              <span className="font-mono text-right">{orderNumber}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Date (PKT):</span>
              <span className="font-mono text-right">{formatDateTimeKarachi(issuedAt)}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Customer:</span>
              <span className="font-medium text-right">
                {customerName}
                {customerPhone ? ` (${customerPhone})` : ''}
              </span>
            </div>
            {showSeller && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-500">Shopkeeper:</span>
                <span className="text-right">{sellerName}</span>
              </div>
            )}
          </div>
        ) : (
          <div
            className={`grid grid-cols-2 gap-4 rounded-lg ${
              isModern ? 'bg-slate-50 p-3.5 border border-slate-200' : 'border border-slate-200 p-3'
            } text-xs mb-4`}
          >
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Bill To
              </div>
              <div className="font-semibold text-sm text-slate-900 mt-0.5">{customerName}</div>
              {customerPhone && (
                <div className="font-mono text-slate-600 mt-0.5">Phone: {customerPhone}</div>
              )}
            </div>
            <div className="text-right space-y-0.5">
              <div>
                <span className="text-slate-500">Order Number: </span>
                <span className="font-mono font-medium text-slate-900">{orderNumber}</span>
              </div>
              <div>
                <span className="text-slate-500">Issued (PKT): </span>
                <span className="font-mono text-slate-800">{formatDateTimeKarachi(issuedAt)}</span>
              </div>
              {showSeller && (
                <div>
                  <span className="text-slate-500">Counter Staff: </span>
                  <span className="font-medium text-slate-800">{sellerName}</span>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Line Items Table (Customer-Safe Snapshot Only — Zero Cost/Margin Info) */}
        {isThermal ? (
          <table className="w-full text-xs border-b border-dashed border-slate-300 mb-2.5">
            <thead>
              <tr className="border-b border-slate-300 text-left text-slate-600">
                <th className="py-1 font-semibold"># Item</th>
                <th className="py-1 font-semibold text-right">Qty×Rate</th>
                <th className="py-1 font-semibold text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item, idx) => {
                const disc = item.allocatedDiscountPaisa ?? item.lineDiscountPaisa ?? 0;
                const lineTotal = item.netLineTotalPaisa ?? item.lineSubtotalPaisa - disc;
                return (
                  <tr key={item.id} className="print-avoid-break">
                    <td className={isCompact ? 'py-1 pr-1' : 'py-1.5 pr-1'}>
                      <div className="font-medium text-slate-900">
                        {idx + 1}. {item.productNameSnapshot}
                      </div>
                      {showSku && (
                        <div className="text-[10px] text-slate-500 font-mono">
                          {item.skuSnapshot} · {item.unitSnapshot}
                        </div>
                      )}
                      {disc > 0 && (
                        <div className="text-[10px] text-slate-600 font-mono">
                          Disc: -{formatPKR(disc)}
                        </div>
                      )}
                    </td>
                    <td className={`${isCompact ? 'py-1' : 'py-1.5'} text-right font-mono tabular-nums align-top whitespace-nowrap`}>
                      {formatQty(item.quantity)} × {formatPKR(item.unitSellingPricePaisa)}
                    </td>
                    <td className={`${isCompact ? 'py-1' : 'py-1.5'} text-right font-mono font-semibold tabular-nums align-top whitespace-nowrap`}>
                      {formatPKR(lineTotal)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <table className="w-full text-xs border-collapse mb-5">
            <thead>
              <tr
                className={`${
                  isBw
                    ? 'bg-neutral-100 text-black border-y-2 border-black'
                    : isModern
                      ? 'bg-blue-700 text-white'
                      : 'bg-blue-50 text-blue-950 border-y border-blue-200'
                }`}
              >
                <th className="py-2 px-2.5 text-left font-semibold">#</th>
                <th className="py-2 px-2.5 text-left font-semibold">Product</th>
                <th className="py-2 px-2.5 text-right font-semibold">Qty</th>
                <th className="py-2 px-2.5 text-right font-semibold">Unit Price</th>
                <th className="py-2 px-2.5 text-right font-semibold">Discount</th>
                <th className="py-2 px-2.5 text-right font-semibold">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 border-b border-slate-300">
              {items.map((item, idx) => {
                const disc = item.allocatedDiscountPaisa ?? item.lineDiscountPaisa ?? 0;
                const lineTotal = item.netLineTotalPaisa ?? item.lineSubtotalPaisa - disc;
                return (
                  <tr key={item.id} className="print-avoid-break">
                    <td className="py-2 px-2.5 font-mono text-slate-500">{idx + 1}</td>
                    <td className="py-2 px-2.5">
                      <div className="font-medium text-slate-900">{item.productNameSnapshot}</div>
                      {showSku && (
                        <div className="text-[11px] font-mono text-slate-500">
                          {item.skuSnapshot} · {item.unitSnapshot}
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-2.5 text-right font-mono tabular-nums">
                      {formatQty(item.quantity)}
                    </td>
                    <td className="py-2 px-2.5 text-right font-mono tabular-nums">
                      {formatPKR(item.unitSellingPricePaisa)}
                    </td>
                    <td className="py-2 px-2.5 text-right font-mono tabular-nums text-slate-600">
                      {disc > 0 ? `-${formatPKR(disc)}` : '—'}
                    </td>
                    <td className="py-2 px-2.5 text-right font-mono font-semibold tabular-nums">
                      {formatPKR(lineTotal)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        {/* Immutable Issuance Payment Summary */}
        <div
          className={`print-avoid-break ${
            isThermal
              ? 'space-y-1 text-xs border-b border-dashed border-slate-300 pb-2.5 mb-2.5'
              : 'ml-auto max-w-xs space-y-1.5 text-xs mb-5'
          }`}
        >
          <div className="flex justify-between">
            <span className="text-slate-600">Subtotal</span>
            <span className="font-mono tabular-nums">{formatPKR(subtotalPaisa)}</span>
          </div>
          {discountPaisa > 0 && (
            <div className="flex justify-between">
              <span className="text-slate-600">Total Discount</span>
              <span className="font-mono tabular-nums">-{formatPKR(discountPaisa)}</span>
            </div>
          )}
          {extraChargesPaisa > 0 && (
            <div className="flex justify-between">
              <span className="text-slate-600">Extra Charges</span>
              <span className="font-mono tabular-nums">{formatPKR(extraChargesPaisa)}</span>
            </div>
          )}
          <div
            className={`flex justify-between font-bold text-sm pt-1.5 pb-1 px-2 rounded border-t ${
              isBw
                ? 'border-t-2 border-black bg-white text-black'
                : 'border-blue-200 bg-blue-50/80 text-blue-950'
            }`}
          >
            <span>Grand Total</span>
            <span className="font-mono tabular-nums">{formatPKR(grandTotalPaisa)}</span>
          </div>
          <div className="flex justify-between pt-1">
            <span className="text-slate-600">
              Paid at Sale ({paymentMethodAtIssuance})
            </span>
            <span className="font-mono tabular-nums">{formatPKR(paidAtIssuancePaisa)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-600">Remaining Balance at Issuance</span>
            <span className="font-mono font-semibold tabular-nums">
              {formatPKR(balanceAtIssuancePaisa)}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-600">Issuance Status</span>
            <span className="uppercase font-semibold">{paymentStatusAtIssuance}</span>
          </div>
        </div>

        {/* Separate Current Payment Statement (Never Alters Historical Issuance Totals) */}
        {currentPaymentStatement?.hasPostIssuanceChanges && (
          <div className="print-avoid-break rounded-md border border-slate-300 bg-slate-50 px-3 py-2.5 text-[11px] space-y-1 mb-4">
            <div className="font-semibold text-slate-800 uppercase tracking-wide">
              Current Account Statement (Post-Sale Activity)
            </div>
            {currentPaymentStatement.returnedAmountPaisa > 0 && (
              <div className="flex justify-between">
                <span className="text-slate-600">Returns Processed</span>
                <span className="font-mono tabular-nums">
                  -{formatPKR(currentPaymentStatement.returnedAmountPaisa)}
                </span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-slate-600">Current Total Paid</span>
              <span className="font-mono font-semibold tabular-nums">
                {formatPKR(currentPaymentStatement.currentPaidPaisa)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Current Remaining Balance</span>
              <span className="font-mono font-semibold tabular-nums">
                {formatPKR(currentPaymentStatement.currentRemainingBalancePaisa)}
              </span>
            </div>
          </div>
        )}

        {/* Footer with Scannable QR Code for Rapid Order & Return Lookup */}
        {isThermal ? (
          <div
            className={`print-avoid-break text-center space-y-2 text-[10px] ${
              isBw
                ? 'text-neutral-900'
                : 'text-slate-600 rounded bg-slate-50 px-2 py-2.5'
            }`}
          >
            {invoiceNumber && invoiceNumber !== '—' && (
              <div className="flex justify-center pt-0.5">
                <QrCodeSvg
                  value={invoiceNumber}
                  size={paperSize === '58mm' ? 76 : 88}
                  caption={invoiceNumber}
                  subCaption="Scan for order / return"
                />
              </div>
            )}
            <div className="space-y-1">
              {thankYouMsg && (
                <p className={`font-semibold ${isBw ? 'text-black' : 'text-blue-900'}`}>
                  {thankYouMsg}
                </p>
              )}
              {showReturnPolicy && returnPolicy && <p>{returnPolicy}</p>}
              {invoiceFooter && invoiceFooter !== thankYouMsg && <p>{invoiceFooter}</p>}
            </div>
          </div>
        ) : (
          <div
            className={`print-avoid-break flex items-center justify-between gap-6 text-[10px] ${
              isBw
                ? 'text-neutral-900 border-t border-dashed border-black pt-3'
                : 'text-slate-600 border-t border-blue-100 bg-slate-50/80 rounded-b-lg -mx-6 -mb-6 sm:-mx-8 sm:-mb-8 px-6 py-4 mt-4'
            }`}
          >
            <div className="space-y-1 flex-1 min-w-0">
              {thankYouMsg && (
                <p className={`font-semibold text-xs ${isBw ? 'text-black' : 'text-blue-900'}`}>
                  {thankYouMsg}
                </p>
              )}
              {showReturnPolicy && returnPolicy && <p>{returnPolicy}</p>}
              {invoiceFooter && invoiceFooter !== thankYouMsg && <p>{invoiceFooter}</p>}
            </div>
            {invoiceNumber && invoiceNumber !== '—' && (
              <QrCodeSvg
                value={invoiceNumber}
                size={84}
                caption={invoiceNumber}
                subCaption="Scan for order / return"
                className="shrink-0"
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export const PaymentReceiptPrint: React.FC<{
  receipt: PrintablePaymentReceipt;
  paperSize?: PrintPaperSize;
  onPaperSizeChange?: (size: PrintPaperSize) => void;
}> = ({ receipt, paperSize: controlledSize, onPaperSizeChange }) => {
  const [internalSize, setInternalSize] = useState<PrintPaperSize>('80mm');
  const [downloading, setDownloading] = useState(false);

  const paperSize = controlledSize ?? internalSize;
  const setPaperSize = (s: PrintPaperSize) => {
    setInternalSize(s);
    onPaperSizeChange?.(s);
  };

  const sheetClass =
    paperSize === '58mm'
      ? 'print-sheet-58mm max-w-[260px] p-3.5'
      : paperSize === '80mm'
      ? 'print-sheet-80mm max-w-[340px] p-4'
      : 'print-sheet-a4 max-w-lg p-6';

  const handleDownloadPdf = async () => {
    setDownloading(true);
    try {
      await apiDownload(
        `/api/payment-receipts/${receipt.id}/pdf`,
        `VelaCore-Receipt-${receipt.receiptNumber}.pdf`
      );
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="space-y-4">
      <style media="print">{getDynamicPageStyle(paperSize)}</style>

      <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5">
        <div className="flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-lg">
          {(['58mm', '80mm', 'A4'] as PrintPaperSize[]).map((size) => (
            <button
              key={size}
              type="button"
              onClick={() => setPaperSize(size)}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                paperSize === size
                  ? 'bg-blue-700 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {size}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={downloading}
            onClick={handleDownloadPdf}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
          >
            <Download className="h-3.5 w-3.5" />
            {downloading ? 'Generating PDF...' : 'Download PDF'}
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800"
          >
            <Printer className="h-3.5 w-3.5" />
            Print / Save as PDF ({paperSize})
          </button>
        </div>
      </div>

      <div
        className={`${sheetClass} mx-auto rounded-lg border border-slate-200 bg-white text-slate-900 font-sans shadow-xs`}
      >
        <div className="text-center border-b border-dashed border-slate-300 pb-3 mb-3">
          <div className="font-display font-bold text-base">{receipt.shopNameSnapshot}</div>
          <div className="text-xs font-semibold text-emerald-700 mt-0.5 uppercase tracking-wide">
            Payment Receipt
          </div>
          <div className="text-[11px] text-slate-600 mt-0.5">{receipt.shopAddressSnapshot}</div>
          <div className="text-[11px] text-slate-600 font-mono">
            Tel: {receipt.shopPhoneSnapshot}
          </div>
        </div>

        <div className="space-y-1.5 text-xs border-b border-dashed border-slate-300 pb-3 mb-3">
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Receipt #:</span>
            <span className="font-mono font-semibold">{receipt.receiptNumber}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Orig. Invoice:</span>
            <span className="font-mono">{receipt.invoiceNumberSnapshot}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Order #:</span>
            <span className="font-mono">{receipt.orderNumberSnapshot}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Received (PKT):</span>
            <span className="font-mono text-right">{formatDateTimeKarachi(receipt.receivedAt)}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Customer:</span>
            <span className="font-medium text-right">
              {receipt.customerNameSnapshot}
              {receipt.customerPhoneSnapshot ? ` (${receipt.customerPhoneSnapshot})` : ''}
            </span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Received By:</span>
            <span>{receipt.receivedByNameSnapshot}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Method:</span>
            <span className="font-medium">{receipt.paymentMethod}</span>
          </div>
          {receipt.referenceNumber && (
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Reference #:</span>
              <span className="font-mono">{receipt.referenceNumber}</span>
            </div>
          )}
        </div>

        <div className="space-y-1.5 text-xs border-b border-dashed border-slate-300 pb-3 mb-3">
          <div className="flex justify-between font-bold text-sm text-emerald-800">
            <span>Amount Received</span>
            <span className="font-mono tabular-nums">
              {formatPKR(receipt.amountReceivedPaisa)}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-600">Remaining Balance After</span>
            <span className="font-mono font-semibold tabular-nums">
              {formatPKR(receipt.remainingBalanceAfterPaisa)}
            </span>
          </div>
        </div>

        <div className="print-avoid-break text-center space-y-2 text-[10px] text-slate-500">
          {(receipt.invoiceNumberSnapshot || receipt.receiptNumber) && (
            <div className="flex justify-center">
              <QrCodeSvg
                value={receipt.invoiceNumberSnapshot || receipt.receiptNumber}
                size={paperSize === '58mm' ? 74 : 84}
                caption={receipt.invoiceNumberSnapshot || receipt.receiptNumber}
                subCaption="Scan to open invoice"
              />
            </div>
          )}
          <p>Official payment receipt supplementing invoice {receipt.invoiceNumberSnapshot}.</p>
        </div>
      </div>
    </div>
  );
};

export interface PrintableReturn {
  returnNumber: string;
  orderNumber: string;
  invoiceNumber: string;
  customerName: string;
  customerPhone?: string | null;
  sellerName: string;
  reason: string;
  reasonNote?: string | null;
  refundMethod: string;
  refundStatus?: string;
  totalRefundPaisa: number;
  refundedAmountPaisa?: number;
  remainingRefundablePaisa?: number;
  createdAt: string;
}

export interface PrintableReturnItem {
  id: number;
  productName: string;
  sku: string;
  unit: string;
  quantity: number;
  unitSellingPricePaisa: number;
  allocatedDiscountPaisa?: number;
  refundAmountPaisa: number;
  disposition: string;
}

export const ReturnReceiptPrint: React.FC<{
  returnRecord: PrintableReturn;
  items: PrintableReturnItem[];
  settings: ShopSettings | null;
}> = ({ returnRecord, items, settings }) => {
  const [paperSize, setPaperSize] = useState<PrintPaperSize>(
    settings?.thermalPaperWidth || '80mm'
  );

  const sheetClass =
    paperSize === '58mm'
      ? 'print-sheet-58mm max-w-[260px]'
      : paperSize === '80mm'
      ? 'print-sheet-80mm max-w-[340px]'
      : 'print-sheet-a4 max-w-2xl';

  const refundedAmount = returnRecord.refundedAmountPaisa ?? 0;
  const remainingRefundable =
    returnRecord.remainingRefundablePaisa ??
    Math.max(0, returnRecord.totalRefundPaisa - refundedAmount);
  const refundStatusLabel =
    returnRecord.refundStatus === 'refunded'
      ? 'Refunded'
      : returnRecord.refundStatus === 'partial'
      ? 'Partially Refunded'
      : 'Pending';

  return (
    <div className="space-y-4">
      <style media="print">{getDynamicPageStyle(paperSize)}</style>

      <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5">
        <div className="flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-lg">
          {(['58mm', '80mm', 'A4'] as PrintPaperSize[]).map((size) => (
            <button
              key={size}
              type="button"
              onClick={() => setPaperSize(size)}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                paperSize === size
                  ? 'bg-blue-700 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {size}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 transition-colors"
        >
          <Printer className="h-3.5 w-3.5" />
          Print Return Receipt ({paperSize})
        </button>
      </div>

      <div
        className={`${sheetClass} mx-auto rounded-lg border border-slate-200 bg-white p-5 text-slate-900 font-sans`}
      >
        <div className="text-center border-b border-dashed border-slate-300 pb-3 mb-3">
          <div className="font-display font-bold text-base">
            {settings?.shopName || 'VelaCore Retail Store'}
          </div>
          <div className="text-xs font-semibold text-rose-700 mt-0.5">RETURN RECEIPT</div>
          <div className="text-[11px] text-slate-600">
            {settings?.shopAddress || 'Karachi, Pakistan'}
          </div>
          <div className="text-[11px] text-slate-600 font-mono">
            Tel: {settings?.contactNumber || '+92 300 0000000'}
          </div>
        </div>

        <div className="space-y-1 text-xs border-b border-dashed border-slate-300 pb-2.5 mb-2.5">
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Return ID:</span>
            <span className="font-mono font-semibold">{returnRecord.returnNumber}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Orig. Invoice:</span>
            <span className="font-mono">{returnRecord.invoiceNumber}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Orig. Order:</span>
            <span className="font-mono">{returnRecord.orderNumber}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Processed (PKT):</span>
            <span className="font-mono text-right">{formatDateTimeKarachi(returnRecord.createdAt)}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Customer:</span>
            <span className="text-right">
              {returnRecord.customerName}
              {returnRecord.customerPhone ? ` (${returnRecord.customerPhone})` : ''}
            </span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Processed By:</span>
            <span>{returnRecord.sellerName}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Reason:</span>
            <span className="text-right">{returnRecord.reason}</span>
          </div>
          {returnRecord.reasonNote && (
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Details:</span>
              <span className="text-right">{returnRecord.reasonNote}</span>
            </div>
          )}
        </div>

        <table className="w-full text-xs border-b border-dashed border-slate-300 mb-2.5">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="py-1 font-medium">Returned Item</th>
              <th className="py-1 font-medium text-right">Qty</th>
              <th className="py-1 font-medium text-right">Net Return</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((item) => (
              <tr key={item.id}>
                <td className="py-1.5 pr-1">
                  <div className="font-medium text-slate-900">{item.productName}</div>
                  <div className="text-[10px] text-slate-500 capitalize">
                    {item.sku} · {item.disposition.replace(/_/g, ' ')}
                  </div>
                  {(item.allocatedDiscountPaisa || 0) > 0 && (
                    <div className="text-[10px] text-slate-500 font-mono">
                      Orig. disc adj: -{formatPKR(item.allocatedDiscountPaisa || 0)}
                    </div>
                  )}
                </td>
                <td className="py-1.5 text-right font-mono tabular-nums">
                  {formatQty(item.quantity)}
                </td>
                <td className="py-1.5 text-right font-mono font-medium tabular-nums">
                  {formatPKR(item.refundAmountPaisa)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="space-y-1 text-xs border-b border-dashed border-slate-300 pb-2.5 mb-2.5">
          <div className="flex justify-between font-bold text-sm">
            <span>Total Return Value</span>
            <span className="font-mono tabular-nums">
              {formatPKR(returnRecord.totalRefundPaisa)}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-600">Refund Status</span>
            <span className="font-semibold">{refundStatusLabel}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-600">Refunded So Far</span>
            <span className="font-mono tabular-nums">{formatPKR(refundedAmount)}</span>
          </div>
          {remainingRefundable > 0 && (
            <div className="flex justify-between">
              <span className="text-slate-600">Remaining Refundable</span>
              <span className="font-mono font-semibold tabular-nums">
                {formatPKR(remainingRefundable)}
              </span>
            </div>
          )}
          <div className="flex justify-between">
            <span className="text-slate-600">Latest Refund Method</span>
            <span className="capitalize font-medium">
              {returnRecord.refundMethod.replace(/_/g, ' ')}
            </span>
          </div>
        </div>

        <div className="print-avoid-break text-center space-y-2 text-[10px] text-slate-500">
          {(returnRecord.invoiceNumber || returnRecord.returnNumber) && (
            <div className="flex justify-center">
              <QrCodeSvg
                value={returnRecord.invoiceNumber || returnRecord.returnNumber}
                size={paperSize === '58mm' ? 74 : 84}
                caption={returnRecord.invoiceNumber || returnRecord.returnNumber}
                subCaption="Scan for original order"
              />
            </div>
          )}
          <p>{settings?.invoiceFooter || 'Thank you for shopping with VelaCore!'}</p>
        </div>
      </div>
    </div>
  );
};
