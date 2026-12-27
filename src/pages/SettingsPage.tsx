import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Bell,
  Building2,
  CheckCircle2,
  Clock,
  CreditCard,
  DatabaseBackup,
  Download,
  FileText,
  Globe,
  Loader2,
  Lock,
  Package,
  Palette,
  RotateCcw,
  ShieldCheck,
  Sliders,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import { useAuth, type ShopSettings } from '../context/AuthContext.tsx';
import { TargetShopBanner, useTargetWriteShop } from '../components/OwnerWriteShopSelector.tsx';
import { REFUND_METHOD_LABELS, REFUND_METHODS } from '../shared/catalog.ts';
import { NotificationSettingsPage } from './NotificationSettingsPage.tsx';
import { SecuritySettingsSection } from '../components/settings/SecuritySettingsSection.tsx';
import { BackupsSettingsSection } from '../components/settings/BackupsSettingsSection.tsx';
import { SystemHealthSection } from '../components/settings/SystemHealthSection.tsx';
import {
  SETTINGS_SECTIONS,
  type OwnerSettingsHubResponse,
  type SettingsSectionId,
} from '../components/settings/types.ts';
import { SettingsPanelSkeleton } from '../components/Loaders.tsx';
import {
  InvoiceSettingsStudio,
  type InvoiceSettingsDraft,
} from '../components/InvoiceSettingsStudio.tsx';

interface SettingsPageProps {
  initialSection?: SettingsSectionId;
  onNavigate?: (path: string) => void;
}

const SECTION_ICONS: Record<SettingsSectionId, React.ComponentType<{ className?: string }>> = {
  general: Sliders,
  'shop-info': Building2,
  branding: Palette,
  regional: Globe,
  invoice: FileText,
  inventory: Package,
  pos: CreditCard,
  udhar: Clock,
  returns: RotateCcw,
  notifications: Bell,
  security: Lock,
  backups: DatabaseBackup,
  'system-health': Activity,
};

const GROUPS: Array<string> = [
  'Store & Appearance',
  'Operations & Policies',
  'Protection & Recovery',
];

export const SettingsPage: React.FC<SettingsPageProps> = ({
  initialSection = 'general',
  onNavigate,
}) => {
  const { refreshSettings } = useAuth();
  const { overrideShopId, setOverrideShopId, effectiveShopId, shopHeaders, needsSelection, activeShops } =
    useTargetWriteShop();
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(initialSection);
  const [hub, setHub] = useState<OwnerSettingsHubResponse | null>(null);
  const [loadingHub, setLoadingHub] = useState(true);
  const [savingCategory, setSavingCategory] = useState<string | null>(null);
  const [exportingType, setExportingType] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  // General
  const [appName, setAppName] = useState('VelaCore');
  const [defaultDashboardPreset, setDefaultDashboardPreset] = useState<
    'today' | 'last7days' | 'last30days' | 'this_month'
  >('last30days');

  // Shop Information
  const [shopName, setShopName] = useState('');
  const [contactNumber, setContactNumber] = useState('');
  const [shopEmail, setShopEmail] = useState('');
  const [shopAddress, setShopAddress] = useState('');
  const [loginWelcomeSubtitle, setLoginWelcomeSubtitle] = useState('');

  // Branding & Appearance
  const [shopLogoUrl, setShopLogoUrl] = useState('');
  const [savedShopLogoUrl, setSavedShopLogoUrl] = useState('');
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [themePreference, setThemePreference] = useState<'light' | 'dark' | 'system'>('light');

  // Currency & Regional
  const [currencyDisplayFormat, setCurrencyDisplayFormat] = useState<'Rs.' | 'PKR'>('Rs.');
  const [dateFormat, setDateFormat] = useState<'DD MMM YYYY' | 'YYYY-MM-DD' | 'DD/MM/YYYY'>(
    'DD MMM YYYY'
  );

  // Invoice & Printing
  const [defaultInvoiceLayout, setDefaultInvoiceLayout] = useState<'classic' | 'compact' | 'modern'>(
    'classic'
  );
  const [thermalPaperWidth, setThermalPaperWidth] = useState<'58mm' | '80mm' | 'A4'>('80mm');
  const [thankYouMessage, setThankYouMessage] = useState('');
  const [invoiceFooter, setInvoiceFooter] = useState('');
  const [returnPolicy, setReturnPolicy] = useState('');
  const [showSkuOnInvoice, setShowSkuOnInvoice] = useState(true);
  const [showSellerOnInvoice, setShowSellerOnInvoice] = useState(true);
  const [showReturnPolicyOnInvoice, setShowReturnPolicyOnInvoice] = useState(true);

  // Inventory & Batches
  const [defaultLowStockLevel, setDefaultLowStockLevel] = useState('5');
  const [batchTrackingDefault, setBatchTrackingDefault] = useState(true);
  const [expiryTrackingDefault, setExpiryTrackingDefault] = useState(true);
  const [stockCountDiscrepancyNoteRequired, setStockCountDiscrepancyNoteRequired] = useState(true);

  // Sales & POS
  const [sellerMaxDiscountPercent, setSellerMaxDiscountPercent] = useState('0');
  const [allowSellerPriceOverride, setAllowSellerPriceOverride] = useState(false);
  const [paymentMethodsText, setPaymentMethodsText] = useState(
    'Cash, Bank Transfer, Digital Payment'
  );
  const [defaultPaymentMethod, setDefaultPaymentMethod] = useState('Cash');
  const [customerSelectionOptional, setCustomerSelectionOptional] = useState(true);
  const [defaultWalkInCustomerEnabled, setDefaultWalkInCustomerEnabled] = useState(true);
  const [autoPrintReceipt, setAutoPrintReceipt] = useState(false);
  const [posSearchMode, setPosSearchMode] = useState<'instant' | 'barcode_priority'>('instant');

  // Udhar & Late Charges (Global Owner-Only)
  const [udharLateChargeEnabled, setUdharLateChargeEnabled] = useState(true);
  const [udharGraceDays, setUdharGraceDays] = useState('15');
  const [udharChargeFrequency, setUdharChargeFrequency] = useState<'weekly' | 'monthly'>('weekly');
  const [udharChargePercent, setUdharChargePercent] = useState('5');

  // Returns & Refunds
  const [supportedRefundMethods, setSupportedRefundMethods] = useState<string[]>([
    ...REFUND_METHODS,
  ]);
  const [refundReminderHours, setRefundReminderHours] = useState('24');

  // User & Security Policy
  const [sessionTimeoutMinutes, setSessionTimeoutMinutes] = useState('480');
  const [maxLoginAttempts, setMaxLoginAttempts] = useState('5');

  // Backup Schedule Policy
  const [autoBackupEnabled, setAutoBackupEnabled] = useState(true);
  const [autoBackupFrequency, setAutoBackupFrequency] = useState<'daily' | 'weekly'>('daily');
  const [backupRetentionDays, setBackupRetentionDays] = useState('30');

  useEffect(() => {
    setActiveSection(initialSection);
  }, [initialSection]);

  const applySettingsToState = useCallback((s: ShopSettings) => {
    setAppName(s.appName || 'VelaCore');
    setDefaultDashboardPreset(s.defaultDashboardPreset || 'last30days');

    setShopName(s.shopName || '');
    setContactNumber(s.contactNumber || '');
    setShopEmail(s.shopEmail || '');
    setShopAddress(s.shopAddress || '');
    setLoginWelcomeSubtitle(s.loginWelcomeSubtitle || '');

    setShopLogoUrl(s.shopLogoUrl || '');
    setSavedShopLogoUrl(s.shopLogoUrl || '');
    setThemePreference(s.themePreference || 'light');

    setCurrencyDisplayFormat(s.currencyDisplayFormat || 'Rs.');
    setDateFormat(s.dateFormat || 'DD MMM YYYY');

    setDefaultInvoiceLayout(s.defaultInvoiceLayout || 'classic');
    setThermalPaperWidth(s.thermalPaperWidth || '80mm');
    setThankYouMessage(s.thankYouMessage || s.invoiceFooter || '');
    setInvoiceFooter(s.invoiceFooter || '');
    setReturnPolicy(s.returnPolicy || '');
    setShowSkuOnInvoice(s.showSkuOnInvoice ?? true);
    setShowSellerOnInvoice(s.showSellerOnInvoice ?? true);
    setShowReturnPolicyOnInvoice(s.showReturnPolicyOnInvoice ?? true);

    setDefaultLowStockLevel(String(s.defaultLowStockLevel ?? 5));
    setBatchTrackingDefault(s.batchTrackingDefault ?? true);
    setExpiryTrackingDefault(s.expiryTrackingDefault ?? true);
    setStockCountDiscrepancyNoteRequired(s.stockCountDiscrepancyNoteRequired ?? true);

    setSellerMaxDiscountPercent(String(s.sellerMaxDiscountPercent ?? 0));
    setAllowSellerPriceOverride(Boolean(s.allowSellerPriceOverride));
    const methods = s.paymentMethods?.length ? s.paymentMethods : ['Cash'];
    setPaymentMethodsText(methods.join(', '));
    setDefaultPaymentMethod(
      s.defaultPaymentMethod && methods.includes(s.defaultPaymentMethod)
        ? s.defaultPaymentMethod
        : methods[0]
    );
    setCustomerSelectionOptional(s.customerSelectionOptional ?? true);
    setDefaultWalkInCustomerEnabled(s.defaultWalkInCustomerEnabled ?? true);
    setAutoPrintReceipt(Boolean(s.autoPrintReceipt));
    setPosSearchMode(s.posSearchMode || 'instant');

    setUdharLateChargeEnabled(s.udharLateChargeEnabled ?? true);
    setUdharGraceDays(String(s.udharGraceDays ?? 15));
    setUdharChargeFrequency(s.udharChargeFrequency === 'monthly' ? 'monthly' : 'weekly');
    const resolvedPercent =
      s.udharChargePercent ??
      (s.udharChargeRateBps !== undefined ? Number((s.udharChargeRateBps / 100).toFixed(2)) : 5);
    setUdharChargePercent(String(resolvedPercent));

    setSupportedRefundMethods(
      s.supportedRefundMethods?.length ? s.supportedRefundMethods : [...REFUND_METHODS]
    );
    setRefundReminderHours(String(s.refundReminderHours ?? 24));

    setSessionTimeoutMinutes(String(s.sessionTimeoutMinutes ?? 480));
    setMaxLoginAttempts(String(s.maxLoginAttempts ?? 5));

    setAutoBackupEnabled(s.autoBackupEnabled ?? true);
    setAutoBackupFrequency(s.autoBackupFrequency || 'daily');
    setBackupRetentionDays(String(s.backupRetentionDays ?? 30));
  }, []);

  const loadHub = useCallback(async () => {
    setLoadingHub(true);
    try {
      const res = await apiFetch<OwnerSettingsHubResponse>(
        '/api/owner/settings',
        shopHeaders ? { headers: shopHeaders } : undefined
      );
      setHub(res);
      applySettingsToState(res.settings);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load system settings');
    } finally {
      setLoadingHub(false);
    }
  }, [applySettingsToState, effectiveShopId]);

  useEffect(() => {
    void loadHub();
  }, [loadHub]);

  const parsedPaymentMethods = useMemo(() => {
    const items = paymentMethodsText
      .split(',')
      .map((m) => m.trim())
      .filter(Boolean);
    return items.length > 0 ? Array.from(new Set(items)) : ['Cash'];
  }, [paymentMethodsText]);

  const selectSection = (id: SettingsSectionId) => {
    setError(null);
    setSavedMsg(null);
    setActiveSection(id);
    if (onNavigate) {
      onNavigate(`/owner/settings/${id}`);
    }
  };

  const GLOBAL_SECTIONS = useMemo(
    () =>
      new Set<SettingsSectionId>([
        'general',
        'regional',
        'udhar',
        'security',
        'backups',
        'system-health',
      ]),
    []
  );
  const isPureGlobalSection = GLOBAL_SECTIONS.has(activeSection);

  const patchSettings = async (
    category: string,
    payload: Record<string, unknown>,
    successText: string
  ) => {
    const shopCategories = new Set(['shop_info', 'invoice', 'inventory', 'pos', 'returns']);
    const isBranchBrandingSave = category === 'branding' && 'shopLogoUrl' in payload;

    if (needsSelection && (shopCategories.has(category) || isBranchBrandingSave)) {
      setError('Select a target branch above before editing branch-specific settings or logo.');
      return;
    }

    const sanitizedPayload =
      category === 'branding' && !isBranchBrandingSave
        ? { themePreference: payload.themePreference }
        : payload;

    setSavingCategory(category);
    setError(null);
    setSavedMsg(null);
    try {
      const res = await apiFetch<OwnerSettingsHubResponse>('/api/owner/settings', {
        method: 'PATCH',
        ...(shopHeaders ? { headers: shopHeaders } : {}),
        body: JSON.stringify({ category, ...sanitizedPayload }),
      });
      setHub((prev) => ({
        settings: res.settings,
        lockedPolicies: prev?.lockedPolicies || res.lockedPolicies,
        recentSettingsAuditLogs:
          res.recentSettingsAuditLogs || prev?.recentSettingsAuditLogs || [],
      }));
      applySettingsToState(res.settings);
      await refreshSettings();
      setSavedMsg(successText);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update settings');
    } finally {
      setSavingCategory(null);
    }
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (needsSelection) {
      setError('Select a target branch above before uploading a branch logo.');
      e.target.value = '';
      return;
    }
    setUploadingLogo(true);
    setError(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Failed to read selected logo file'));
        reader.readAsDataURL(file);
      });
      const res = await apiFetch<{ url: string }>('/api/uploads/logo', {
        method: 'POST',
        ...(shopHeaders ? { headers: shopHeaders } : {}),
        body: JSON.stringify({ fileName: file.name, mimeType: file.type, dataBase64: dataUrl }),
      });
      setShopLogoUrl(res.url);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Logo upload failed');
    } finally {
      setUploadingLogo(false);
    }
  };

  const toggleRefundMethod = (method: string) => {
    setSupportedRefundMethods((prev) => {
      if (prev.includes(method)) {
        if (prev.length <= 1) {
          setError('At least one refund method must remain enabled.');
          return prev;
        }
        return prev.filter((m) => m !== method);
      }
      setError(null);
      return [...prev, method];
    });
  };

  const currentSectionMeta =
    SETTINGS_SECTIONS.find((s) => s.id === activeSection) || SETTINGS_SECTIONS[0];

  if (loadingHub && !hub) {
    return <SettingsPanelSkeleton />;
  }

  return (
    <div className="space-y-6">
      {/* Top Status & Invariants Banner */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-blue-700" />
            <h2 className="font-display text-lg font-semibold text-slate-900">
              System Settings, Security &amp; Backups
            </h2>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Owner-only shop governance hub. Historical financial transactions, ledger entries, and
            issued invoice snapshots remain strictly immutable.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
          <span className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-slate-700">
            Currency: {hub?.lockedPolicies.currency || 'PKR'}
          </span>
          <span className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-slate-700">
            TZ: {hub?.lockedPolicies.timezone || 'Asia/Karachi'}
          </span>
          <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-emerald-800">
            Negative Stock: Blocked
          </span>
        </div>
      </div>

      {/* Mobile Section Selector */}
      <div className="lg:hidden rounded-xl border border-slate-200 bg-white p-4">
        <label className="block text-xs font-medium text-slate-600 mb-1.5">
          Settings Section
        </label>
        <select
          value={activeSection}
          onChange={(e) => selectSection(e.target.value as SettingsSectionId)}
          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
        >
          {SETTINGS_SECTIONS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.group} — {s.label}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Vertical Section Menu */}
        <aside className="hidden lg:block lg:col-span-3 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-4">
            {GROUPS.map((groupName) => (
              <div key={groupName}>
                <div className="px-2.5 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  {groupName}
                </div>
                <div className="space-y-0.5">
                  {SETTINGS_SECTIONS.filter((s) => s.group === groupName).map((sec) => {
                    const Icon = SECTION_ICONS[sec.id];
                    const active = activeSection === sec.id;
                    return (
                      <button
                        key={sec.id}
                        type="button"
                        onClick={() => selectSection(sec.id)}
                        className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors ${
                          active
                            ? 'bg-blue-700 text-white'
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <Icon className="h-4 w-4 shrink-0" />
                        <span className="truncate">{sec.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          {/* Quick Data Exports & Audit Shortcut */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5">
            <div className="text-xs font-semibold text-slate-900">Quick Exports &amp; Logs</div>
            <div className="grid grid-cols-1 gap-1.5">
              {[
                { type: 'products', label: 'Products CSV' },
                { type: 'orders', label: 'Sales & Orders CSV' },
                { type: 'inventory', label: 'Inventory Movements CSV' },
              ].map((item) => {
                const isExporting = exportingType === item.type;
                return (
                  <button
                    key={item.type}
                    type="button"
                    disabled={Boolean(exportingType)}
                    onClick={async () => {
                      setExportingType(item.type);
                      try {
                        await apiDownload(`/api/exports/${item.type}`, `velacore-${item.type}.csv`);
                      } finally {
                        setExportingType(null);
                      }
                    }}
                    className="flex items-center justify-between rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                  >
                    <span>{isExporting ? `Exporting ${item.label}...` : item.label}</span>
                    {isExporting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
                    ) : (
                      <Download className="h-3.5 w-3.5 text-slate-400" />
                    )}
                  </button>
                );
              })}
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('/owner/activity-logs')}
                  className="mt-1 text-left text-xs font-medium text-blue-700 hover:underline"
                >
                  Open Full Activity &amp; Audit Logs →
                </button>
              )}
            </div>
          </div>
        </aside>

        {/* Main Section Panel */}
        <div className="lg:col-span-9 space-y-5">
          {/* Active Section Header */}
          <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-blue-700">
                {currentSectionMeta.group}
              </div>
              <h3 className="font-display text-base font-semibold text-slate-900">
                {currentSectionMeta.label}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">{currentSectionMeta.description}</p>
            </div>
            {hub?.settings.updatedAt && (
              <div className="inline-flex items-center gap-1.5 text-xs font-mono text-slate-500">
                <Clock className="h-3.5 w-3.5" />
                Last saved: {formatDateTimeKarachi(hub.settings.updatedAt)}
              </div>
            )}
          </div>

          {isPureGlobalSection ? (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-indigo-950">
              <div>
                <span className="font-semibold">Global Platform Scope:</span> Settings in this
                section apply platform-wide across all branches.
              </div>
              <span className="font-mono text-[11px] font-medium text-indigo-800">
                platform_settings
              </span>
            </div>
          ) : (
            <TargetShopBanner
              label="Settings Branch Scope"
              compact
              overrideShopId={overrideShopId}
              setOverrideShopId={setOverrideShopId}
            />
          )}

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
              {error}
            </div>
          )}

          {savedMsg && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{savedMsg}</span>
            </div>
          )}

          {/* 1. General Settings (Global Platform) */}
          {activeSection === 'general' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void patchSettings(
                  'general',
                  {
                    appName: appName.trim(),
                    defaultDashboardPreset,
                    loginWelcomeSubtitle: loginWelcomeSubtitle.trim() || null,
                  },
                  'Global general platform settings saved.'
                );
              }}
              className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Application Name (Global)
                  </label>
                  <input
                    type="text"
                    required
                    value={appName}
                    onChange={(e) => setAppName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Shown in browser chrome, login page, and system headers across all branches.
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Default Owner Dashboard Date Range
                  </label>
                  <select
                    value={defaultDashboardPreset}
                    onChange={(e) =>
                      setDefaultDashboardPreset(
                        e.target.value as 'today' | 'last7days' | 'last30days' | 'this_month'
                      )
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="today">Today</option>
                    <option value="last7days">Last 7 Days</option>
                    <option value="last30days">Last 30 Days</option>
                    <option value="this_month">This Month</option>
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Login Screen Subtitle (Global, Optional)
                  </label>
                  <input
                    type="text"
                    value={loginWelcomeSubtitle}
                    onChange={(e) => setLoginWelcomeSubtitle(e.target.value)}
                    placeholder="e.g. Multi-Branch Retail Management System"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Displayed on the central sign-in screen before a user selects or enters a branch.
                  </p>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-slate-700">
                <div>
                  <span className="font-semibold text-slate-900">Multi-Shop Branch Architecture:</span>{' '}
                  Each branch maintains isolated inventory, POS invoices, expenses, and accounting ledgers under central Owner oversight.
                </div>
                <div>
                  <span className="font-semibold text-slate-900">Historical Immutability:</span>{' '}
                  Orders, invoices, returns, payments, and journal entries never mutate retroactively.
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingCategory === 'general'}
                  className="rounded-lg bg-blue-700 px-5 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {savingCategory === 'general' ? 'Saving...' : 'Save General Settings'}
                </button>
              </div>
            </form>
          )}

          {/* 2. Shop Information (Branch-Specific) */}
          {activeSection === 'shop-info' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void patchSettings(
                  'shop_info',
                  {
                    shopName: shopName.trim(),
                    contactNumber: contactNumber.trim(),
                    shopEmail: shopEmail.trim() || null,
                    shopAddress: shopAddress.trim(),
                  },
                  'Branch profile and contact information updated.'
                );
              }}
              className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Shop Display Name
                  </label>
                  <input
                    type="text"
                    required
                    value={shopName}
                    onChange={(e) => setShopName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Contact Phone Number
                  </label>
                  <input
                    type="text"
                    required
                    value={contactNumber}
                    onChange={(e) => setContactNumber(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Shop Email (Optional)
                  </label>
                  <input
                    type="email"
                    value={shopEmail}
                    onChange={(e) => setShopEmail(e.target.value)}
                    placeholder="shop@velacore.pk"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Shop Address
                  </label>
                  <input
                    type="text"
                    required
                    value={shopAddress}
                    onChange={(e) => setShopAddress(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="rounded-lg border border-blue-100 bg-blue-50/70 px-4 py-2.5 text-xs text-blue-900">
                Changes apply only to the selected branch&apos;s headers and newly issued invoices. Past invoices retain
                the shop name, phone, address, and logo captured at issuance.
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingCategory === 'shop_info' || needsSelection}
                  className="rounded-lg bg-blue-700 px-5 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {savingCategory === 'shop_info' ? 'Saving...' : 'Save Shop Information'}
                </button>
              </div>
            </form>
          )}

          {/* 3. Branding & Appearance (Branch Logo vs Global Theme) */}
          {activeSection === 'branding' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void patchSettings(
                    'branding',
                    { shopLogoUrl: shopLogoUrl || null },
                    'Branch logo updated.'
                  );
                }}
                className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col justify-between space-y-5"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs font-semibold text-slate-800">
                      Shop Logo (Branch-Specific)
                    </label>
                    <span className="font-mono text-[10px] text-blue-700 bg-blue-50 border border-blue-200 rounded px-1.5 py-0.5">
                      shop_settings
                    </span>
                  </div>
                  <div className="flex items-center gap-4">
                    {shopLogoUrl ? (
                      <img
                        src={shopLogoUrl}
                        alt="Shop Logo"
                        referrerPolicy="no-referrer"
                        className="h-16 w-16 rounded-xl object-cover border border-slate-200 bg-white"
                      />
                    ) : (
                      <div className="h-16 w-16 rounded-xl border border-dashed border-slate-300 bg-slate-50 flex items-center justify-center text-xs text-slate-400">
                        No Logo
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <label
                        className={`inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 ${
                          needsSelection || uploadingLogo
                            ? 'opacity-50 cursor-not-allowed'
                            : 'hover:bg-slate-50 cursor-pointer'
                        }`}
                      >
                        <Upload className="h-3.5 w-3.5" />
                        {uploadingLogo ? 'Uploading...' : 'Upload Logo (PNG/JPG/WEBP)'}
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          disabled={uploadingLogo || needsSelection}
                          onChange={handleLogoUpload}
                          className="hidden"
                        />
                      </label>
                      {shopLogoUrl && (
                        <button
                          type="button"
                          disabled={needsSelection}
                          onClick={() => setShopLogoUrl('')}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2.5 py-2 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Uploaded via secure magic-byte validation (`POST /api/uploads/logo`). Older logos
                    still used by historical invoices are protected from orphan cleanup.
                  </p>
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingCategory === 'branding' || uploadingLogo || needsSelection}
                    className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
                  >
                    {savingCategory === 'branding' ? 'Saving...' : 'Save Branch Logo'}
                  </button>
                </div>
              </form>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void patchSettings(
                    'branding',
                    { themePreference },
                    'Global platform theme preference updated.'
                  );
                }}
                className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col justify-between space-y-5"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs font-semibold text-slate-800">
                      Theme Preference (Global Platform)
                    </label>
                    <span className="font-mono text-[10px] text-indigo-700 bg-indigo-50 border border-indigo-200 rounded px-1.5 py-0.5">
                      platform_settings
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {(['light', 'dark', 'system'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setThemePreference(mode)}
                        className={`rounded-lg border px-3 py-2.5 text-xs font-medium capitalize transition-colors ${
                          themePreference === mode
                            ? 'border-blue-600 bg-blue-50 text-blue-800 font-semibold'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {mode}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Applies globally across all branches. Print views and thermal/A4 invoices always
                    render on clean white paper regardless of dark mode.
                  </p>
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingCategory === 'branding'}
                    className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
                  >
                    {savingCategory === 'branding' ? 'Saving...' : 'Save Global Theme'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* 4. Currency & Regional */}
          {activeSection === 'regional' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void patchSettings(
                  'regional',
                  {
                    currencyDisplayFormat,
                    dateFormat,
                  },
                  'Regional display preferences saved.'
                );
              }}
              className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                  <div className="text-[11px] font-medium text-slate-500">
                    Base Accounting Currency (Locked)
                  </div>
                  <div className="mt-1 font-mono text-sm font-semibold text-slate-900">
                    PKR (Pakistani Rupee — Integer Paisa Ledger)
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                  <div className="text-[11px] font-medium text-slate-500">
                    System Timezone (Locked)
                  </div>
                  <div className="mt-1 font-mono text-sm font-semibold text-slate-900">
                    Asia/Karachi (UTC+05:00)
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Currency Prefix Style
                  </label>
                  <select
                    value={currencyDisplayFormat}
                    onChange={(e) => setCurrencyDisplayFormat(e.target.value as 'Rs.' | 'PKR')}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="Rs.">Rs. (e.g. Rs. 1,250)</option>
                    <option value="PKR">PKR (e.g. PKR 1,250)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Date Display Format
                  </label>
                  <select
                    value={dateFormat}
                    onChange={(e) =>
                      setDateFormat(
                        e.target.value as 'DD MMM YYYY' | 'YYYY-MM-DD' | 'DD/MM/YYYY'
                      )
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="DD MMM YYYY">DD MMM YYYY (e.g. 05 Dec 2026)</option>
                    <option value="YYYY-MM-DD">YYYY-MM-DD (e.g. 2026-12-05)</option>
                    <option value="DD/MM/YYYY">DD/MM/YYYY (e.g. 05/12/2026)</option>
                  </select>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingCategory === 'regional'}
                  className="rounded-lg bg-blue-700 px-5 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {savingCategory === 'regional' ? 'Saving...' : 'Save Regional Preferences'}
                </button>
              </div>
            </form>
          )}

          {/* 5. Invoice & Printing */}
          {activeSection === 'invoice' && (() => {
            const selectedBranch = activeShops.find((s) => s.id === effectiveShopId);
            const branchLabel = selectedBranch
              ? `${selectedBranch.code} · ${selectedBranch.name}`
              : null;
            const invoiceDraft: InvoiceSettingsDraft = {
              shopName,
              shopLogoUrl: shopLogoUrl || null,
              contactNumber,
              shopEmail,
              shopAddress,
              defaultInvoiceLayout,
              thermalPaperWidth,
              thankYouMessage,
              invoiceFooter,
              returnPolicy,
              showSkuOnInvoice,
              showSellerOnInvoice,
              showReturnPolicyOnInvoice,
              autoPrintReceipt,
            };

            const handleInvoiceDraftChange = (patch: Partial<InvoiceSettingsDraft>) => {
              if (patch.shopName !== undefined) setShopName(patch.shopName);
              if (patch.shopLogoUrl !== undefined) setShopLogoUrl(patch.shopLogoUrl || '');
              if (patch.contactNumber !== undefined) setContactNumber(patch.contactNumber);
              if (patch.shopEmail !== undefined) setShopEmail(patch.shopEmail);
              if (patch.shopAddress !== undefined) setShopAddress(patch.shopAddress);
              if (patch.defaultInvoiceLayout !== undefined)
                setDefaultInvoiceLayout(patch.defaultInvoiceLayout);
              if (patch.thermalPaperWidth !== undefined)
                setThermalPaperWidth(patch.thermalPaperWidth);
              if (patch.thankYouMessage !== undefined) setThankYouMessage(patch.thankYouMessage);
              if (patch.invoiceFooter !== undefined) setInvoiceFooter(patch.invoiceFooter);
              if (patch.returnPolicy !== undefined) setReturnPolicy(patch.returnPolicy);
              if (patch.showSkuOnInvoice !== undefined) setShowSkuOnInvoice(patch.showSkuOnInvoice);
              if (patch.showSellerOnInvoice !== undefined)
                setShowSellerOnInvoice(patch.showSellerOnInvoice);
              if (patch.showReturnPolicyOnInvoice !== undefined)
                setShowReturnPolicyOnInvoice(patch.showReturnPolicyOnInvoice);
              if (patch.autoPrintReceipt !== undefined) setAutoPrintReceipt(patch.autoPrintReceipt);
            };

            const handleSaveInvoiceSettings = async () => {
              if (needsSelection) {
                setError(
                  'Select a target branch above before editing branch-specific invoice settings.'
                );
                return;
              }
              setSavingCategory('invoice');
              setError(null);
              setSavedMsg(null);
              try {
                await apiFetch('/api/settings/invoice', {
                  method: 'PATCH',
                  ...(shopHeaders ? { headers: shopHeaders } : {}),
                  body: JSON.stringify({
                    shopName: shopName.trim(),
                    shopLogoUrl: shopLogoUrl.trim() || null,
                    contactNumber: contactNumber.trim(),
                    shopEmail: shopEmail.trim() || null,
                    shopAddress: shopAddress.trim(),
                    defaultInvoiceLayout,
                    thermalPaperWidth,
                    thankYouMessage: thankYouMessage.trim(),
                    invoiceFooter: invoiceFooter.trim(),
                    returnPolicy: returnPolicy.trim(),
                    showSkuOnInvoice,
                    showSellerOnInvoice,
                    showReturnPolicyOnInvoice,
                    autoPrintReceipt,
                  }),
                });
                await loadHub();
                await refreshSettings();
                setSavedMsg(
                  'Invoice template, shop name, and printing settings updated. Historical invoices remain unchanged.'
                );
              } catch (err: unknown) {
                setError(
                  err instanceof Error ? err.message : 'Failed to update invoice settings'
                );
              } finally {
                setSavingCategory(null);
              }
            };

            return (
              <InvoiceSettingsStudio
                role="owner"
                draft={invoiceDraft}
                onChange={handleInvoiceDraftChange}
                onSave={handleSaveInvoiceSettings}
                saving={savingCategory === 'invoice'}
                disabled={needsSelection}
                branchLabel={branchLabel}
                error={error}
                successMsg={savedMsg}
                baseSettings={hub?.settings ?? null}
              />
            );
          })()}

          {/* 6. Inventory & Batches */}
          {activeSection === 'inventory' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void patchSettings(
                  'inventory',
                  {
                    defaultLowStockLevel: Math.max(
                      0,
                      parseInt(defaultLowStockLevel || '5', 10) || 0
                    ),
                    batchTrackingDefault,
                    expiryTrackingDefault,
                    stockCountDiscrepancyNoteRequired,
                  },
                  'Inventory and batch control defaults saved.'
                );
              }}
              className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Default Low Stock Threshold (Units)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={10000}
                    value={defaultLowStockLevel}
                    onChange={(e) => setDefaultLowStockLevel(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                </div>

                <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3.5">
                  <div className="text-[11px] font-medium text-emerald-700">
                    Negative Stock Protection (Enforced)
                  </div>
                  <div className="mt-1 text-xs font-semibold text-emerald-900">
                    Disabled — POS sales and adjustments cannot push stock below zero.
                  </div>
                </div>

                <div className="sm:col-span-2 flex flex-col gap-2.5 pt-1">
                  <label className="inline-flex items-center gap-2.5 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={batchTrackingDefault}
                      onChange={(e) => setBatchTrackingDefault(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    Default New Products to Batch / Lot Tracking
                  </label>
                  <label className="inline-flex items-center gap-2.5 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={expiryTrackingDefault}
                      onChange={(e) => setExpiryTrackingDefault(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    Default New Products to Expiry-Date Tracking
                  </label>
                  <label className="inline-flex items-center gap-2.5 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={stockCountDiscrepancyNoteRequired}
                      onChange={(e) => setStockCountDiscrepancyNoteRequired(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    Require Variance Reason Note When Confirming Stock Counts
                  </label>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingCategory === 'inventory' || needsSelection}
                  className="rounded-lg bg-blue-700 px-5 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {savingCategory === 'inventory' ? 'Saving...' : 'Save Inventory Defaults'}
                </button>
              </div>
            </form>
          )}

          {/* 7. Sales & POS Rules */}
          {activeSection === 'pos' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const chosenDefault = parsedPaymentMethods.includes(defaultPaymentMethod)
                  ? defaultPaymentMethod
                  : parsedPaymentMethods[0];
                void patchSettings(
                  'pos',
                  {
                    sellerMaxDiscountPercent: Math.min(
                      100,
                      Math.max(0, parseInt(sellerMaxDiscountPercent || '0', 10) || 0)
                    ),
                    allowSellerPriceOverride,
                    paymentMethods: parsedPaymentMethods,
                    defaultPaymentMethod: chosenDefault,
                    customerSelectionOptional,
                    defaultWalkInCustomerEnabled,
                    autoPrintReceipt,
                    posSearchMode,
                  },
                  'Sales and POS policies updated.'
                );
              }}
              className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Shopkeeper Max Discount Cap (%)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={sellerMaxDiscountPercent}
                    onChange={(e) => setSellerMaxDiscountPercent(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Set 0 to require Shop Owner for any POS discount.
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    POS Search Mode
                  </label>
                  <select
                    value={posSearchMode}
                    onChange={(e) =>
                      setPosSearchMode(e.target.value as 'instant' | 'barcode_priority')
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="instant">Instant Text Search (Name / SKU / Barcode)</option>
                    <option value="barcode_priority">Barcode Scanner Priority</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Enabled Payment Methods (comma-separated)
                  </label>
                  <input
                    type="text"
                    required
                    value={paymentMethodsText}
                    onChange={(e) => setPaymentMethodsText(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Default Payment Method
                  </label>
                  <select
                    value={
                      parsedPaymentMethods.includes(defaultPaymentMethod)
                        ? defaultPaymentMethod
                        : parsedPaymentMethods[0]
                    }
                    onChange={(e) => setDefaultPaymentMethod(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    {parsedPaymentMethods.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2 flex flex-col gap-2.5 pt-1">
                  <label className="inline-flex items-center gap-2.5 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allowSellerPriceOverride}
                      onChange={(e) => setAllowSellerPriceOverride(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    Allow Shopkeepers to Override Selling Prices at POS
                  </label>
                  <label className="inline-flex items-center gap-2.5 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={customerSelectionOptional}
                      onChange={(e) => setCustomerSelectionOptional(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    Customer Selection Optional (Allow Quick Checkout Without Named Customer)
                  </label>
                  <label className="inline-flex items-center gap-2.5 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={defaultWalkInCustomerEnabled}
                      onChange={(e) => setDefaultWalkInCustomerEnabled(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    Enable Default Walk-in Customer Selection at POS
                  </label>
                  <label className="inline-flex items-center gap-2.5 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoPrintReceipt}
                      onChange={(e) => setAutoPrintReceipt(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-700"
                    />
                    Automatically Open Receipt Preview After Sale Completion
                  </label>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingCategory === 'pos' || needsSelection}
                  className="rounded-lg bg-blue-700 px-5 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {savingCategory === 'pos' ? 'Saving...' : 'Save Sales & POS Settings'}
                </button>
              </div>
            </form>
          )}

          {/* 7b. Global Udhar & Late Charges Policy (Owner-Only) */}
          {activeSection === 'udhar' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const parsedGrace = Math.min(
                  365,
                  Math.max(0, parseInt(udharGraceDays || '15', 10) || 0)
                );
                const parsedPercent = Math.min(
                  100,
                  Math.max(0, Number(udharChargePercent || '0') || 0)
                );
                void patchSettings(
                  'udhar',
                  {
                    udharLateChargeEnabled,
                    udharGraceDays: parsedGrace,
                    udharChargeFrequency,
                    udharChargePercent: Number(parsedPercent.toFixed(2)),
                  },
                  'Global Udhar & late charge policy updated across all branches.'
                );
              }}
              className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
            >
              <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-4 py-3 text-xs text-blue-900">
                <strong>Global Multi-Branch Policy (Owner Only):</strong> Normal paid-in-full customers
                require only basic details (name; phone/CNIC optional). Any unpaid or partial{' '}
                <strong>Udhar</strong> sale requires a valid <strong>Contact Number</strong> and{' '}
                <strong>13-digit CNIC</strong>. Customers who settle or return within the free grace
                period pay <strong>Rs. 0</strong> extra.
              </div>

              <div>
                <label className="inline-flex items-center gap-2.5 text-sm font-medium text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={udharLateChargeEnabled}
                    onChange={(e) => setUdharLateChargeEnabled(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                  Enable Automatic Late Payment Charges on Overdue Udhar Across All Branches
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Free Grace Period (Days)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={365}
                    value={udharGraceDays}
                    onChange={(e) => setUdharGraceDays(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Default: 15 days from sale date (Asia/Karachi).
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Late Charge Cycle
                  </label>
                  <select
                    value={udharChargeFrequency}
                    onChange={(e) =>
                      setUdharChargeFrequency(
                        e.target.value === 'monthly' ? 'monthly' : 'weekly'
                      )
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="weekly">Weekly (Every 7 days)</option>
                    <option value="monthly">Monthly (Every 30 days)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Late Charge Rate (%)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.1"
                    value={udharChargePercent}
                    onChange={(e) => setUdharChargePercent(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Applied per overdue {udharChargeFrequency === 'monthly' ? '30-day' : '7-day'}{' '}
                    period on remaining unpaid balance.
                  </p>
                </div>
              </div>

              {(() => {
                const grace = Math.max(0, parseInt(udharGraceDays || '15', 10) || 0);
                const pct = Math.min(100, Math.max(0, Number(udharChargePercent || '0') || 0));
                const samplePrincipalPaisa = 1_000_000; // Rs. 10,000
                const onePeriodFee = udharLateChargeEnabled
                  ? Math.round((samplePrincipalPaisa * pct) / 100)
                  : 0;
                const twoPeriodFee = onePeriodFee * 2;
                return (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700 space-y-1">
                    <div className="font-semibold text-slate-900">
                      Example Calculation on Rs. 10,000 Unpaid Udhar
                    </div>
                    <div>
                      • Days 0 to {grace}: <strong className="text-emerald-700">Rs. 0.00</strong>{' '}
                      (full settlement or full return within grace period carries zero charges).
                    </div>
                    <div>
                      • After {grace} days ({udharChargeFrequency} @ {pct}%): Period 1 ={' '}
                      <strong className="font-mono">{formatPKR(onePeriodFee)}</strong> · Period 2 ={' '}
                      <strong className="font-mono">{formatPKR(twoPeriodFee)}</strong>.
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Shopkeepers can view and collect accrued late fees across branches, while only
                      the Owner can change these rates or waive fees.
                    </div>
                  </div>
                );
              })()}

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingCategory === 'udhar'}
                  className="rounded-lg bg-blue-700 px-5 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {savingCategory === 'udhar' ? 'Saving...' : 'Save Global Udhar Policy'}
                </button>
              </div>
            </form>
          )}

          {/* 8. Returns & Refunds */}
          {activeSection === 'returns' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (supportedRefundMethods.length === 0) {
                  setError('At least one refund method must be enabled.');
                  return;
                }
                void patchSettings(
                  'returns',
                  {
                    supportedRefundMethods,
                    refundReminderHours: Math.max(
                      1,
                      Math.min(720, parseInt(refundReminderHours || '24', 10) || 24)
                    ),
                  },
                  'Returns and refund settings saved (synced with overdue refund alert threshold).'
                );
              }}
              className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
            >
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-2">
                  Supported Refund Payout Methods
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {REFUND_METHODS.map((method) => {
                    const checked = supportedRefundMethods.includes(method);
                    return (
                      <label
                        key={method}
                        className={`flex items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs font-medium cursor-pointer ${
                          checked
                            ? 'border-blue-300 bg-blue-50/60 text-slate-900'
                            : 'border-slate-200 bg-white text-slate-600'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleRefundMethod(method)}
                          className="h-4 w-4 rounded border-slate-300 text-blue-700"
                        />
                        <span>{REFUND_METHOD_LABELS[method] || method}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Pending Refund Reminder SLA (Hours)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={720}
                    value={refundReminderHours}
                    onChange={(e) => setRefundReminderHours(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Automatically updates pending refund alert triggers in Alerts &amp; Automation.
                  </p>
                </div>

                <div className="rounded-lg border border-blue-100 bg-blue-50/70 p-3.5 text-xs text-blue-900">
                  <strong>Shopkeeper Return Access Policy:</strong> Shopkeepers are permitted to process
                  returns and issue supported refunds for their assigned branch without Owner
                  pre-approval. High-frequency/unusual returns remain flagged for Owner review.
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingCategory === 'returns' || needsSelection}
                  className="rounded-lg bg-blue-700 px-5 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  {savingCategory === 'returns' ? 'Saving...' : 'Save Returns & Refund Settings'}
                </button>
              </div>
            </form>
          )}

          {/* 9. Alerts & Automation (Reuses existing Phase 12 Settings Page cleanly) */}
          {activeSection === 'notifications' && (
            <NotificationSettingsPage
              mode="automation"
              onNavigate={onNavigate || (() => {})}
            />
          )}

          {/* 10. User & Security */}
          {activeSection === 'security' && (
            <SecuritySettingsSection
              sessionTimeoutMinutes={sessionTimeoutMinutes}
              setSessionTimeoutMinutes={setSessionTimeoutMinutes}
              maxLoginAttempts={maxLoginAttempts}
              setMaxLoginAttempts={setMaxLoginAttempts}
              savingPolicy={savingCategory === 'security'}
              onSavePolicy={(e) => {
                e.preventDefault();
                void patchSettings(
                  'security',
                  {
                    sessionTimeoutMinutes: Math.min(
                      1440,
                      Math.max(30, parseInt(sessionTimeoutMinutes || '480', 10) || 480)
                    ),
                    maxLoginAttempts: Math.min(
                      10,
                      Math.max(3, parseInt(maxLoginAttempts || '5', 10) || 5)
                    ),
                  },
                  'Security policy updated and applied to new logins.'
                );
              }}
              onNavigate={onNavigate || (() => {})}
            />
          )}

          {/* 11. Backup & Restore */}
          {activeSection === 'backups' && (
            <BackupsSettingsSection
              autoBackupEnabled={autoBackupEnabled}
              setAutoBackupEnabled={setAutoBackupEnabled}
              autoBackupFrequency={autoBackupFrequency}
              setAutoBackupFrequency={setAutoBackupFrequency}
              backupRetentionDays={backupRetentionDays}
              setBackupRetentionDays={setBackupRetentionDays}
              savingSchedule={savingCategory === 'backup'}
              onSaveSchedule={(e) => {
                e.preventDefault();
                void patchSettings(
                  'backup',
                  {
                    autoBackupEnabled,
                    autoBackupFrequency,
                    backupRetentionDays: Math.min(
                      365,
                      Math.max(7, parseInt(backupRetentionDays || '30', 10) || 30)
                    ),
                  },
                  'Automated backup schedule and retention policy saved.'
                );
              }}
            />
          )}

          {/* 12. System Health & Storage */}
          {activeSection === 'system-health' && <SystemHealthSection />}

          {/* Recent SETTINGS_UPDATED Audit Trail */}
          {hub?.recentSettingsAuditLogs && hub.recentSettingsAuditLogs.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between">
                <h4 className="font-display text-xs font-semibold text-slate-800 uppercase tracking-wider">
                  Recent Configuration Audit Trail
                </h4>
                {onNavigate && (
                  <button
                    type="button"
                    onClick={() => onNavigate('/owner/activity-logs')}
                    className="text-xs font-medium text-blue-700 hover:underline"
                  >
                    View All Audit Logs
                  </button>
                )}
              </div>
              <div className="divide-y divide-slate-100 text-xs">
                {hub.recentSettingsAuditLogs.slice(0, 6).map((log) => (
                  <div
                    key={log.id}
                    className="px-5 py-2.5 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-semibold text-slate-800">{log.action}</span>
                      <span className="text-slate-500">by {log.userName || 'Owner'}</span>
                    </div>
                    <div className="font-mono text-slate-500">
                      {log.ipAddress || 'local'} · {formatDateTimeKarachi(log.createdAt)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
