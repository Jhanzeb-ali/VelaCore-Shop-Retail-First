import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowUpRight,
  BookOpen,
  Building2,
  CheckCircle2,
  CreditCard,
  FileSpreadsheet,
  Landmark,
  ShieldCheck,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatPKR } from '../lib/format.ts';
import { DatePresetSelector, type AnalyticsPreset } from '../components/AnalyticsControls.tsx';
import {
  FinancialTrendChart,
  HorizontalMetricChart,
  type FinancialTrendPoint,
} from '../components/Charts.tsx';

interface AccountingOverviewResponse {
  range: { preset: string; label: string; startYmd: string; endYmd: string };
  kpis: {
    netSalesRevenuePaisa: number;
    netCogsPaisa: number;
    grossProfitPaisa: number;
    grossMarginPercent: number | null;
    operatingExpensesPaisa: number;
    operatingProfitPaisa: number;
    inventoryWriteOffPaisa: number;
    netProfitEstimatePaisa: number;
    netMarginPercent: number | null;
    inventoryPurchasedAssetPaisa: number;
    cashPositionPaisa: number;
    customerReceivablesPaisa: number;
    supplierPayablesPaisa: number;
    expensePayablesPaisa: number;
    unpaidExpensesCount: number;
    inventoryAssetValuePaisa: number;
    inventoryRetailValuePaisa: number;
    totalUnits: number;
    netCashFlowPaisa: number;
    netCustomerCollectionsPaisa: number;
    supplierPaymentsOutPaisa: number;
    operatingExpensesPaidOutPaisa: number;
  };
  cashAccounts: Array<{
    id: number;
    code: string;
    name: string;
    inflowPaisa: number;
    outflowPaisa: number;
    balancePaisa: number;
  }>;
  expenseBreakdown: Array<{
    categoryId: number | null;
    categoryName: string;
    accountCode: string;
    expenseCount: number;
    amountPaisa: number;
  }>;
  financialTrend: FinancialTrendPoint[];
  ledgerStatus: {
    totalJournalEntries: number;
    unbalancedEntries: number;
  };
}

export const AccountingOverviewPage: React.FC<{ onNavigate: (path: string) => void }> = ({
  onNavigate,
}) => {
  const [preset, setPreset] = useState<AnalyticsPreset>('this_month');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [granularity, setGranularity] = useState<'daily' | 'weekly' | 'monthly'>('daily');
  const [data, setData] = useState<AccountingOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (preset === 'custom' && (!customStart || !customEnd)) return;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ preset, granularity });
      if (preset === 'custom' && customStart && customEnd) {
        params.set('start', customStart);
        params.set('end', customEnd);
      }
      const res = await apiFetch<AccountingOverviewResponse>(`/api/accounting/summary?${params.toString()}`);
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load accounting overview');
    } finally {
      setLoading(false);
    }
  }, [preset, customStart, customEnd, granularity]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !data) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-400">
        Loading accounting overview...
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-700">{error}</div>
    );
  }

  if (!data) return null;

  const k = data.kpis;
  const ledgerHealthy = data.ledgerStatus.unbalancedEntries === 0;

  return (
    <div className="space-y-6">
      {/* Header Controls & Ledger Health Badge */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
        <DatePresetSelector
          preset={preset}
          start={customStart}
          end={customEnd}
          onPresetChange={setPreset}
          onStartChange={setCustomStart}
          onEndChange={setCustomEnd}
          onRefresh={() => void load()}
          loading={loading}
        />
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
            {(['daily', 'weekly', 'monthly'] as const).map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => setGranularity(g)}
                className={`rounded-md px-2.5 py-1 capitalize font-medium ${
                  granularity === g ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                {g}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => onNavigate('/owner/accounting/health')}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium ${
              ledgerHealthy
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            {ledgerHealthy ? (
              <CheckCircle2 className="h-3.5 w-3.5" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5" />
            )}
            {data.ledgerStatus.totalJournalEntries} Journal Entries ·{' '}
            {ledgerHealthy ? 'Balanced' : `${data.ledgerStatus.unbalancedEntries} Unbalanced`}
          </button>
        </div>
      </div>

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Net Sales Revenue</div>
          <div className="mt-1 font-mono text-lg font-semibold text-blue-700 tabular-nums">
            {formatPKR(k.netSalesRevenuePaisa)}
          </div>
          <div className="text-[11px] text-slate-400">After customer returns</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Net Cost of Goods Sold</div>
          <div className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums">
            {formatPKR(k.netCogsPaisa)}
          </div>
          <div className="text-[11px] text-slate-400">WAC snapshot basis</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Gross Profit</div>
          <div className="mt-1 font-mono text-lg font-semibold text-emerald-700 tabular-nums">
            {formatPKR(k.grossProfitPaisa)}
          </div>
          <div className="text-[11px] text-slate-400">
            {k.grossMarginPercent !== null ? `${k.grossMarginPercent}% gross margin` : 'Margin N/A'}
          </div>
        </div>
        <div
          onClick={() => onNavigate('/owner/expenses')}
          className="rounded-xl border border-slate-200 bg-white p-4 cursor-pointer hover:border-blue-300"
        >
          <div className="text-xs text-slate-500 flex items-center justify-between">
            <span>Posted Operating Expenses</span>
            <ArrowUpRight className="h-3.5 w-3.5 text-slate-400" />
          </div>
          <div className="mt-1 font-mono text-lg font-semibold text-amber-700 tabular-nums">
            {formatPKR(k.operatingExpensesPaisa)}
          </div>
          <div className="text-[11px] text-slate-400">Excludes drafts &amp; reversals</div>
        </div>
        <div className="rounded-xl border border-blue-200 bg-blue-50/40 p-4">
          <div className="text-xs font-medium text-blue-900">Estimated Net Profit</div>
          <div
            className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
              k.netProfitEstimatePaisa >= 0 ? 'text-emerald-700' : 'text-rose-700'
            }`}
          >
            {formatPKR(k.netProfitEstimatePaisa)}
          </div>
          <div className="text-[11px] text-slate-500">
            {k.netMarginPercent !== null ? `${k.netMarginPercent}% net margin` : 'After write-offs'}
          </div>
        </div>

        <div
          onClick={() => onNavigate('/owner/accounting/cash-bank')}
          className="rounded-xl border border-slate-200 bg-white p-4 cursor-pointer hover:border-blue-300"
        >
          <div className="text-xs text-slate-500 flex items-center justify-between">
            <span>Cash &amp; Bank Position</span>
            <ArrowUpRight className="h-3.5 w-3.5 text-slate-400" />
          </div>
          <div className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums">
            {formatPKR(k.cashPositionPaisa)}
          </div>
          <div className="text-[11px] text-slate-400">Cash (1000) + Bank (1010) + Digital (1020)</div>
        </div>
        <div
          onClick={() => onNavigate('/owner/accounting/cash-flow')}
          className="rounded-xl border border-slate-200 bg-white p-4 cursor-pointer hover:border-blue-300"
        >
          <div className="text-xs text-slate-500 flex items-center justify-between">
            <span>Net Cash Flow (Period)</span>
            <ArrowUpRight className="h-3.5 w-3.5 text-slate-400" />
          </div>
          <div
            className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
              k.netCashFlowPaisa >= 0 ? 'text-blue-700' : 'text-rose-700'
            }`}
          >
            {formatPKR(k.netCashFlowPaisa)}
          </div>
          <div className="text-[11px] text-slate-400">Payment-date cash movement</div>
        </div>
        <div
          onClick={() => onNavigate('/owner/accounting/receivables')}
          className="rounded-xl border border-slate-200 bg-white p-4 cursor-pointer hover:border-blue-300"
        >
          <div className="text-xs text-slate-500 flex items-center justify-between">
            <span>Customer Receivables</span>
            <ArrowUpRight className="h-3.5 w-3.5 text-slate-400" />
          </div>
          <div
            className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
              k.customerReceivablesPaisa > 0 ? 'text-amber-700' : 'text-slate-900'
            }`}
          >
            {formatPKR(k.customerReceivablesPaisa)}
          </div>
          <div className="text-[11px] text-slate-400">Owed on completed orders</div>
        </div>
        <div
          onClick={() => onNavigate('/owner/accounting/payables')}
          className="rounded-xl border border-slate-200 bg-white p-4 cursor-pointer hover:border-blue-300"
        >
          <div className="text-xs text-slate-500 flex items-center justify-between">
            <span>Supplier &amp; Expense Payables</span>
            <ArrowUpRight className="h-3.5 w-3.5 text-slate-400" />
          </div>
          <div className="mt-1 font-mono text-lg font-semibold text-amber-700 tabular-nums">
            {formatPKR(k.supplierPayablesPaisa + k.expensePayablesPaisa)}
          </div>
          <div className="text-[11px] text-slate-400">
            Suppliers {formatPKR(k.supplierPayablesPaisa)} · Exp {formatPKR(k.expensePayablesPaisa)}
          </div>
        </div>
        <div
          onClick={() => onNavigate('/owner/analytics/inventory')}
          className="rounded-xl border border-slate-200 bg-white p-4 cursor-pointer hover:border-blue-300"
        >
          <div className="text-xs text-slate-500 flex items-center justify-between">
            <span>Inventory Asset Value (WAC)</span>
            <ArrowUpRight className="h-3.5 w-3.5 text-slate-400" />
          </div>
          <div className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums">
            {formatPKR(k.inventoryAssetValuePaisa)}
          </div>
          <div className="text-[11px] text-slate-400">
            {k.totalUnits.toLocaleString('en-PK')} units · Retail {formatPKR(k.inventoryRetailValuePaisa)}
          </div>
        </div>
      </div>

      {/* Financial Trend + Cash Channels + Expense Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="font-display text-sm font-semibold text-slate-900 mb-3">
            Financial Trend ({data.range.label})
          </h2>
          <FinancialTrendChart series={data.financialTrend} granularity={granularity} />
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
          <div>
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-display text-sm font-semibold text-slate-900">Book Cash Accounts</h2>
              <button
                type="button"
                onClick={() => onNavigate('/owner/accounting/cash-bank')}
                className="text-xs font-medium text-blue-700 hover:underline"
              >
                Manage
              </button>
            </div>
            <div className="space-y-2.5 text-xs">
              {data.cashAccounts.map((acc) => (
                <div
                  key={acc.code}
                  className="rounded-lg border border-slate-100 bg-slate-50/70 p-2.5 flex items-center justify-between"
                >
                  <div>
                    <div className="font-medium text-slate-800">
                      <span className="font-mono text-slate-500">{acc.code}</span> · {acc.name}
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono">
                      In {formatPKR(acc.inflowPaisa)} / Out {formatPKR(acc.outflowPaisa)}
                    </div>
                  </div>
                  <div
                    className={`font-mono font-semibold tabular-nums ${
                      acc.balancePaisa < 0 ? 'text-rose-700' : 'text-slate-900'
                    }`}
                  >
                    {formatPKR(acc.balancePaisa)}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="pt-4 border-t border-slate-100">
            <h3 className="font-display text-xs font-semibold text-slate-800 mb-3">
              Operating Expenses Breakdown
            </h3>
            <HorizontalMetricChart
              items={data.expenseBreakdown.map((eb) => ({
                label: eb.categoryName,
                sublabel: `${eb.accountCode} · ${eb.expenseCount}`,
                value: eb.amountPaisa,
              }))}
              barColorClass="bg-amber-600"
              emptyText="No posted expenses in this period."
            />
          </div>
        </div>
      </div>

      {/* Accounting Workspace Quick Modules */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          {
            title: 'Profit & Loss Statement',
            desc: 'Accrual revenue, WAC COGS, gross profit, posted expenses & PDF export.',
            path: '/owner/accounting/profit-loss',
            icon: TrendingUp,
          },
          {
            title: 'Cash Flow Statement',
            desc: 'Payment-date inflows, supplier payouts, expense settlements & drawings.',
            path: '/owner/accounting/cash-flow',
            icon: ArrowLeftRight,
          },
          {
            title: 'Cash & Bank Management',
            desc: 'Opening balances, owner capital, drawings & inter-account transfers.',
            path: '/owner/accounting/cash-bank',
            icon: Landmark,
          },
          {
            title: 'Expenses & Categories',
            desc: 'Drafts, receipts, unpaid payables, category mapping & reversals.',
            path: '/owner/expenses',
            icon: CreditCard,
          },
          {
            title: 'Customer Receivables',
            desc: 'Aging buckets and unpaid/partial invoice tracking.',
            path: '/owner/accounting/receivables',
            icon: Wallet,
          },
          {
            title: 'Supplier Payables',
            desc: 'Unpaid received purchase bills and supplier payment history.',
            path: '/owner/accounting/payables',
            icon: Building2,
          },
          {
            title: 'Chart of Accounts',
            desc: 'Asset, liability, equity, revenue & expense account balances.',
            path: '/owner/accounting/accounts',
            icon: BookOpen,
          },
          {
            title: 'Journal Entries & Health',
            desc: 'Audit double-entry debits/credits and reconcile ledger sync.',
            path: '/owner/accounting/journal-entries',
            icon: FileSpreadsheet,
          },
        ].map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.path}
              type="button"
              onClick={() => onNavigate(card.path)}
              className="rounded-xl border border-slate-200 bg-white p-4 text-left hover:border-blue-300 transition-colors"
            >
              <div className="flex items-center justify-between mb-2">
                <Icon className="h-4 w-4 text-blue-700" />
                <ArrowUpRight className="h-3.5 w-3.5 text-slate-400" />
              </div>
              <div className="font-display text-sm font-semibold text-slate-900">{card.title}</div>
              <div className="mt-1 text-xs text-slate-500">{card.desc}</div>
            </button>
          );
        })}
      </div>

      {/* Explicit Accounting Integrity Note */}
      <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600 flex items-center gap-2">
        <ShieldCheck className="h-4 w-4 text-blue-700 shrink-0" />
        <span>
          Received inventory purchases in this period ({formatPKR(k.inventoryPurchasedAssetPaisa)}) are capitalized into Inventory Asset (1200) and are never double-counted as operating expenses.
        </span>
      </div>
    </div>
  );
};
