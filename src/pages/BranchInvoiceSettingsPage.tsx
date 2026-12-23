import React, { useCallback, useEffect, useState } from 'react';
import { Store } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useAuth, type ShopSettings } from '../context/AuthContext.tsx';
import {
  InvoiceSettingsStudio,
  type InvoiceSettingsDraft,
} from '../components/InvoiceSettingsStudio.tsx';
import { DetailPageSkeleton } from '../components/Loaders.tsx';

interface InvoiceSettingsApiResponse {
  shopId: number | null;
  settings: (Partial<ShopSettings> & {
    shopName?: string;
    shopLogoUrl?: string | null;
    contactNumber?: string;
    shopEmail?: string | null;
    shopAddress?: string;
    defaultInvoiceLayout?: 'classic' | 'compact' | 'modern';
    thermalPaperWidth?: '58mm' | '80mm' | 'A4';
    thankYouMessage?: string;
    invoiceFooter?: string;
    returnPolicy?: string;
    showSkuOnInvoice?: boolean;
    showSellerOnInvoice?: boolean;
    showReturnPolicyOnInvoice?: boolean;
    autoPrintReceipt?: boolean;
  }) | null;
}

const EMPTY_DRAFT: InvoiceSettingsDraft = {
  shopName: '',
  shopLogoUrl: null,
  contactNumber: '',
  shopEmail: '',
  shopAddress: '',
  defaultInvoiceLayout: 'classic',
  thermalPaperWidth: '80mm',
  thankYouMessage: '',
  invoiceFooter: '',
  returnPolicy: '',
  showSkuOnInvoice: true,
  showSellerOnInvoice: true,
  showReturnPolicyOnInvoice: true,
  autoPrintReceipt: false,
};

export const BranchInvoiceSettingsPage: React.FC = () => {
  const { user, settings: authSettings, refreshSettings } = useAuth();
  const [draft, setDraft] = useState<InvoiceSettingsDraft>(EMPTY_DRAFT);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<InvoiceSettingsApiResponse>('/api/settings/invoice');
      const s = res.settings;
      if (s) {
        setDraft({
          shopName: s.shopName || '',
          shopLogoUrl: s.shopLogoUrl ?? null,
          contactNumber: s.contactNumber || '',
          shopEmail: s.shopEmail || '',
          shopAddress: s.shopAddress || '',
          defaultInvoiceLayout: s.defaultInvoiceLayout || 'classic',
          thermalPaperWidth: s.thermalPaperWidth || '80mm',
          thankYouMessage: s.thankYouMessage || s.invoiceFooter || '',
          invoiceFooter: s.invoiceFooter || '',
          returnPolicy: s.returnPolicy || '',
          showSkuOnInvoice: s.showSkuOnInvoice ?? true,
          showSellerOnInvoice: s.showSellerOnInvoice ?? true,
          showReturnPolicyOnInvoice: s.showReturnPolicyOnInvoice ?? true,
          autoPrintReceipt: Boolean(s.autoPrintReceipt),
        });
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load branch invoice settings');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setSuccessMsg(null);
    try {
      // Never send shopName or shopLogoUrl from branch account — server also enforces 403
      const res = await apiFetch<InvoiceSettingsApiResponse>('/api/settings/invoice', {
        method: 'PATCH',
        body: JSON.stringify({
          contactNumber: draft.contactNumber.trim(),
          shopEmail: draft.shopEmail.trim() || null,
          shopAddress: draft.shopAddress.trim(),
          defaultInvoiceLayout: draft.defaultInvoiceLayout,
          thermalPaperWidth: draft.thermalPaperWidth,
          thankYouMessage: draft.thankYouMessage.trim(),
          invoiceFooter: draft.invoiceFooter.trim(),
          returnPolicy: draft.returnPolicy.trim(),
          showSkuOnInvoice: draft.showSkuOnInvoice,
          showSellerOnInvoice: draft.showSellerOnInvoice,
          showReturnPolicyOnInvoice: draft.showReturnPolicyOnInvoice,
          autoPrintReceipt: draft.autoPrintReceipt,
        }),
      });
      if (res.settings) {
        const s = res.settings;
        setDraft({
          shopName: s.shopName || draft.shopName,
          shopLogoUrl: s.shopLogoUrl ?? draft.shopLogoUrl,
          contactNumber: s.contactNumber || draft.contactNumber,
          shopEmail: s.shopEmail || '',
          shopAddress: s.shopAddress || draft.shopAddress,
          defaultInvoiceLayout: s.defaultInvoiceLayout || draft.defaultInvoiceLayout,
          thermalPaperWidth: s.thermalPaperWidth || draft.thermalPaperWidth,
          thankYouMessage: s.thankYouMessage || '',
          invoiceFooter: s.invoiceFooter || '',
          returnPolicy: s.returnPolicy || '',
          showSkuOnInvoice: s.showSkuOnInvoice ?? true,
          showSellerOnInvoice: s.showSellerOnInvoice ?? true,
          showReturnPolicyOnInvoice: s.showReturnPolicyOnInvoice ?? true,
          autoPrintReceipt: Boolean(s.autoPrintReceipt),
        });
      }
      await refreshSettings();
      setSuccessMsg('Branch invoice settings saved. Past invoices remain unchanged.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save branch invoice settings');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <DetailPageSkeleton />;
  }

  const branchLabel = user?.assignedShopName
    ? `${user.assignedShopCode ? `${user.assignedShopCode} · ` : ''}${user.assignedShopName}`
    : 'Your Branch';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-900">
            Branch Invoice Settings
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Customize your branch receipts with live Colorful and Black &amp; White previews.
          </p>
        </div>
        <div className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700">
          <Store className="h-3.5 w-3.5 text-blue-700" />
          <span className="font-mono font-medium">{branchLabel}</span>
        </div>
      </div>

      <InvoiceSettingsStudio
        role="seller"
        draft={draft}
        onChange={(patch) => setDraft((prev) => ({ ...prev, ...patch }))}
        onSave={handleSave}
        saving={saving}
        branchLabel={branchLabel}
        error={error}
        successMsg={successMsg}
        baseSettings={authSettings}
      />
    </div>
  );
};
