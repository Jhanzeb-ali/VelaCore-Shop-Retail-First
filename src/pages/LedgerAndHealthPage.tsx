import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Info,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import { DatePresetSelector, type AnalyticsPreset } from '../components/AnalyticsControls.tsx';
import { SkeletonBlock, TableRowsSkeleton } from '../components/Loaders.tsx';

interface ChartAccountRow {
  id: number;
  code: string;
  name: string;
  accountType: 'asset' | 'liability' | 'equity' | 'income' | 'contra_revenue' | 'expense';
  subType: string;
  normalBalance: 'debit' | 'credit';
  description: string | null;
  isSystem: boolean;
  isActive: boolean;
  debitTotalPaisa: number;
  creditTotalPaisa: number;
  balancePaisa: number;
  transactionCount: number;
}

export const ChartOfAccountsPage: React.FC = () => {
  const [accounts, setAccounts] = useState<ChartAccountRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [accountType, setAccountType] = useState<ChartAccountRow['accountType']>('expense');
  const [subType, setSubType] = useState('operating_expense');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ accounts: ChartAccountRow[] }>('/api/accounting/accounts');
      setAccounts(res.accounts);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load Chart of Accounts');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBanner(null);
    setSubmitting(true);
    try {
      await apiFetch('/api/accounting/accounts', {
        method: 'POST',
        body: JSON.stringify({
          code: code.trim(),
          name: name.trim(),
          accountType,
          subType: subType.trim() || 'general',
          description: description.trim() || null,
        }),
      });
      setBanner(`Created account ${code.trim()} · ${name.trim()}.`);
      setCode('');
      setName('');
      setDescription('');
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create account');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleActive = async (acc: ChartAccountRow) => {
    setError(null);
    try {
      await apiFetch(`/api/accounting/accounts/${acc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !acc.isActive }),
      });
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update account status');
    }
  };

  return (
    <div className="space-y-6">
      {banner && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800">
          {banner}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6 items-start">
        <form onSubmit={handleCreate} className="rounded-xl border border-slate-200 bg-white p-5 space-y-3.5">
          <h2 className="font-display text-sm font-semibold text-slate-900">Add Custom Account</h2>
          <p className="text-xs text-slate-500">
            Core VelaCore system accounts are protected. Custom accounts can be added for expenses, banks, or liabilities.
          </p>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Account Code</label>
            <input
              type="text"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="e.g. 5250"
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Account Name</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Store Security & CCTV"
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Type</label>
            <select
              value={accountType}
              onChange={(e) => setAccountType(e.target.value as ChartAccountRow['accountType'])}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
            >
              <option value="expense">Expense</option>
              <option value="asset">Asset</option>
              <option value="liability">Liability</option>
              <option value="equity">Equity</option>
              <option value="income">Income</option>
              <option value="contra_revenue">Contra Revenue</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Sub-Type</label>
            <input
              type="text"
              value={subType}
              onChange={(e) => setSubType(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-700 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            {submitting ? 'Creating...' : 'Create Account'}
          </button>
        </form>

        <div className="lg:col-span-3 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Chart of Accounts ({accounts.length})
            </h2>
            <span className="text-xs text-slate-500">Live ledger trial balances</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">Code</th>
                  <th className="px-3 py-3">Account Name</th>
                  <th className="px-3 py-3">Type / Normal</th>
                  <th className="px-3 py-3 text-right">Debits</th>
                  <th className="px-3 py-3 text-right">Credits</th>
                  <th className="px-3 py-3 text-right">Net Balance</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <TableRowsSkeleton columns={7} rows={6} />
                ) : (
                  accounts.map((acc) => (
                    <tr key={acc.id} className={!acc.isActive ? 'opacity-50 bg-slate-50' : ''}>
                      <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">{acc.code}</td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-900">
                          {acc.name}{' '}
                          {acc.isSystem && (
                            <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                              System
                            </span>
                          )}
                        </div>
                        {acc.description && <div className="text-[11px] text-slate-400">{acc.description}</div>}
                      </td>
                      <td className="px-3 py-2.5 capitalize text-slate-600">
                        {acc.accountType.replace('_', ' ')} ({acc.normalBalance})
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600">
                        {formatPKR(acc.debitTotalPaisa)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600">
                        {formatPKR(acc.creditTotalPaisa)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-slate-900">
                        {formatPKR(acc.balancePaisa)}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {acc.isSystem ? (
                          <span className="text-[11px] text-slate-400">Protected</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleToggleActive(acc)}
                            className="rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-700 hover:bg-slate-50"
                          >
                            {acc.isActive ? 'Archive' : 'Activate'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};

interface JournalEntryRow {
  id: number;
  entryNumber: string;
  entryDate: string;
  description: string;
  sourceType: string;
  sourceId: string;
  sourceEvent: string;
  referenceNumber: string | null;
  status: string;
  totalDebitPaisa: number;
  totalCreditPaisa: number;
  createdByName: string | null;
  lines: Array<{
    id: number;
    accountCodeSnapshot: string;
    accountNameSnapshot: string;
    debitPaisa: number;
    creditPaisa: number;
    memo: string | null;
  }>;
}

export const JournalEntriesPage: React.FC = () => {
  const [entries, setEntries] = useState<JournalEntryRow[]>([]);
  const [accounts, setAccounts] = useState<ChartAccountRow[]>([]);
  const [pagination, setPagination] = useState({ total: 0, page: 1, totalPages: 1 });
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});

  const [q, setQ] = useState('');
  const [sourceType, setSourceType] = useState('all');
  const [accountId, setAccountId] = useState('');
  const [preset, setPreset] = useState<AnalyticsPreset>('this_month');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [exportingCsv, setExportingCsv] = useState(false);

  useEffect(() => {
    apiFetch<{ accounts: ChartAccountRow[] }>('/api/accounting/accounts')
      .then((res) => setAccounts(res.accounts))
      .catch(() => {});
  }, []);

  const load = useCallback(async () => {
    if (preset === 'custom' && (!customStart || !customEnd)) return;
    setLoading(true);
    try {
      const params = new URLSearchParams({ preset, sourceType, page: String(page), pageSize: '30' });
      if (preset === 'custom' && customStart && customEnd) {
        params.set('start', customStart);
        params.set('end', customEnd);
      }
      if (q.trim()) params.set('q', q.trim());
      if (accountId) params.set('accountId', accountId);

      const res = await apiFetch<{
        entries: JournalEntryRow[];
        pagination: { total: number; page: number; totalPages: number };
      }>(`/api/accounting/journal-entries?${params.toString()}`);
      setEntries(res.entries);
      setPagination(res.pagination);
    } finally {
      setLoading(false);
    }
  }, [preset, customStart, customEnd, sourceType, accountId, q, page]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <DatePresetSelector
            preset={preset}
            start={customStart}
            end={customEnd}
            onPresetChange={(p) => {
              setPreset(p);
              setPage(1);
            }}
            onStartChange={setCustomStart}
            onEndChange={setCustomEnd}
            onRefresh={() => void load()}
            loading={loading}
          />
          <button
            type="button"
            disabled={exportingCsv}
            onClick={async () => {
              setExportingCsv(true);
              try {
                await apiDownload(
                  `/api/accounting/export/journal_entries?preset=${preset}&sourceType=${sourceType}`,
                  `velacore-journal-entries-${preset}.csv`
                );
              } finally {
                setExportingCsv(false);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {exportingCsv ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            {exportingCsv ? 'Exporting...' : 'Export CSV'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-slate-100">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
            <input
              type="text"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }}
              placeholder="Search JE #, reference, description..."
              className="w-full rounded-lg border border-slate-200 pl-8 pr-3 py-1.5 text-xs"
            />
          </div>
          <select
            value={sourceType}
            onChange={(e) => {
              setSourceType(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
          >
            <option value="all">All Source Modules</option>
            <option value="order">Sales Orders</option>
            <option value="order_payment">Customer Payments</option>
            <option value="order_cancellation">Order Cancellations</option>
            <option value="return">Customer Returns</option>
            <option value="refund">Customer Refunds</option>
            <option value="purchase">Stock Purchases</option>
            <option value="purchase_payment">Supplier Payments</option>
            <option value="expense">Operating Expenses</option>
            <option value="expense_payment">Expense Settlements</option>
            <option value="expense_reversal">Expense Reversals</option>
            <option value="opening_balance">Opening Balances</option>
            <option value="capital">Owner Capital</option>
            <option value="drawings">Owner Drawings</option>
            <option value="cash_adjustment">Cash Transfers &amp; Adjustments</option>
            <option value="inventory_adjustment">Inventory Adjustments</option>
          </select>
          <select
            value={accountId}
            onChange={(e) => {
              setAccountId(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
          >
            <option value="">All Accounts</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} · {a.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between text-xs">
          <span className="font-display text-sm font-semibold text-slate-900">
            Double-Entry Audit Journal ({pagination.total})
          </span>
          <span className="text-slate-500">Click any row to inspect balanced Debit/Credit lines</span>
        </div>

        <div className="divide-y divide-slate-100 text-xs">
          {loading ? (
            <div className="divide-y divide-slate-100">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="px-5 py-3.5 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <SkeletonBlock className="h-4 w-24" />
                    <SkeletonBlock className="h-3.5 w-52" />
                  </div>
                  <SkeletonBlock className="h-3.5 w-24" />
                </div>
              ))}
            </div>
          ) : entries.length === 0 ? (
            <div className="p-8 text-center text-slate-500">No journal entries match the selected filters.</div>
          ) : (
            entries.map((je) => {
              const isOpen = Boolean(expanded[je.id]);
              return (
                <div key={je.id}>
                  <button
                    type="button"
                    onClick={() => setExpanded((prev) => ({ ...prev, [je.id]: !isOpen }))}
                    className="w-full px-5 py-3 flex items-center justify-between gap-4 hover:bg-slate-50 text-left"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {isOpen ? (
                        <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-semibold text-blue-700">{je.entryNumber}</span>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-mono text-slate-600">
                            {je.sourceType} · {je.sourceEvent}
                          </span>
                          {je.referenceNumber && (
                            <span className="font-mono text-slate-500">{je.referenceNumber}</span>
                          )}
                        </div>
                        <div className="text-slate-700 truncate mt-0.5">{je.description}</div>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="font-mono font-semibold text-slate-900">
                        {formatPKR(je.totalDebitPaisa)}
                      </div>
                      <div className="text-[11px] text-slate-400">{formatDateTimeKarachi(je.entryDate)}</div>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="bg-slate-50/70 px-10 py-3 border-t border-slate-100">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="text-slate-500 border-b border-slate-200">
                            <th className="py-1.5 text-left">Account</th>
                            <th className="py-1.5 text-left">Memo</th>
                            <th className="py-1.5 text-right">Debit</th>
                            <th className="py-1.5 text-right">Credit</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/60">
                          {je.lines.map((l) => (
                            <tr key={l.id}>
                              <td className="py-1.5 font-mono text-slate-800">
                                {l.accountCodeSnapshot} · {l.accountNameSnapshot}
                              </td>
                              <td className="py-1.5 text-slate-500">{l.memo || '—'}</td>
                              <td className="py-1.5 text-right font-mono tabular-nums">
                                {l.debitPaisa > 0 ? formatPKR(l.debitPaisa) : '—'}
                              </td>
                              <td className="py-1.5 text-right font-mono tabular-nums">
                                {l.creditPaisa > 0 ? formatPKR(l.creditPaisa) : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {pagination.totalPages > 1 && (
          <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between text-xs">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded border border-slate-200 px-3 py-1 disabled:opacity-40"
            >
              Previous
            </button>
            <span className="font-mono text-slate-600">
              Page {pagination.page} / {pagination.totalPages}
            </span>
            <button
              type="button"
              disabled={page >= pagination.totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="rounded border border-slate-200 px-3 py-1 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

interface HealthReportResponse {
  overallStatus: 'healthy' | 'attention' | 'critical';
  missingPostingsCount: number;
  checks: Array<{
    id: string;
    label: string;
    status: 'pass' | 'warning' | 'fail' | 'info';
    detail: string;
  }>;
}

export const AccountingHealthPage: React.FC = () => {
  const [health, setHealth] = useState<HealthReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [reconciling, setReconciling] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<HealthReportResponse>('/api/accounting/health');
      setHealth(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to run accounting health check');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleBackfill = async () => {
    setReconciling(true);
    setBanner(null);
    setError(null);
    try {
      const res = await apiFetch<{ createdEntries: number; health: HealthReportResponse }>(
        '/api/accounting/backfill',
        { method: 'POST' }
      );
      setHealth(res.health);
      setBanner(
        `Ledger reconciliation complete. ${res.createdEntries} missing historical journal entry(ies) synced.`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Reconciliation failed');
    } finally {
      setReconciling(false);
    }
  };

  if (loading && !health) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-400">
        Running double-entry reconciliation checks...
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-4xl">
      {banner && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800">
          {banner}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
          {error}
        </div>
      )}

      {health && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              {health.overallStatus === 'healthy' ? (
                <ShieldCheck className="h-6 w-6 text-emerald-600" />
              ) : (
                <AlertTriangle className="h-6 w-6 text-amber-600" />
              )}
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900 capitalize">
                  Accounting Ledger Status: {health.overallStatus}
                </h2>
                <p className="text-xs text-slate-500">
                  Verifies debits = credits, zero duplicate postings, receivables/payables match, and purchase asset isolation.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void load()}
                disabled={loading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                Re-check
              </button>
              <button
                type="button"
                onClick={() => void handleBackfill()}
                disabled={reconciling}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {reconciling ? 'Syncing Ledger...' : 'Reconcile & Backfill Ledger'}
              </button>
            </div>
          </div>

          <div className="divide-y divide-slate-100">
            {health.checks.map((chk) => (
              <div key={chk.id} className="px-6 py-3.5 flex items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  {chk.status === 'pass' ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 mt-0.5 shrink-0" />
                  ) : chk.status === 'info' ? (
                    <Info className="h-4 w-4 text-blue-600 mt-0.5 shrink-0" />
                  ) : (
                    <AlertTriangle
                      className={`h-4 w-4 mt-0.5 shrink-0 ${
                        chk.status === 'fail' ? 'text-rose-600' : 'text-amber-600'
                      }`}
                    />
                  )}
                  <div>
                    <div className="text-sm font-medium text-slate-900">{chk.label}</div>
                    <div className="text-xs text-slate-500 mt-0.5">{chk.detail}</div>
                  </div>
                </div>
                <span
                  className={`rounded px-2 py-0.5 text-[11px] font-medium uppercase ${
                    chk.status === 'pass'
                      ? 'bg-emerald-50 text-emerald-700'
                      : chk.status === 'info'
                      ? 'bg-blue-50 text-blue-700'
                      : chk.status === 'warning'
                      ? 'bg-amber-50 text-amber-700'
                      : 'bg-rose-50 text-rose-700'
                  }`}
                >
                  {chk.status}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
