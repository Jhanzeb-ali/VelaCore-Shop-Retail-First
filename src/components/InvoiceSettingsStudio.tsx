import React, { useMemo, useState } from 'react';
import {
  Columns2,
  Contrast,
  Lock,
  Palette,
  RotateCcw,
  Save,
} from 'lucide-react';
import type { ShopSettings } from '../context/AuthContext.tsx';
import {
  SalesInvoicePrint,
  type InvoiceColorMode,
  type InvoiceLayoutStyle,
  type PrintableOrder,
  type PrintableOrderItem,
  type PrintPaperSize,
} from './PrintViews.tsx';

export interface InvoiceSettingsDraft {
  shopName: string;
  shopLogoUrl: string | null;
  contactNumber: string;
  shopEmail: string;
  shopAddress: string;
  defaultInvoiceLayout: InvoiceLayoutStyle;
  thermalPaperWidth: PrintPaperSize;
  thankYouMessage: string;
  invoiceFooter: string;
  returnPolicy: string;
  showSkuOnInvoice: boolean;
  showSellerOnInvoice: boolean;
  showReturnPolicyOnInvoice: boolean;
  autoPrintReceipt: boolean;
}

const THANK_YOU_PRESETS = [
  'Thank you for shopping with us!',
  'Shukriya! Visit again soon.',
  'We appreciate your business!',
];

const SAMPLE_ITEMS: PrintableOrderItem[] = [
  {
    id: 1,
    productNameSnapshot: 'Gentle Daily Face Wash 150ml',
    skuSnapshot: 'FW-150-01',
    unitSnapshot: 'Bottle',
    quantity: 2,
    unitSellingPricePaisa: 85000,
    lineSubtotalPaisa: 170000,
    lineDiscountPaisa: 10000,
    netLineTotalPaisa: 160000,
  },
  {
    id: 2,
    productNameSnapshot: 'Hydrating Sunscreen SPF 50',
    skuSnapshot: 'SS-050-02',
    unitSnapshot: 'Tube',
    quantity: 1,
    unitSellingPricePaisa: 145000,
    lineSubtotalPaisa: 145000,
    lineDiscountPaisa: 0,
    netLineTotalPaisa: 145000,
  },
];

interface InvoiceSettingsStudioProps {
  role: 'owner' | 'seller';
  draft: InvoiceSettingsDraft;
  onChange: (patch: Partial<InvoiceSettingsDraft>) => void;
  onSave: () => Promise<void> | void;
  saving?: boolean;
  disabled?: boolean;
  branchLabel?: string | null;
  error?: string | null;
  successMsg?: string | null;
  baseSettings?: ShopSettings | null;
}

type PreviewViewMode = 'color' | 'bw' | 'compare';

export const InvoiceSettingsStudio: React.FC<InvoiceSettingsStudioProps> = ({
  role,
  draft,
  onChange,
  onSave,
  saving = false,
  disabled = false,
  branchLabel = null,
  error = null,
  successMsg = null,
  baseSettings = null,
}) => {
  const isOwner = role === 'owner';
  const [previewMode, setPreviewMode] = useState<PreviewViewMode>('color');
  const [previewSize, setPreviewSize] = useState<PrintPaperSize | null>(null);
  const [previewLayout, setPreviewLayout] = useState<InvoiceLayoutStyle | null>(null);

  const effectiveSize = previewSize ?? draft.thermalPaperWidth;
  const effectiveLayout = previewLayout ?? draft.defaultInvoiceLayout;

  const previewSettings = useMemo<ShopSettings>(
    () => ({
      ...(baseSettings || {
        id: 0,
        appName: 'VelaCore',
        currency: 'PKR',
        timezone: 'Asia/Karachi',
        defaultLowStockLevel: 5,
        paymentMethods: ['Cash', 'Bank Transfer', 'Digital Payment'],
      }),
      shopName: draft.shopName.trim() || baseSettings?.shopName || 'VelaCore Retail Store',
      shopLogoUrl: draft.shopLogoUrl ?? baseSettings?.shopLogoUrl ?? null,
      contactNumber: draft.contactNumber.trim() || '+92 300 0000000',
      shopEmail: draft.shopEmail.trim() || null,
      shopAddress: draft.shopAddress.trim() || 'Branch Address',
      invoiceFooter: draft.invoiceFooter.trim(),
      returnPolicy: draft.returnPolicy.trim(),
      thankYouMessage: draft.thankYouMessage.trim(),
      defaultInvoiceLayout: effectiveLayout,
      thermalPaperWidth: effectiveSize,
      showSkuOnInvoice: draft.showSkuOnInvoice,
      showSellerOnInvoice: draft.showSellerOnInvoice,
      showReturnPolicyOnInvoice: draft.showReturnPolicyOnInvoice,
      autoPrintReceipt: draft.autoPrintReceipt,
    }),
    [baseSettings, draft, effectiveLayout, effectiveSize]
  );

  const sampleOrder = useMemo<PrintableOrder>(
    () => ({
      orderNumber: 'ORD-PREVIEW-1042',
      invoiceNumber: 'INV-SHP-01042',
      customerName: 'Ahmed Raza',
      customerPhone: '+92 300 1234567',
      sellerName: isOwner ? 'Owner Counter' : 'Branch Cashier',
      subtotalPaisa: 315000,
      discountPaisa: 10000,
      extraChargesPaisa: 0,
      grandTotalPaisa: 305000,
      paidAmountPaisa: 305000,
      paymentStatus: 'paid',
      createdAt: new Date().toISOString(),
    }),
    [isOwner]
  );

  const handleResetDefaults = () => {
    onChange({
      defaultInvoiceLayout: 'classic',
      thermalPaperWidth: '80mm',
      thankYouMessage: 'Thank you for shopping with us!',
      invoiceFooter: 'Software powered retail billing. Keep this receipt for returns.',
      returnPolicy: 'Valid returns accepted within 7 days with original invoice.',
      showSkuOnInvoice: true,
      showSellerOnInvoice: true,
      showReturnPolicyOnInvoice: true,
      autoPrintReceipt: false,
    });
    setPreviewSize(null);
    setPreviewLayout(null);
  };

  const renderSinglePreview = (colorMode: InvoiceColorMode, caption?: string) => (
    <div className="space-y-2">
      {caption && (
        <div className="flex items-center justify-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
          {colorMode === 'color' ? (
            <Palette className="h-3.5 w-3.5 text-blue-700" />
          ) : (
            <Contrast className="h-3.5 w-3.5 text-neutral-800" />
          )}
          {caption}
        </div>
      )}
      <div className="overflow-x-auto pb-1">
        <SalesInvoicePrint
          order={sampleOrder}
          items={SAMPLE_ITEMS}
          settings={previewSettings}
          paymentMethodLabel="Cash"
          paperSize={effectiveSize}
          layout={effectiveLayout}
          colorMode={colorMode}
          showReturnPolicy={draft.showReturnPolicyOnInvoice}
          hideControls
        />
      </div>
    </div>
  );

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Left: Settings Editor */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void onSave();
        }}
        className="xl:col-span-6 rounded-xl border border-slate-200 bg-white p-5 sm:p-6 space-y-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900">
              {isOwner ? 'Invoice & Receipt Settings' : 'Branch Invoice & Receipt Settings'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {isOwner
                ? 'Configure invoice branding, paper size, layout, policies, and print options for the selected branch.'
                : `Customize receipts for ${branchLabel || 'your branch'}. Shop name is managed centrally by the Owner.`}
            </p>
          </div>
          <button
            type="button"
            disabled={disabled || saving}
            onClick={handleResetDefaults}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
          >
            <RotateCcw className="h-3 w-3" />
            Reset Defaults
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
          >
            {error}
          </div>
        )}

        {successMsg && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800">
            {successMsg}
          </div>
        )}

        {/* Header Identity */}
        <div className="space-y-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Invoice Header Identity
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <label className="block text-xs font-medium text-slate-700">
                Shop Name (Top of Invoice) {isOwner && <span className="text-rose-600">*</span>}
              </label>
              {!isOwner && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800">
                  <Lock className="h-3 w-3" />
                  Owner Only
                </span>
              )}
            </div>
            <input
              type="text"
              required={isOwner}
              readOnly={!isOwner}
              disabled={!isOwner || disabled}
              value={draft.shopName}
              onChange={(e) => {
                if (!isOwner) return;
                onChange({ shopName: e.target.value });
              }}
              className={`w-full rounded-lg border px-3 py-2 text-sm font-medium ${
                isOwner
                  ? 'border-slate-300 bg-white text-slate-900 focus:border-blue-600 focus:outline-none'
                  : 'border-slate-200 bg-slate-100 text-slate-600 cursor-not-allowed'
              }`}
            />
            <p className="mt-1 text-[11px] text-slate-500">
              {isOwner
                ? 'Only the Owner can change the Shop Name shown on invoices.'
                : 'Shop Name is locked by the Owner and cannot be edited by branch accounts.'}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Branch Contact Number <span className="text-rose-600">*</span>
              </label>
              <input
                type="text"
                required
                disabled={disabled}
                value={draft.contactNumber}
                onChange={(e) => onChange({ contactNumber: e.target.value })}
                placeholder="+92 300 0000000"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Branch Email (optional)
              </label>
              <input
                type="email"
                disabled={disabled}
                value={draft.shopEmail}
                onChange={(e) => onChange({ shopEmail: e.target.value })}
                placeholder="branch@example.com"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Branch Address on Invoice <span className="text-rose-600">*</span>
            </label>
            <input
              type="text"
              required
              disabled={disabled}
              value={draft.shopAddress}
              onChange={(e) => onChange({ shopAddress: e.target.value })}
              placeholder="Shop #12, Main Market, City"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>
        </div>

        {/* Format Defaults */}
        <div className="space-y-3 pt-2 border-t border-slate-100">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Default Format &amp; Layout
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Default Paper Size
              </label>
              <select
                disabled={disabled}
                value={draft.thermalPaperWidth}
                onChange={(e) => {
                  const v = e.target.value as PrintPaperSize;
                  onChange({ thermalPaperWidth: v });
                  setPreviewSize(v);
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="58mm">58mm Thermal Roll</option>
                <option value="80mm">80mm Thermal Roll</option>
                <option value="A4">A4 Full Page</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Default Invoice Layout
              </label>
              <select
                disabled={disabled}
                value={draft.defaultInvoiceLayout}
                onChange={(e) => {
                  const v = e.target.value as InvoiceLayoutStyle;
                  onChange({ defaultInvoiceLayout: v });
                  setPreviewLayout(v);
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="classic">Classic Retail</option>
                <option value="compact">Compact Receipt</option>
                <option value="modern">Modern Header</option>
              </select>
            </div>
          </div>
        </div>

        {/* Messages & Policy */}
        <div className="space-y-3 pt-2 border-t border-slate-100">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Thank-You Note, Footer &amp; Return Policy
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-medium text-slate-700">
                Thank-You Message
              </label>
              <span className="text-[10px] font-mono text-slate-400">
                {draft.thankYouMessage.length}/250
              </span>
            </div>
            <input
              type="text"
              maxLength={250}
              disabled={disabled}
              value={draft.thankYouMessage}
              onChange={(e) => onChange({ thankYouMessage: e.target.value })}
              placeholder="Thank you for shopping with us!"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            />
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {THANK_YOU_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  disabled={disabled}
                  onClick={() => onChange({ thankYouMessage: preset })}
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] text-slate-600 hover:bg-slate-100 disabled:opacity-50"
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-medium text-slate-700">
                Invoice Footer Note
              </label>
              <span className="text-[10px] font-mono text-slate-400">
                {draft.invoiceFooter.length}/300
              </span>
            </div>
            <input
              type="text"
              maxLength={300}
              disabled={disabled}
              value={draft.invoiceFooter}
              onChange={(e) => onChange({ invoiceFooter: e.target.value })}
              placeholder="e.g. Helpline, warranty note, NTN/STRN, or social handle"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-medium text-slate-700">
                Return / Exchange Policy
              </label>
              <span className="text-[10px] font-mono text-slate-400">
                {draft.returnPolicy.length}/500
              </span>
            </div>
            <textarea
              rows={3}
              maxLength={500}
              disabled={disabled}
              value={draft.returnPolicy}
              onChange={(e) => onChange({ returnPolicy: e.target.value })}
              placeholder="Valid returns accepted within 7 days with original invoice."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>
        </div>

        {/* Advanced Toggles */}
        <div className="space-y-2.5 pt-2 border-t border-slate-100">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Advanced Display &amp; Print Options
          </div>

          <label className="flex items-center gap-2.5 text-xs font-medium text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              disabled={disabled}
              checked={draft.showSkuOnInvoice}
              onChange={(e) => onChange({ showSkuOnInvoice: e.target.checked })}
              className="h-4 w-4 rounded border-slate-300 text-blue-700"
            />
            Show Product SKU &amp; Unit on Printed Invoices
          </label>

          <label className="flex items-center gap-2.5 text-xs font-medium text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              disabled={disabled}
              checked={draft.showSellerOnInvoice}
              onChange={(e) => onChange({ showSellerOnInvoice: e.target.checked })}
              className="h-4 w-4 rounded border-slate-300 text-blue-700"
            />
            Show Shopkeeper / Cashier Name on Printed Invoices
          </label>

          <label className="flex items-center gap-2.5 text-xs font-medium text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              disabled={disabled}
              checked={draft.showReturnPolicyOnInvoice}
              onChange={(e) => onChange({ showReturnPolicyOnInvoice: e.target.checked })}
              className="h-4 w-4 rounded border-slate-300 text-blue-700"
            />
            Print Return Policy Footer on Future Invoices
          </label>

          <label className="flex items-center gap-2.5 text-xs font-medium text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              disabled={disabled}
              checked={draft.autoPrintReceipt}
              onChange={(e) => onChange({ autoPrintReceipt: e.target.checked })}
              className="h-4 w-4 rounded border-slate-300 text-blue-700"
            />
            Auto-open Receipt Preview After POS Sale Completion
          </label>
        </div>

        <div className="flex items-center justify-between gap-3 pt-3 border-t border-slate-100">
          <p className="text-[11px] text-slate-500">
            Applies to future invoices. Previously issued invoices stay unchanged.
          </p>
          <button
            type="submit"
            disabled={saving || disabled}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-5 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60 shrink-0"
          >
            <Save className="h-4 w-4" />
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </div>
      </form>

      {/* Right: Live Interactive Preview (Colorful & Black/White) */}
      <div className="xl:col-span-6 xl:sticky xl:top-20 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:p-5 space-y-4">
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Live Invoice Preview
              </h3>
              <p className="text-[11px] text-slate-500">
                See exactly how your invoice looks in each size — Colorful or Black &amp; White.
              </p>
            </div>
            <span className="font-mono text-[11px] font-medium text-slate-600 bg-white border border-slate-200 rounded px-2 py-0.5">
              {effectiveSize} · {effectiveLayout}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Paper size switcher */}
            <div className="flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-lg">
              {(['58mm', '80mm', 'A4'] as PrintPaperSize[]).map((size) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => setPreviewSize(size)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                    effectiveSize === size
                      ? 'bg-blue-700 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {size}
                </button>
              ))}
            </div>

            {/* Layout switcher */}
            <div className="flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-lg">
              {(['classic', 'compact', 'modern'] as InvoiceLayoutStyle[]).map((l) => (
                <button
                  key={l}
                  type="button"
                  onClick={() => setPreviewLayout(l)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md capitalize transition-colors ${
                    effectiveLayout === l
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {l}
                </button>
              ))}
            </div>

            {/* Color / B&W / Compare switcher */}
            <div className="flex items-center gap-1 p-1 bg-white border border-slate-200 rounded-lg">
              <button
                type="button"
                onClick={() => setPreviewMode('color')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                  previewMode === 'color'
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Palette className="h-3 w-3" />
                Colorful
              </button>
              <button
                type="button"
                onClick={() => setPreviewMode('bw')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                  previewMode === 'bw'
                    ? 'bg-neutral-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Contrast className="h-3 w-3" />
                B&amp;W
              </button>
              <button
                type="button"
                onClick={() => setPreviewMode('compare')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                  previewMode === 'compare'
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Columns2 className="h-3 w-3" />
                Both
              </button>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200/80 bg-slate-100/70 p-3 sm:p-4">
          {previewMode === 'compare' ? (
            <div
              className={`grid gap-4 ${
                effectiveSize === 'A4' ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2'
              }`}
            >
              {renderSinglePreview('color', 'Colorful Preview')}
              {renderSinglePreview('bw', 'Black & White Preview')}
            </div>
          ) : (
            renderSinglePreview(
              previewMode,
              previewMode === 'color' ? 'Colorful Preview' : 'Black & White (Thermal / Laser) Preview'
            )
          )}
        </div>
      </div>
    </div>
  );
};
