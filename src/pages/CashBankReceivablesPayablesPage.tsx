import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRightLeft, CheckCircle2, Download, Info, Loader2, Plus } from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { formatDateKarachi, formatDateTimeKarachi, formatPKR, makeIdempotencyKey } from '../lib/format.ts';
import { DashboardSkeleton, TableSectionSkeleton } from '../components/Loaders.tsx';
import { TargetShopBanner, useTargetWriteShop } from '../components/OwnerWriteShopSelector.tsx';

interface CashBankResponse {
  bookBalanceDisclaimer: string;
  totalCashPositionPaisa: number;
  accounts: Array<{
    id: number;
    code: string;
    name: string;
    inflowPaisa: number;
    outflowPaisa: number;
    balancePaisa: number;
  }>;
  recentMovements: Array<{
    id: number;
    movementNumber: string;
    accountCode: string;
    accountName: string;
    movementType: string;
    direction: string;
    amountPaisa: number;
    movementDate: string;
    referenceNumber: string | null;
    reason: string;
    createdByName: string | null;
  }>;
  recentLedgerLines: Array<{
    lineId: number;
    accountCode: string;
    accountName: string;
    debitPaisa: number;
    creditPaisa: number;
    memo: string | null;
    entryNumber: string;
    entryDate: string;
    sourceType: string;
    description: string;
    referenceNumber: string | null;
  }>;
}

export const CashBankPage: React.FC = () => {
  const { shopHeaders, needsSelection, overrideShopId, setOverrideShopId } = useTargetWriteShop();
  const [data, setData] = useState<CashBankResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const [movementType, setMovementType] = useState<
    'opening_balance' | 'owner_capital' | 'owner_drawings' | 'account_transfer' | 'manual_adjustment'
  >('opening_balance');
  const [accountCode, setAccountCode] = useState<'1000' | '1010' | '1020'>('1000');
  const [counterAccountCode, setCounterAccountCode] = useState<'1000' | '1010' | '1020'>('1010');
  const [direction, setDirection] = useState<'inflow' | 'outflow'>('inflow');
  const [amountPkr, setAmountPkr] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<CashBankResponse>('/api/accounting/cash-bank');
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load cash & bank overview');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (needsSelection) {
      setError('Select a specific active shop branch before recording a cash or bank entry.');
      return;
    }
    setError(null);
    setBanner(null);
    setSubmitting(true);
    try {
      await apiFetch('/api/accounting/cash-bank/movements', {
        method: 'POST',
        ...(shopHeaders ? { headers: shopHeaders } : {}),
        body: JSON.stringify({
          movementType,
          accountCode,
          counterAccountCode: movementType === 'account_transfer' ? counterAccountCode : undefined,
          direction:
            movementType === 'owner_drawings' || movementType === 'account_transfer'
              ? 'outflow'
              : movementType === 'opening_balance' || movementType === 'owner_capital'
              ? 'inflow'
              : direction,
          amountPkr: Number(amountPkr),
          referenceNumber: referenceNumber.trim() || null,
          reason: reason.trim(),
          notes: notes.trim() || null,
          idempotencyKey: makeIdempotencyKey('cash'),
        }),
      });
      setBanner('Cash/bank ledger movement recorded and journalized.');
      setAmountPkr('');
      setReferenceNumber('');
      setReason('');
      setNotes('');
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to record movement');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading && !data) {
    return <DashboardSkeleton kpiCount={4} />;
  }

  return (
    <div className="space-y-6">
      {data && (
        <>
          <div className="rounded-xl border border-blue-200 bg-blue-50/50 px-4 py-3 text-xs text-slate-700 flex items-start gap-2">
            <Info className="h-4 w-4 text-blue-700 shrink-0 mt-0.5" />
            <span>{data.bookBalanceDisclaimer}</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-900 bg-slate-900 text-white p-4">
              <div className="text-xs text-slate-300">Total Book Cash &amp; Bank Position</div>
              <div className="mt-1 font-mono text-xl font-semibold tabular-nums">
                {formatPKR(data.totalCashPositionPaisa)}
              </div>
              <div className="text-[11px] text-slate-400">Combined 1000 + 1010 + 1020</div>
            </div>
            {data.accounts.map((acc) => (
              <div key={acc.code} className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs text-slate-500">
                  <span className="font-mono">{acc.code}</span> · {acc.name}
                </div>
                <div
                  className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                    acc.balancePaisa < 0 ? 'text-rose-700' : 'text-slate-900'
                  }`}
                >
                  {formatPKR(acc.balancePaisa)}
                </div>
                <div className="text-[11px] font-mono text-slate-400">
                  In {formatPKR(acc.inflowPaisa)} · Out {formatPKR(acc.outflowPaisa)}
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {banner && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{banner}</span>
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        <form onSubmit={handleSubmit} className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Record Cash / Bank Movement
          </h2>
          <TargetShopBanner
            compact
            label="Ledger Account Branch"
            overrideShopId={overrideShopId}
            setOverrideShopId={setOverrideShopId}
          />

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Movement Type</label>
            <select
              value={movementType}
              onChange={(e) => setMovementType(e.target.value as typeof movementType)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="opening_balance">Opening Cash / Bank Balance (3900)</option>
              <option value="owner_capital">Owner Capital Deposit (3000)</option>
              <option value="owner_drawings">Owner Drawings Withdrawal (3100)</option>
              <option value="account_transfer">Inter-Account Transfer (e.g. Cash to Bank)</option>
              <option value="manual_adjustment">Cash Reconciliation Adjustment</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {movementType === 'account_transfer' ? 'From Account' : 'Account'}
              </label>
              <select
                value={accountCode}
                onChange={(e) => setAccountCode(e.target.value as '1000' | '1010' | '1020')}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="1000">1000 · Cash in Hand</option>
                <option value="1010">1010 · Bank Account</option>
                <option value="1020">1020 · Digital Wallet</option>
              </select>
            </div>

            {movementType === 'account_transfer' ? (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">To Account</label>
                <select
                  value={counterAccountCode}
                  onChange={(e) => setCounterAccountCode(e.target.value as '1000' | '1010' | '1020')}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="1000">1000 · Cash in Hand</option>
                  <option value="1010">1010 · Bank Account</option>
                  <option value="1020">1020 · Digital Wallet</option>
                </select>
              </div>
            ) : movementType === 'manual_adjustment' ? (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Direction</label>
                <select
                  value={direction}
                  onChange={(e) => setDirection(e.target.value as 'inflow' | 'outflow')}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="inflow">Inflow (+)</option>
                  <option value="outflow">Outflow (-)</option>
                </select>
              </div>
            ) : (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Amount (PKR)</label>
                <input
                  type="number"
                  required
                  min={1}
                  step="0.01"
                  value={amountPkr}
                  onChange={(e) => setAmountPkr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
            )}
          </div>

          {(movementType === 'account_transfer' || movementType === 'manual_adjustment') && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Amount (PKR)</label>
              <input
                type="number"
                required
                min={1}
                step="0.01"
                value={amountPkr}
                onChange={(e) => setAmountPkr(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Reason / Memo</label>
            <input
              type="text"
              required
              minLength={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Daily bank cash deposit / Opening drawer cash"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Reference #</label>
              <input
                type="text"
                value={referenceNumber}
                onChange={(e) => setReferenceNumber(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting || needsSelection}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-700 py-2.5 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50"
          >
            {movementType === 'account_transfer' ? (
              <ArrowRightLeft className="h-4 w-4" />
            ) : (
              <Plus className="h-4 w-4" />
            )}
            {submitting ? 'Posting Entry...' : 'Post Cash/Bank Entry'}
          </button>
        </form>

        <div className="lg:col-span-2 space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 font-display text-sm font-semibold">
              Manual Capital, Transfers &amp; Opening Entries ({data?.recentMovements.length || 0})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3">Ref / Date</th>
                    <th className="px-3 py-3">Type</th>
                    <th className="px-3 py-3">Account</th>
                    <th className="px-3 py-3">Reason</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {!data || data.recentMovements.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-5 py-8 text-center text-slate-500">
                        No manual cash/bank movements recorded yet.
                      </td>
                    </tr>
                  ) : (
                    data.recentMovements.map((m) => (
                      <tr key={m.id}>
                        <td className="px-4 py-3">
                          <div className="font-mono font-semibold text-slate-900">{m.movementNumber}</div>
                          <div className="font-mono text-[11px] text-slate-400">
                            {formatDateTimeKarachi(m.movementDate)}
                          </div>
                        </td>
                        <td className="px-3 py-3 capitalize">{m.movementType.replace(/_/g, ' ')}</td>
                        <td className="px-3 py-3">
                          <span className="font-mono">{m.accountCode}</span> {m.accountName}
                        </td>
                        <td className="px-3 py-3 text-slate-700">{m.reason}</td>
                        <td
                          className={`px-4 py-3 text-right font-mono font-semibold ${
                            m.direction === 'inflow' ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {m.direction === 'inflow' ? '+' : '-'}
                          {formatPKR(m.amountPaisa)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 font-display text-sm font-semibold">
              Recent Cash &amp; Bank Journal Postings
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-2.5">JE #</th>
                    <th className="px-3 py-2.5">Account</th>
                    <th className="px-3 py-2.5">Description</th>
                    <th className="px-3 py-2.5 text-right">In (Debit)</th>
                    <th className="px-4 py-2.5 text-right">Out (Credit)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(data?.recentLedgerLines || []).map((l) => (
                    <tr key={l.lineId}>
                      <td className="px-4 py-2 font-mono text-slate-700">{l.entryNumber}</td>
                      <td className="px-3 py-2 font-mono">{l.accountCode}</td>
                      <td className="px-3 py-2 text-slate-700 max-w-[260px] truncate">
                        {l.memo || l.description}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-emerald-700">
                        {l.debitPaisa > 0 ? formatPKR(l.debitPaisa) : '—'}
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-rose-700">
                        {l.creditPaisa > 0 ? formatPKR(l.creditPaisa) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

interface ReceivablesResponse {
  summary: {
    totalReceivablesPaisa: number;
    unpaidOrdersCount: number;
    customersWithBalanceCount: number;
    agingTotals: Record<'0-7d' | '8-30d' | '31-60d' | '60+d', number>;
  };
  customers: Array<{
    customerId: number;
    customerName: string;
    customerPhone: string | null;
    unpaidOrderCount: number;
    totalDuePaisa: number;
    oldestOrderDate: string;
  }>;
  orders: Array<{
    orderId: number;
    orderNumber: string;
    invoiceNumber: string;
    customerId: number;
    customerName: string;
    customerPhone: string | null;
    sellerName: string;
    netOrderTotalPaisa: number;
    effectivePaidPaisa: number;
    balanceDuePaisa: number;
    ageDays: number;
    agingBucket: string;
    paymentStatus: string;
    soldAt: string;
  }>;
}

export const ReceivablesPage: React.FC<{ onNavigate: (path: string) => void }> = ({ onNavigate }) => {
  const [data, setData] = useState<ReceivablesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    apiFetch<ReceivablesResponse>('/api/accounting/receivables')
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load receivables'))
      .finally(() => setLoading(false));
  }, []);

  if (loading && !data) {
    return <TableSectionSkeleton rows={6} columns={6} showKpis />;
  }
  if (error || !data) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700">
        {error || 'Unavailable'}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-500">
          Live accounts receivable across completed POS orders, reconciled to CoA Account 1100.
        </p>
        <button
          type="button"
          disabled={exportingCsv}
          onClick={async () => {
            setExportingCsv(true);
            try {
              await apiDownload('/api/accounting/export/receivables', 'velacore-receivables.csv');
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

      <div className="grid grid-cols-2 md:grid-cols-6 gap-4">
        <div className="md:col-span-2 rounded-xl border border-amber-200 bg-amber-50/40 p-4">
          <div className="text-xs text-amber-900 font-medium">Total Customer Receivables</div>
          <div className="mt-1 font-mono text-xl font-semibold text-amber-800 tabular-nums">
            {formatPKR(data.summary.totalReceivablesPaisa)}
          </div>
          <div className="text-[11px] text-slate-500">
            {data.summary.unpaidOrdersCount} unpaid invoice(s) across {data.summary.customersWithBalanceCount} customer(s)
          </div>
        </div>
        {(['0-7d', '8-30d', '31-60d', '60+d'] as const).map((bucket) => (
          <div key={bucket} className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Age {bucket}</div>
            <div className="mt-1 font-mono text-base font-semibold text-slate-900 tabular-nums">
              {formatPKR(data.summary.agingTotals[bucket] || 0)}
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 font-display text-sm font-semibold">
            By Customer
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {data.customers.length === 0 ? (
              <div className="p-6 text-center text-slate-500">No outstanding customer balances.</div>
            ) : (
              data.customers.map((c) => (
                <div
                  key={c.customerId}
                  onClick={() => onNavigate(`/owner/customers/${c.customerId}`)}
                  className="px-5 py-3 flex items-center justify-between hover:bg-slate-50 cursor-pointer"
                >
                  <div>
                    <div className="font-medium text-blue-700">{c.customerName}</div>
                    <div className="text-slate-400">
                      {c.unpaidOrderCount} order(s) {c.customerPhone ? `· ${c.customerPhone}` : ''}
                    </div>
                  </div>
                  <div className="font-mono font-semibold text-amber-700">{formatPKR(c.totalDuePaisa)}</div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 font-display text-sm font-semibold">
            Unpaid &amp; Partially Paid Invoices
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-2.5">Invoice / Date</th>
                  <th className="px-3 py-2.5">Customer</th>
                  <th className="px-3 py-2.5 text-right">Net Order</th>
                  <th className="px-3 py-2.5 text-right">Paid</th>
                  <th className="px-3 py-2.5 text-right">Balance Due</th>
                  <th className="px-4 py-2.5 text-right">Age</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.orders.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-8 text-center text-slate-500">
                      All completed orders are fully paid.
                    </td>
                  </tr>
                ) : (
                  data.orders.map((o) => (
                    <tr
                      key={o.orderId}
                      onClick={() => onNavigate(`/owner/orders/${o.orderId}`)}
                      className="hover:bg-slate-50 cursor-pointer"
                    >
                      <td className="px-4 py-2.5">
                        <div className="font-mono font-semibold text-blue-700">{o.invoiceNumber}</div>
                        <div className="text-[11px] text-slate-400">{formatDateKarachi(o.soldAt)}</div>
                      </td>
                      <td className="px-3 py-2.5 text-slate-800">{o.customerName}</td>
                      <td className="px-3 py-2.5 text-right font-mono">{formatPKR(o.netOrderTotalPaisa)}</td>
                      <td className="px-3 py-2.5 text-right font-mono text-emerald-700">
                        {formatPKR(o.effectivePaidPaisa)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-semibold text-amber-700">
                        {formatPKR(o.balanceDuePaisa)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-slate-600">
                        {o.ageDays}d ({o.agingBucket})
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

interface PayablesResponse {
  summary: {
    totalPayablesPaisa: number;
    unpaidPurchasesCount: number;
    suppliersWithPayableCount: number;
    totalReceivedPurchasedPaisa: number;
    totalSupplierPaidPaisa: number;
  };
  suppliers: Array<{
    supplierKey: string;
    supplierId: number | null;
    supplierName: string;
    supplierPhone: string | null;
    receivedPurchasesCount: number;
    unpaidPurchasesCount: number;
    totalPurchasedPaisa: number;
    totalPaidPaisa: number;
    totalPayablePaisa: number;
  }>;
  unpaidPurchases: Array<{
    id: number;
    purchaseNumber: string;
    supplierName: string;
    supplierInvoiceNumber: string | null;
    purchaseDate: string;
    ageDays: number;
    totalAmountPaisa: number;
    paidAmountPaisa: number;
    amountDuePaisa: number;
    paymentStatus: string;
  }>;
  recentPayments: Array<{
    id: number;
    paymentNumber: string;
    purchaseId: number;
    purchaseNumber: string;
    supplierName: string;
    amountPaisa: number;
    entryType: string;
    paymentMethod: string;
    referenceNumber: string | null;
    paidAt: string;
  }>;
}

export const PayablesPage: React.FC<{ onNavigate: (path: string) => void }> = ({ onNavigate }) => {
  const [data, setData] = useState<PayablesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    apiFetch<PayablesResponse>('/api/accounting/payables')
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load supplier payables'))
      .finally(() => setLoading(false));
  }, []);

  if (loading && !data) {
    return <TableSectionSkeleton rows={6} columns={6} showKpis />;
  }
  if (error || !data) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700">
        {error || 'Unavailable'}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-500">
          Supplier payables owed on received stock purchases, reconciled to CoA Account 2000. Click any bill to record a payment.
        </p>
        <button
          type="button"
          disabled={exportingCsv}
          onClick={async () => {
            setExportingCsv(true);
            try {
              await apiDownload('/api/accounting/export/payables', 'velacore-supplier-payables.csv');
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

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-4">
          <div className="text-xs font-medium text-amber-900">Total Supplier Payables</div>
          <div className="mt-1 font-mono text-xl font-semibold text-amber-800 tabular-nums">
            {formatPKR(data.summary.totalPayablesPaisa)}
          </div>
          <div className="text-[11px] text-slate-500">
            {data.summary.unpaidPurchasesCount} unpaid bill(s) · {data.summary.suppliersWithPayableCount} supplier(s)
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Total Received Purchases</div>
          <div className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {formatPKR(data.summary.totalReceivedPurchasedPaisa)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Total Paid to Suppliers</div>
          <div className="mt-1 font-mono text-xl font-semibold text-emerald-700 tabular-nums">
            {formatPKR(data.summary.totalSupplierPaidPaisa)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Active Suppliers</div>
          <div className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {data.suppliers.length}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 font-display text-sm font-semibold">
            Supplier Balances
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {data.suppliers.length === 0 ? (
              <div className="p-6 text-center text-slate-500">No received stock purchases yet.</div>
            ) : (
              data.suppliers.map((s) => (
                <div key={s.supplierKey} className="px-5 py-3 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-medium text-slate-900">{s.supplierName}</div>
                    <div className="text-slate-400">
                      {s.receivedPurchasesCount} receipt(s) · Paid {formatPKR(s.totalPaidPaisa)}
                    </div>
                  </div>
                  <div
                    className={`font-mono font-semibold ${
                      s.totalPayablePaisa > 0 ? 'text-amber-700' : 'text-emerald-700'
                    }`}
                  >
                    {formatPKR(s.totalPayablePaisa)}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="lg:col-span-2 space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 font-display text-sm font-semibold">
              Unpaid Received Purchase Bills
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-2.5">Purchase # / Date</th>
                    <th className="px-3 py-2.5">Supplier</th>
                    <th className="px-3 py-2.5 text-right">Total</th>
                    <th className="px-3 py-2.5 text-right">Paid</th>
                    <th className="px-4 py-2.5 text-right">Payable Due</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.unpaidPurchases.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-5 py-8 text-center text-slate-500">
                        All received purchases are settled in full.
                      </td>
                    </tr>
                  ) : (
                    data.unpaidPurchases.map((p) => (
                      <tr
                        key={p.id}
                        onClick={() => onNavigate(`/owner/purchases/${p.id}`)}
                        className="hover:bg-slate-50 cursor-pointer"
                      >
                        <td className="px-4 py-2.5">
                          <div className="font-mono font-semibold text-blue-700">{p.purchaseNumber}</div>
                          <div className="text-[11px] text-slate-400">
                            {formatDateKarachi(p.purchaseDate)} ({p.ageDays}d)
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-slate-800">{p.supplierName}</td>
                        <td className="px-3 py-2.5 text-right font-mono">{formatPKR(p.totalAmountPaisa)}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-emerald-700">
                          {formatPKR(p.paidAmountPaisa)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-semibold text-amber-700">
                          {formatPKR(p.amountDuePaisa)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 font-display text-sm font-semibold">
              Recent Supplier Payments ({data.recentPayments.length})
            </div>
            <div className="divide-y divide-slate-100 text-xs">
              {data.recentPayments.length === 0 ? (
                <div className="p-6 text-center text-slate-500">No supplier payments recorded yet.</div>
              ) : (
                data.recentPayments.map((pp) => (
                  <div key={pp.id} className="px-5 py-2.5 flex items-center justify-between">
                    <div>
                      <span className="font-mono font-semibold">{pp.paymentNumber}</span> · {pp.supplierName} (
                      {pp.purchaseNumber}) · {pp.paymentMethod}
                      <div className="text-[11px] text-slate-400">{formatDateTimeKarachi(pp.paidAt)}</div>
                    </div>
                    <div
                      className={`font-mono font-semibold ${
                        pp.amountPaisa < 0 ? 'text-rose-700' : 'text-slate-900'
                      }`}
                    >
                      {formatPKR(pp.amountPaisa)}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
