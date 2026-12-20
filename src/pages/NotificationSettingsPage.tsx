import React, { useCallback, useEffect, useState } from 'react';
import {
  BellRing,
  CheckCircle2,
  Clock,
  Lock,
  Play,
  RefreshCw,
  ShieldCheck,
  Sliders,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi } from '../lib/format.ts';
import type { AutomationJobName } from '../shared/catalog.ts';
import { TargetShopBanner, useTargetWriteShop } from '../components/OwnerWriteShopSelector.tsx';
import { SettingsPanelSkeleton } from '../components/Loaders.tsx';

interface NotificationSettingsPageProps {
  mode: 'preferences' | 'automation';
  onNavigate: (path: string) => void;
}

interface UserPrefs {
  inventoryEnabled: boolean;
  expiryEnabled: boolean;
  salesEnabled: boolean;
  returnsEnabled: boolean;
  refundsEnabled: boolean;
  customersEnabled: boolean;
  suppliersEnabled: boolean;
  accountingEnabled: boolean;
  systemEnabled: boolean;
  securityEnabled: boolean;
  dailySummaryEnabled: boolean;
  weeklySummaryEnabled: boolean;
}

interface ShopAlertSettings {
  lowStockAlertEnabled: boolean;
  lowStockThresholdOverride: number | null;
  expiryAlertDaysJson: number[];
  expiryAlertsEnabled: boolean;
  pendingRefundAlertHours: number;
  pendingRefundAlertsEnabled: boolean;
  customerBalanceThresholdPaisa: number;
  customerOverdueDays: number;
  customerBalanceAlertsEnabled: boolean;
  supplierPaymentAlertDays: number;
  supplierBalanceThresholdPaisa: number;
  supplierAlertsEnabled: boolean;
  largeAdjustmentThresholdUnits: number;
  largeStockLossThresholdPaisa: number;
  dailySummaryEnabled: boolean;
  weeklySummaryEnabled: boolean;
  dailySummaryTimeKarachi: string;
  weeklySummaryDayOfWeek: number;
  retentionDays: number;
  optionalChannelsJson: {
    emailEnabled: boolean;
    smsEnabled: boolean;
    whatsappEnabled: boolean;
  };
}

interface ProvidersConfigured {
  email: boolean;
  sms: boolean;
  whatsapp: boolean;
}

interface ScheduledJobRunRow {
  id: number;
  jobName: string;
  runKey: string;
  status: string;
  triggeredBy: string;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
  summaryJson: Record<string, unknown> | null;
  errorMessage: string | null;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const MANUAL_JOBS: Array<{ name: AutomationJobName; label: string; desc: string }> = [
  {
    name: 'daily-scan',
    label: 'Run Daily Scan',
    desc: 'Low stock, expiry, pending refunds, overdue balances, and daily summary.',
  },
  {
    name: 'weekly-summary',
    label: 'Run Weekly Summary',
    desc: 'Generate 7-day sales, returns, collections, and top product digest.',
  },
  {
    name: 'expiry-scan',
    label: 'Run Expiry Scan',
    desc: 'Scan active batches for expired, near-expiry, and missing-expiry items.',
  },
  {
    name: 'outstanding-balances',
    label: 'Run Balance Scan',
    desc: 'Evaluate overdue pending refunds, customer receivables, and supplier payables.',
  },
  {
    name: 'notification-cleanup',
    label: 'Run Cleanup',
    desc: 'Delete expired notifications and aged read items past retention days.',
  },
];

function paisaToInput(paisa: number): string {
  return (Number(paisa || 0) / 100).toFixed(2);
}

export const NotificationSettingsPage: React.FC<NotificationSettingsPageProps> = ({
  mode,
  onNavigate,
}) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const { overrideShopId, setOverrideShopId, effectiveShopId, shopHeaders, needsSelection } =
    useTargetWriteShop();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // User Preferences State
  const [prefs, setPrefs] = useState<UserPrefs | null>(null);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [prefsMsg, setPrefsMsg] = useState<string | null>(null);

  // Owner Business Settings State
  const [lowStockAlertEnabled, setLowStockAlertEnabled] = useState(true);
  const [lowStockThresholdOverride, setLowStockThresholdOverride] = useState('');
  const [expiryAlertsEnabled, setExpiryAlertsEnabled] = useState(true);
  const [expiryWindowsInput, setExpiryWindowsInput] = useState('7, 30, 60, 90');
  const [pendingRefundAlertsEnabled, setPendingRefundAlertsEnabled] = useState(true);
  const [pendingRefundAlertHours, setPendingRefundAlertHours] = useState('24');
  const [customerBalanceAlertsEnabled, setCustomerBalanceAlertsEnabled] = useState(true);
  const [customerBalanceThresholdPkr, setCustomerBalanceThresholdPkr] = useState('5000.00');
  const [customerOverdueDays, setCustomerOverdueDays] = useState('14');
  const [supplierAlertsEnabled, setSupplierAlertsEnabled] = useState(true);
  const [supplierBalanceThresholdPkr, setSupplierBalanceThresholdPkr] = useState('5000.00');
  const [supplierPaymentAlertDays, setSupplierPaymentAlertDays] = useState('7');
  const [largeAdjustmentThresholdUnits, setLargeAdjustmentThresholdUnits] = useState('20');
  const [largeStockLossThresholdPkr, setLargeStockLossThresholdPkr] = useState('5000.00');
  const [dailySummaryEnabled, setDailySummaryEnabled] = useState(true);
  const [dailySummaryTimeKarachi, setDailySummaryTimeKarachi] = useState('21:00');
  const [weeklySummaryEnabled, setWeeklySummaryEnabled] = useState(true);
  const [weeklySummaryDayOfWeek, setWeeklySummaryDayOfWeek] = useState('0');
  const [retentionDays, setRetentionDays] = useState('90');
  const [emailEnabled, setEmailEnabled] = useState(false);
  const [smsEnabled, setSmsEnabled] = useState(false);
  const [whatsappEnabled, setWhatsappEnabled] = useState(false);
  const [providersConfigured, setProvidersConfigured] = useState<ProvidersConfigured>({
    email: false,
    sms: false,
    whatsapp: false,
  });
  const [savingShopRules, setSavingShopRules] = useState(false);
  const [shopRulesMsg, setShopRulesMsg] = useState<string | null>(null);

  // Scheduled Job Runner & History State
  const [jobRuns, setJobRuns] = useState<ScheduledJobRunRow[]>([]);
  const [cronSecretConfigured, setCronSecretConfigured] = useState(false);
  const [runningJob, setRunningJob] = useState<AutomationJobName | null>(null);
  const [jobMsg, setJobMsg] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const prefRes = await apiFetch<{ preferences: UserPrefs }>('/api/user/notification-preferences');
      setPrefs(prefRes.preferences);

      if (isOwner) {
        const [shopRes, jobsRes] = await Promise.all([
          apiFetch<{ settings: ShopAlertSettings; providersConfigured: ProvidersConfigured }>(
            '/api/owner/notification-settings',
            shopHeaders ? { headers: shopHeaders } : undefined
          ),
          apiFetch<{ runs: ScheduledJobRunRow[]; cronSecretConfigured: boolean }>(
            '/api/owner/automation/jobs?limit=25'
          ),
        ]);

        const s = shopRes.settings;
        setLowStockAlertEnabled(Boolean(s.lowStockAlertEnabled));
        setLowStockThresholdOverride(
          s.lowStockThresholdOverride !== null && s.lowStockThresholdOverride !== undefined
            ? String(s.lowStockThresholdOverride)
            : ''
        );
        setExpiryAlertsEnabled(Boolean(s.expiryAlertsEnabled));
        setExpiryWindowsInput((s.expiryAlertDaysJson || [7, 30, 60, 90]).join(', '));
        setPendingRefundAlertsEnabled(Boolean(s.pendingRefundAlertsEnabled));
        setPendingRefundAlertHours(String(s.pendingRefundAlertHours ?? 24));
        setCustomerBalanceAlertsEnabled(Boolean(s.customerBalanceAlertsEnabled));
        setCustomerBalanceThresholdPkr(paisaToInput(s.customerBalanceThresholdPaisa));
        setCustomerOverdueDays(String(s.customerOverdueDays ?? 14));
        setSupplierAlertsEnabled(Boolean(s.supplierAlertsEnabled));
        setSupplierBalanceThresholdPkr(paisaToInput(s.supplierBalanceThresholdPaisa));
        setSupplierPaymentAlertDays(String(s.supplierPaymentAlertDays ?? 7));
        setLargeAdjustmentThresholdUnits(String(s.largeAdjustmentThresholdUnits ?? 20));
        setLargeStockLossThresholdPkr(paisaToInput(s.largeStockLossThresholdPaisa));
        setDailySummaryEnabled(Boolean(s.dailySummaryEnabled));
        setDailySummaryTimeKarachi(s.dailySummaryTimeKarachi || '21:00');
        setWeeklySummaryEnabled(Boolean(s.weeklySummaryEnabled));
        setWeeklySummaryDayOfWeek(String(s.weeklySummaryDayOfWeek ?? 0));
        setRetentionDays(String(s.retentionDays ?? 90));
        setEmailEnabled(Boolean(s.optionalChannelsJson?.emailEnabled));
        setSmsEnabled(Boolean(s.optionalChannelsJson?.smsEnabled));
        setWhatsappEnabled(Boolean(s.optionalChannelsJson?.whatsappEnabled));
        setProvidersConfigured(
          shopRes.providersConfigured || { email: false, sms: false, whatsapp: false }
        );

        setJobRuns(jobsRes.runs || []);
        setCronSecretConfigured(Boolean(jobsRes.cronSecretConfigured));
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load notification configuration');
    } finally {
      setLoading(false);
    }
  }, [isOwner, effectiveShopId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSavePrefs = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prefs) return;
    setSavingPrefs(true);
    setError(null);
    setPrefsMsg(null);
    try {
      const payload: Partial<UserPrefs> = {
        inventoryEnabled: prefs.inventoryEnabled,
        salesEnabled: prefs.salesEnabled,
        returnsEnabled: prefs.returnsEnabled,
        refundsEnabled: prefs.refundsEnabled,
        systemEnabled: prefs.systemEnabled,
        securityEnabled: true,
      };
      if (isOwner) {
        payload.expiryEnabled = prefs.expiryEnabled;
        payload.customersEnabled = prefs.customersEnabled;
        payload.suppliersEnabled = prefs.suppliersEnabled;
        payload.accountingEnabled = prefs.accountingEnabled;
        payload.dailySummaryEnabled = prefs.dailySummaryEnabled;
        payload.weeklySummaryEnabled = prefs.weeklySummaryEnabled;
      }
      const res = await apiFetch<{ preferences: UserPrefs }>('/api/user/notification-preferences', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setPrefs(res.preferences);
      setPrefsMsg('Your notification preferences have been saved.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save preferences');
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleSaveShopRules = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner) return;
    if (needsSelection) {
      setError('Select a target branch above before updating branch alert rules.');
      return;
    }
    setSavingShopRules(true);
    setError(null);
    setShopRulesMsg(null);
    try {
      const parsedWindows = expiryWindowsInput
        .split(',')
        .map((v) => parseInt(v.trim(), 10))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 365);

      if (parsedWindows.length === 0) {
        throw new Error('Provide at least one valid expiry alert window between 1 and 365 days.');
      }

      const res = await apiFetch<{ providersConfigured: ProvidersConfigured }>(
        '/api/owner/notification-settings',
        {
          method: 'PATCH',
          ...(shopHeaders ? { headers: shopHeaders } : {}),
          body: JSON.stringify({
            lowStockAlertEnabled,
            lowStockThresholdOverride:
              lowStockThresholdOverride.trim() === ''
                ? null
                : parseInt(lowStockThresholdOverride, 10),
            expiryAlertsEnabled,
            expiryAlertDaysJson: parsedWindows,
            pendingRefundAlertsEnabled,
            pendingRefundAlertHours: parseInt(pendingRefundAlertHours || '24', 10),
            customerBalanceAlertsEnabled,
            customerBalanceThresholdPkr: customerBalanceThresholdPkr || '0',
            customerOverdueDays: parseInt(customerOverdueDays || '14', 10),
            supplierAlertsEnabled,
            supplierBalanceThresholdPkr: supplierBalanceThresholdPkr || '0',
            supplierPaymentAlertDays: parseInt(supplierPaymentAlertDays || '7', 10),
            largeAdjustmentThresholdUnits: parseInt(largeAdjustmentThresholdUnits || '20', 10),
            largeStockLossThresholdPkr: largeStockLossThresholdPkr || '0',
            dailySummaryEnabled,
            dailySummaryTimeKarachi,
            weeklySummaryEnabled,
            weeklySummaryDayOfWeek: parseInt(weeklySummaryDayOfWeek || '0', 10),
            retentionDays: parseInt(retentionDays || '90', 10),
            optionalChannelsJson: {
              emailEnabled,
              smsEnabled,
              whatsappEnabled,
            },
          }),
        }
      );
      setProvidersConfigured(res.providersConfigured);
      setShopRulesMsg('Shop-wide alert rules and automation thresholds updated.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save shop alert rules');
    } finally {
      setSavingShopRules(false);
    }
  };

  const handleRunManualJob = async (jobName: AutomationJobName) => {
    if (!isOwner) return;
    setRunningJob(jobName);
    setError(null);
    setJobMsg(null);
    try {
      const res = await apiFetch<{ skippedLocked?: boolean; jobRun: ScheduledJobRunRow }>(
        `/api/owner/automation/jobs/${jobName}/run`,
        {
          method: 'POST',
          body: JSON.stringify({ force: true }),
        }
      );
      setJobMsg(
        res.skippedLocked
          ? `Job "${jobName}" was skipped because another execution is already running.`
          : `Job "${jobName}" completed successfully.`
      );
      const jobsRes = await apiFetch<{ runs: ScheduledJobRunRow[]; cronSecretConfigured: boolean }>(
        '/api/owner/automation/jobs?limit=25'
      );
      setJobRuns(jobsRes.runs || []);
      setCronSecretConfigured(Boolean(jobsRes.cronSecretConfigured));
      window.dispatchEvent(new Event('velacore:notifications-updated'));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : `Job "${jobName}" failed`);
    } finally {
      setRunningJob(null);
    }
  };

  if (loading) {
    return <SettingsPanelSkeleton />;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-xl border border-slate-200 bg-white p-5">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">
            {isOwner && mode === 'automation'
              ? 'Alerts, Thresholds & Business Automation'
              : 'Notification Preferences'}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {isOwner
              ? 'Configure personal alert categories, shop-wide trigger thresholds, and run scheduled automation checks.'
              : 'Manage which operational alert categories you receive in your counter inbox.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate(isOwner ? '/owner/notifications' : '/seller/notifications')}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 self-start sm:self-auto"
        >
          <BellRing className="h-3.5 w-3.5 text-blue-700" />
          Open Notification Center
        </button>
      </div>

      {isOwner && (
        <TargetShopBanner
          label="Alert Rules Branch Scope"
          compact
          overrideShopId={overrideShopId}
          setOverrideShopId={setOverrideShopId}
        />
      )}

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-700">
          {error}
        </div>
      )}

      {/* Section 1: Per-User Notification Preferences */}
      {prefs && (
        <form
          onSubmit={handleSavePrefs}
          className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
        >
          <div className="flex items-center gap-2">
            <Sliders className="h-4 w-4 text-blue-700" />
            <h3 className="font-display text-sm font-semibold text-slate-900">
              My Alert Subscriptions
            </h3>
          </div>

          {prefsMsg && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4" />
              {prefsMsg}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {(
              [
                { key: 'inventoryEnabled', label: 'Inventory & Stock Alerts', desc: 'Low stock, out of stock, adjustments' },
                { key: 'salesEnabled', label: 'Sales Activity', desc: 'Completed POS sales & cancellations' },
                { key: 'returnsEnabled', label: 'Customer Returns', desc: 'Flagged returns & high-value notices' },
                { key: 'refundsEnabled', label: 'Pending Refunds', desc: 'Open or overdue pending customer refunds' },
                { key: 'systemEnabled', label: 'System Events', desc: 'Operational & backup notices' },
              ] as Array<{ key: keyof UserPrefs; label: string; desc: string }>
            ).map((item) => (
              <label
                key={item.key}
                className="flex items-start gap-2.5 rounded-lg border border-slate-200 p-3 cursor-pointer hover:bg-slate-50"
              >
                <input
                  type="checkbox"
                  checked={Boolean(prefs[item.key])}
                  onChange={(e) => setPrefs({ ...prefs, [item.key]: e.target.checked })}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700"
                />
                <div>
                  <div className="text-xs font-medium text-slate-900">{item.label}</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">{item.desc}</div>
                </div>
              </label>
            ))}

            {isOwner &&
              (
                [
                  { key: 'expiryEnabled', label: 'Batch & Expiry Alerts', desc: 'Expired, near-expiry, missing expiry dates' },
                  { key: 'customersEnabled', label: 'Customer Balances', desc: 'High/overdue customer receivables' },
                  { key: 'suppliersEnabled', label: 'Supplier Payables', desc: 'High/overdue supplier balances' },
                  { key: 'accountingEnabled', label: 'Accounting & Summaries', desc: 'Financial health & ledger digests' },
                  { key: 'dailySummaryEnabled', label: 'Daily Shop Summary', desc: 'End-of-day sales & stock recap' },
                  { key: 'weeklySummaryEnabled', label: 'Weekly Shop Summary', desc: '7-day sales & top products digest' },
                ] as Array<{ key: keyof UserPrefs; label: string; desc: string }>
              ).map((item) => (
                <label
                  key={item.key}
                  className="flex items-start gap-2.5 rounded-lg border border-slate-200 p-3 cursor-pointer hover:bg-slate-50"
                >
                  <input
                    type="checkbox"
                    checked={Boolean(prefs[item.key])}
                    onChange={(e) => setPrefs({ ...prefs, [item.key]: e.target.checked })}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                  <div>
                    <div className="text-xs font-medium text-slate-900">{item.label}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">{item.desc}</div>
                  </div>
                </label>
              ))}

            <div className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <input
                type="checkbox"
                checked
                disabled
                readOnly
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-500 cursor-not-allowed"
              />
              <div>
                <div className="flex items-center gap-1.5 text-xs font-medium text-slate-900">
                  <Lock className="h-3 w-3 text-slate-500" />
                  Security Alerts (Mandatory)
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  Failed logins, lockouts, and password updates cannot be muted.
                </div>
              </div>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingPrefs}
              className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
            >
              {savingPrefs ? 'Saving...' : 'Save My Preferences'}
            </button>
          </div>
        </form>
      )}

      {/* Section 2: Owner-only Business Rules & Automation Runner */}
      {isOwner && (
        <>
          <form
            onSubmit={handleSaveShopRules}
            className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
          >
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Shop Alert Thresholds & Schedules (Asia/Karachi)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Server-side thresholds evaluated on real-time shop events and scheduled automation runs.
              </p>
            </div>

            {shopRulesMsg && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800 flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4" />
                {shopRulesMsg}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              <div className="rounded-lg border border-slate-200 p-4 space-y-3">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={lowStockAlertEnabled}
                    onChange={(e) => setLowStockAlertEnabled(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                  Low Stock Monitoring
                </label>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">
                    Global Override Qty (blank = product min stock)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={10000}
                    value={lowStockThresholdOverride}
                    onChange={(e) => setLowStockThresholdOverride(e.target.value)}
                    placeholder="Per-product threshold"
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs"
                  />
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 p-4 space-y-3">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={expiryAlertsEnabled}
                    onChange={(e) => setExpiryAlertsEnabled(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                  Expiry Windows Monitoring
                </label>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">
                    Alert Windows (days, comma-separated)
                  </label>
                  <input
                    type="text"
                    value={expiryWindowsInput}
                    onChange={(e) => setExpiryWindowsInput(e.target.value)}
                    placeholder="7, 30, 60, 90"
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs"
                  />
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 p-4 space-y-3">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pendingRefundAlertsEnabled}
                    onChange={(e) => setPendingRefundAlertsEnabled(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                  Pending Refund Escalation
                </label>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">
                    Escalate After (hours)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={720}
                    value={pendingRefundAlertHours}
                    onChange={(e) => setPendingRefundAlertHours(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs"
                  />
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 p-4 space-y-3">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={customerBalanceAlertsEnabled}
                    onChange={(e) => setCustomerBalanceAlertsEnabled(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                  Customer Balance Alerts
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-600 mb-1">Threshold (PKR)</label>
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      value={customerBalanceThresholdPkr}
                      onChange={(e) => setCustomerBalanceThresholdPkr(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-600 mb-1">Overdue (Days)</label>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={customerOverdueDays}
                      onChange={(e) => setCustomerOverdueDays(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
                    />
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 p-4 space-y-3">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={supplierAlertsEnabled}
                    onChange={(e) => setSupplierAlertsEnabled(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                  Supplier Payable Alerts
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-600 mb-1">Threshold (PKR)</label>
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      value={supplierBalanceThresholdPkr}
                      onChange={(e) => setSupplierBalanceThresholdPkr(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-600 mb-1">Due Age (Days)</label>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={supplierPaymentAlertDays}
                      onChange={(e) => setSupplierPaymentAlertDays(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
                    />
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 p-4 space-y-3">
                <div className="text-xs font-semibold text-slate-800">
                  Large Adjustment &amp; Loss Triggers
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-600 mb-1">Units (&gt;=)</label>
                    <input
                      type="number"
                      min={1}
                      max={100000}
                      value={largeAdjustmentThresholdUnits}
                      onChange={(e) => setLargeAdjustmentThresholdUnits(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-600 mb-1">Loss Cost (PKR)</label>
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      value={largeStockLossThresholdPkr}
                      onChange={(e) => setLargeStockLossThresholdPkr(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
                    />
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 p-4 space-y-3">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={dailySummaryEnabled}
                    onChange={(e) => setDailySummaryEnabled(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                  Daily Summary Digest
                </label>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">
                    Karachi Target Time (HH:MM)
                  </label>
                  <input
                    type="text"
                    pattern="^([01]\d|2[0-3]):[0-5]\d$"
                    value={dailySummaryTimeKarachi}
                    onChange={(e) => setDailySummaryTimeKarachi(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs"
                  />
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 p-4 space-y-3">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={weeklySummaryEnabled}
                    onChange={(e) => setWeeklySummaryEnabled(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-700"
                  />
                  Weekly Summary Digest
                </label>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">Summary Weekday</label>
                  <select
                    value={weeklySummaryDayOfWeek}
                    onChange={(e) => setWeeklySummaryDayOfWeek(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    {WEEKDAYS.map((day, idx) => (
                      <option key={day} value={String(idx)}>
                        {day}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 p-4 space-y-3">
                <div className="text-xs font-semibold text-slate-800">Retention Window</div>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">
                    Keep Notifications (days)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={3650}
                    value={retentionDays}
                    onChange={(e) => setRetentionDays(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs"
                  />
                </div>
              </div>
            </div>

            {/* Optional Future External Delivery Channels */}
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2.5">
              <div className="text-xs font-semibold text-slate-800">
                Optional External Channels (Environment-Gated)
              </div>
              <p className="text-[11px] text-slate-500">
                In-app notifications are always active. External providers require server credentials; unconfigured channels are recorded transparently as skipped without simulated delivery.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                {[
                  {
                    key: 'email',
                    label: 'Email Channel',
                    checked: emailEnabled,
                    onChange: setEmailEnabled,
                    configured: providersConfigured.email,
                  },
                  {
                    key: 'sms',
                    label: 'SMS Channel',
                    checked: smsEnabled,
                    onChange: setSmsEnabled,
                    configured: providersConfigured.sms,
                  },
                  {
                    key: 'whatsapp',
                    label: 'WhatsApp Channel',
                    checked: whatsappEnabled,
                    onChange: setWhatsappEnabled,
                    configured: providersConfigured.whatsapp,
                  },
                ].map((ch) => (
                  <label
                    key={ch.key}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2 text-xs font-medium text-slate-800">
                      <input
                        type="checkbox"
                        checked={ch.checked}
                        onChange={(e) => ch.onChange(e.target.checked)}
                        className="h-4 w-4 rounded border-slate-300 text-blue-700"
                      />
                      {ch.label}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        ch.configured
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : 'bg-slate-100 text-slate-500 border border-slate-200'
                      }`}
                    >
                      {ch.configured ? 'Configured' : 'Not configured'}
                    </span>
                  </label>
                ))}
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingShopRules || needsSelection}
                className="rounded-lg bg-slate-900 px-5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
              >
                {savingShopRules ? 'Saving...' : 'Save Shop Alert Rules'}
              </button>
            </div>
          </form>

          {/* Manual Automation Jobs & Execution History */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Clock className="h-4 w-4 text-blue-700" />
                  <h3 className="font-display text-sm font-semibold text-slate-900">
                    Serverless Automation Jobs &amp; History
                  </h3>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Trigger any automation scan immediately or review scheduled cron executions.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium ${
                    cronSecretConfigured
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-amber-200 bg-amber-50 text-amber-800'
                  }`}
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {cronSecretConfigured
                    ? 'CRON_SECRET configured'
                    : 'CRON_SECRET not set (external cron locked)'}
                </span>
                <button
                  type="button"
                  onClick={() => void loadAll()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh
                </button>
              </div>
            </div>

            {jobMsg && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
                {jobMsg}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {MANUAL_JOBS.map((job) => (
                <div
                  key={job.name}
                  className="flex flex-col justify-between gap-3 rounded-lg border border-slate-200 p-4"
                >
                  <div>
                    <div className="text-xs font-semibold text-slate-900">{job.label}</div>
                    <p className="mt-1 text-[11px] text-slate-500 leading-relaxed">{job.desc}</p>
                  </div>
                  <button
                    type="button"
                    disabled={runningJob !== null}
                    onClick={() => void handleRunManualJob(job.name)}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                  >
                    <Play className="h-3.5 w-3.5" />
                    {runningJob === job.name ? 'Running...' : job.label}
                  </button>
                </div>
              ))}
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-3.5 py-2.5 font-medium">Job</th>
                    <th className="px-3.5 py-2.5 font-medium">Trigger</th>
                    <th className="px-3.5 py-2.5 font-medium">Status</th>
                    <th className="px-3.5 py-2.5 font-medium">Duration</th>
                    <th className="px-3.5 py-2.5 font-medium">Started (Karachi)</th>
                    <th className="px-3.5 py-2.5 font-medium">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {jobRuns.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                        No scheduled or manual automation runs recorded yet.
                      </td>
                    </tr>
                  ) : (
                    jobRuns.map((run) => {
                      const statusStyle =
                        run.status === 'completed'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : run.status === 'failed'
                            ? 'bg-rose-50 text-rose-700 border-rose-200'
                            : run.status === 'skipped_locked'
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : 'bg-blue-50 text-blue-700 border-blue-200';
                      return (
                        <tr key={run.id} className="hover:bg-slate-50">
                          <td className="px-3.5 py-2.5 font-mono font-medium text-slate-800">
                            {run.jobName}
                          </td>
                          <td className="px-3.5 py-2.5 capitalize text-slate-600">
                            {run.triggeredBy}
                          </td>
                          <td className="px-3.5 py-2.5">
                            <span
                              className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-medium ${statusStyle}`}
                            >
                              {run.status}
                            </span>
                          </td>
                          <td className="px-3.5 py-2.5 font-mono tabular-nums text-slate-600">
                            {run.durationMs !== null && run.durationMs !== undefined
                              ? `${run.durationMs} ms`
                              : '—'}
                          </td>
                          <td className="px-3.5 py-2.5 tabular-nums text-slate-600">
                            {formatDateTimeKarachi(run.startedAt)}
                          </td>
                          <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-500 max-w-xs truncate">
                            {run.errorMessage
                              ? run.errorMessage
                              : run.summaryJson
                                ? JSON.stringify(run.summaryJson)
                                : '—'}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
