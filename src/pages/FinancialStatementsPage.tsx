import React, { useCallback, useEffect, useState } from 'react';
import { Download, FileText, Info, Loader2 } from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { formatPKR } from '../lib/format.ts';
import { DatePresetSelector, type AnalyticsPreset } from '../components/AnalyticsControls.tsx';
import { DetailPageSkeleton } from '../components/Loaders.tsx';

interface ProfitLossResponse {
  range: { preset: string; label: string; startYmd: string; endYmd: string };
  accountingBasis: {
    basis: string;
    cogsMethod: string;
    inventoryPurchasesNote: string;
    netProfitCaveat: string;
  };
  statement: {
    orderCount: number;
    returnCount: number;
    grossListSalesPaisa: number;
    salesDiscountsPaisa: number;
    invoicedGrossSalesPaisa: number;
    salesReturnsPaisa: number;
    netSalesRevenuePaisa: number;
    grossCogsPaisa: number;
    restockedCogsReversalPaisa: number;
    damagedExpiredReturnCostPaisa: number;
    netCogsPaisa: number;
    grossProfitPaisa: number;
    grossMarginPercent: number | null;
    operatingExpensesPaisa: number;
    operatingProfitPaisa: number;
    inventoryWriteOffPaisa: number;
    netProfitEstimatePaisa: number;
    netMarginPercent: number | null;
    inventoryPurchasedAssetPaisa: number;
    receivedPurchasesCount: number;
  };
  expenseBreakdown: Array<{
    categoryId: number | null;
    categoryName: string;
    accountCode: string;
    expenseCount: number;
    amountPaisa: number;
    paidAmountPaisa: number;
  }>;
}

export const ProfitLossStatementPage: React.FC = () => {
  const [preset, setPreset] = useState<AnalyticsPreset>('this_month');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [data, setData] = useState<ProfitLossResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState<'csv' | 'pdf' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const buildQuery = useCallback(() => {
    const params = new URLSearchParams({ preset });
    if (preset === 'custom' && customStart && customEnd) {
      params.set('start', customStart);
      params.set('end', customEnd);
    }
    return params.toString();
  }, [preset, customStart, customEnd]);

  const load = useCallback(async () => {
    if (preset === 'custom' && (!customStart || !customEnd)) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<ProfitLossResponse>(`/api/accounting/profit-loss?${buildQuery()}`);
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load Profit & Loss statement');
    } finally {
      setLoading(false);
    }
  }, [preset, customStart, customEnd, buildQuery]);

  useEffect(() => {
    void load();
  }, [load]);

  const s = data?.statement;

  return (
    <div className="space-y-6 max-w-4xl">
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
          <button
            type="button"
            disabled={downloading !== null}
            onClick={async () => {
              setDownloading('csv');
              try {
                await apiDownload(`/api/accounting/export/profit_loss?${buildQuery()}`, `velacore-pnl-${preset}.csv`);
              } finally {
                setDownloading(null);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {downloading === 'csv' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            {downloading === 'csv' ? 'Exporting...' : 'Export CSV'}
          </button>
          <button
            type="button"
            disabled={downloading !== null}
            onClick={async () => {
              setDownloading('pdf');
              try {
                await apiDownload(`/api/accounting/reports/profit_loss/pdf?${buildQuery()}`, `velacore-pnl-${preset}.pdf`);
              } finally {
                setDownloading(null);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
          >
            {downloading === 'pdf' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileText className="h-3.5 w-3.5" />
            )}
            {downloading === 'pdf' ? 'Generating PDF...' : 'Download A4 PDF'}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700">{error}</div>
      )}

      {loading && !data ? (
        <DetailPageSkeleton />
      ) : s && data ? (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Profit &amp; Loss Statement ({data.range.label})
              </h2>
              <p className="text-xs text-slate-500">{data.accountingBasis.basis}</p>
            </div>
            <span className="font-mono text-xs text-slate-500">
              {data.range.startYmd} to {data.range.endYmd}
            </span>
          </div>

          <div className="divide-y divide-slate-100 text-sm">
            {/* Revenue */}
            <div className="px-6 py-2 bg-slate-50/50 text-xs font-semibold text-slate-500 uppercase tracking-wide">
              Revenue &amp; Returns
            </div>
            <div className="px-6 py-3 flex justify-between">
              <span className="text-slate-700">Gross List Sales &amp; Charges ({s.orderCount} orders)</span>
              <span className="font-mono tabular-nums">{formatPKR(s.grossListSalesPaisa)}</span>
            </div>
            <div className="px-6 py-3 flex justify-between pl-10 text-slate-600">
              <span>Less: Order Discounts Granted</span>
              <span className="font-mono tabular-nums text-rose-700">-{formatPKR(s.salesDiscountsPaisa)}</span>
            </div>
            <div className="px-6 py-3 flex justify-between">
              <span className="text-slate-700">Invoiced Gross Sales</span>
              <span className="font-mono tabular-nums">{formatPKR(s.invoicedGrossSalesPaisa)}</span>
            </div>
            <div className="px-6 py-3 flex justify-between pl-10 text-slate-600">
              <span>Less: Customer Sales Returns ({s.returnCount} returns)</span>
              <span className="font-mono tabular-nums text-rose-700">-{formatPKR(s.salesReturnsPaisa)}</span>
            </div>
            <div className="px-6 py-3 flex justify-between font-semibold bg-blue-50/30">
              <span className="text-slate-900">Net Sales Revenue</span>
              <span className="font-mono tabular-nums text-blue-700">{formatPKR(s.netSalesRevenuePaisa)}</span>
            </div>

            {/* COGS & Gross Profit */}
            <div className="px-6 py-2 bg-slate-50/50 text-xs font-semibold text-slate-500 uppercase tracking-wide">
              Cost of Goods Sold (WAC Snapshot)
            </div>
            <div className="px-6 py-3 flex justify-between">
              <span className="text-slate-700">Gross COGS on Completed Orders</span>
              <span className="font-mono tabular-nums">{formatPKR(s.grossCogsPaisa)}</span>
            </div>
            <div className="px-6 py-3 flex justify-between pl-10 text-slate-600">
              <span>Less: Saleable Restocked Return Cost Reversal</span>
              <span className="font-mono tabular-nums text-emerald-700">-{formatPKR(s.restockedCogsReversalPaisa)}</span>
            </div>
            <div className="px-6 py-3 flex justify-between pl-10 text-xs text-slate-500">
              <span>Memo: Damaged/Expired Return Cost (Retained in COGS)</span>
              <span className="font-mono tabular-nums">{formatPKR(s.damagedExpiredReturnCostPaisa)}</span>
            </div>
            <div className="px-6 py-3 flex justify-between">
              <span className="font-medium text-slate-900">Net Cost of Goods Sold</span>
              <span className="font-mono font-medium tabular-nums">{formatPKR(s.netCogsPaisa)}</span>
            </div>
            <div className="px-6 py-3.5 flex justify-between font-semibold bg-emerald-50/40">
              <span className="text-emerald-900">
                Gross Profit{' '}
                {s.grossMarginPercent !== null ? `(${s.grossMarginPercent}% margin)` : ''}
              </span>
              <span
                className={`font-mono tabular-nums ${
                  s.grossProfitPaisa >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {formatPKR(s.grossProfitPaisa)}
              </span>
            </div>

            {/* Operating Expenses */}
            <div className="px-6 py-2 bg-slate-50/50 text-xs font-semibold text-slate-500 uppercase tracking-wide">
              Posted Operating Expenses
            </div>
            {data.expenseBreakdown.length === 0 ? (
              <div className="px-6 py-3 text-xs text-slate-500">
                No posted operating expenses recorded during this period.
              </div>
            ) : (
              data.expenseBreakdown.map((eb) => (
                <div key={`${eb.categoryId}-${eb.accountCode}`} className="px-6 py-2.5 flex justify-between pl-10 text-slate-700">
                  <span>
                    {eb.categoryName}{' '}
                    <span className="font-mono text-xs text-slate-400">
                      ({eb.accountCode} · {eb.expenseCount})
                    </span>
                  </span>
                  <span className="font-mono tabular-nums">{formatPKR(eb.amountPaisa)}</span>
                </div>
              ))
            )}
            <div className="px-6 py-3 flex justify-between font-medium">
              <span className="text-slate-900">Total Posted Operating Expenses</span>
              <span className="font-mono tabular-nums text-rose-700">
                {formatPKR(s.operatingExpensesPaisa)}
              </span>
            </div>
            <div className="px-6 py-3 flex justify-between">
              <span className="text-slate-700">Operating Profit (Gross Profit - Operating Expenses)</span>
              <span className="font-mono font-medium tabular-nums">{formatPKR(s.operatingProfitPaisa)}</span>
            </div>
            <div className="px-6 py-3 flex justify-between text-slate-600">
              <span>Net Inventory Write-Offs / Adjustments (5050)</span>
              <span className="font-mono tabular-nums">{formatPKR(s.inventoryWriteOffPaisa)}</span>
            </div>
            <div className="px-6 py-4 flex justify-between font-semibold text-base bg-slate-900 text-white">
              <span>
                Estimated Net Profit{' '}
                {s.netMarginPercent !== null ? `(${s.netMarginPercent}% net margin)` : ''}
              </span>
              <span className="font-mono tabular-nums">{formatPKR(s.netProfitEstimatePaisa)}</span>
            </div>
            <div className="px-6 py-3 flex justify-between text-xs bg-slate-50 text-slate-600">
              <span>
                Memo: Received Stock Purchases ({s.receivedPurchasesCount} receipts — Capitalized to Asset 1200)
              </span>
              <span className="font-mono font-medium">{formatPKR(s.inventoryPurchasedAssetPaisa)}</span>
            </div>
          </div>

          <div className="p-4 border-t border-slate-200 bg-slate-50 text-xs text-slate-600 space-y-1">
            <div className="flex items-start gap-2">
              <Info className="h-4 w-4 text-blue-700 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div>{data.accountingBasis.cogsMethod}</div>
                <div>{data.accountingBasis.inventoryPurchasesNote}</div>
                <div>{data.accountingBasis.netProfitCaveat}</div>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};

interface CashFlowResponse {
  range: { preset: string; label: string; startYmd: string; endYmd: string };
  methodology: string;
  summary: {
    customerSalesCollectionsPaisa: number;
    customerPaymentReversalsPaisa: number;
    netCustomerCollectionsPaisa: number;
    cashRefundsPaidOutPaisa: number;
    supplierPaymentsOutPaisa: number;
    operatingExpensesPaidOutPaisa: number;
    operatingCashInflowPaisa: number;
    operatingCashOutflowPaisa: number;
    netOperatingCashFlowPaisa: number;
    capitalOpeningInflowPaisa: number;
    ownerDrawingsOutflowPaisa: number;
    otherCashAdjustmentsNetPaisa: number;
    netCashFlowPaisa: number;
    endingCashBalancePaisa: number;
  };
  channels: Array<{
    code: string;
    name: string;
    inflowPaisa: number;
    outflowPaisa: number;
    netFlowPaisa: number;
  }>;
}

export const CashFlowStatementPage: React.FC = () => {
  const [preset, setPreset] = useState<AnalyticsPreset>('this_month');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [data, setData] = useState<CashFlowResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState<'csv' | 'pdf' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const buildQuery = useCallback(() => {
    const params = new URLSearchParams({ preset });
    if (preset === 'custom' && customStart && customEnd) {
      params.set('start', customStart);
      params.set('end', customEnd);
    }
    return params.toString();
  }, [preset, customStart, customEnd]);

  const load = useCallback(async () => {
    if (preset === 'custom' && (!customStart || !customEnd)) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<CashFlowResponse>(`/api/accounting/cash-flow?${buildQuery()}`);
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load Cash Flow statement');
    } finally {
      setLoading(false);
    }
  }, [preset, customStart, customEnd, buildQuery]);

  useEffect(() => {
    void load();
  }, [load]);

  const s = data?.summary;

  return (
    <div className="space-y-6 max-w-4xl">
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
          <button
            type="button"
            disabled={downloading !== null}
            onClick={async () => {
              setDownloading('csv');
              try {
                await apiDownload(`/api/accounting/export/cash_flow?${buildQuery()}`, `velacore-cashflow-${preset}.csv`);
              } finally {
                setDownloading(null);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {downloading === 'csv' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            {downloading === 'csv' ? 'Exporting...' : 'Export CSV'}
          </button>
          <button
            type="button"
            disabled={downloading !== null}
            onClick={async () => {
              setDownloading('pdf');
              try {
                await apiDownload(`/api/accounting/reports/cash_flow/pdf?${buildQuery()}`, `velacore-cashflow-${preset}.pdf`);
              } finally {
                setDownloading(null);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
          >
            {downloading === 'pdf' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileText className="h-3.5 w-3.5" />
            )}
            {downloading === 'pdf' ? 'Generating PDF...' : 'Download A4 PDF'}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700">{error}</div>
      )}

      {loading && !data ? (
        <DetailPageSkeleton />
      ) : s && data ? (
        <>
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Cash Flow Statement ({data.range.label})
                </h2>
                <p className="text-xs text-slate-500">{data.methodology}</p>
              </div>
              <span className="font-mono text-xs text-slate-500">
                {data.range.startYmd} to {data.range.endYmd}
              </span>
            </div>

            <div className="divide-y divide-slate-100 text-sm">
              <div className="px-6 py-2 bg-slate-50/50 text-xs font-semibold text-slate-500 uppercase">
                Operating Cash Flows
              </div>
              <div className="px-6 py-3 flex justify-between">
                <span className="text-slate-700">Customer Sales &amp; Receivable Collections</span>
                <span className="font-mono tabular-nums text-emerald-700">
                  +{formatPKR(s.customerSalesCollectionsPaisa)}
                </span>
              </div>
              <div className="px-6 py-3 flex justify-between pl-10 text-slate-600">
                <span>Less: Customer Payment Reversals</span>
                <span className="font-mono tabular-nums text-rose-700">
                  -{formatPKR(s.customerPaymentReversalsPaisa)}
                </span>
              </div>
              <div className="px-6 py-3 flex justify-between font-medium">
                <span>Net Customer Cash Collections</span>
                <span className="font-mono tabular-nums">{formatPKR(s.netCustomerCollectionsPaisa)}</span>
              </div>
              <div className="px-6 py-3 flex justify-between">
                <span className="text-slate-700">Less: Cash/Bank Customer Refunds Paid Out</span>
                <span className="font-mono tabular-nums text-rose-700">-{formatPKR(s.cashRefundsPaidOutPaisa)}</span>
              </div>
              <div className="px-6 py-3 flex justify-between">
                <span className="text-slate-700">Less: Supplier Purchase Payments Paid Out</span>
                <span className="font-mono tabular-nums text-rose-700">-{formatPKR(s.supplierPaymentsOutPaisa)}</span>
              </div>
              <div className="px-6 py-3 flex justify-between">
                <span className="text-slate-700">Less: Operating Expense Payments Paid Out</span>
                <span className="font-mono tabular-nums text-rose-700">-{formatPKR(s.operatingExpensesPaidOutPaisa)}</span>
              </div>
              <div className="px-6 py-3.5 flex justify-between font-semibold bg-blue-50/30">
                <span className="text-slate-900">Net Operating Cash Flow</span>
                <span
                  className={`font-mono tabular-nums ${
                    s.netOperatingCashFlowPaisa >= 0 ? 'text-blue-700' : 'text-rose-700'
                  }`}
                >
                  {formatPKR(s.netOperatingCashFlowPaisa)}
                </span>
              </div>

              <div className="px-6 py-2 bg-slate-50/50 text-xs font-semibold text-slate-500 uppercase">
                Owner Capital, Opening Balances &amp; Adjustments
              </div>
              <div className="px-6 py-3 flex justify-between">
                <span className="text-slate-700">Owner Capital &amp; Opening Balance Inflows</span>
                <span className="font-mono tabular-nums text-emerald-700">+{formatPKR(s.capitalOpeningInflowPaisa)}</span>
              </div>
              <div className="px-6 py-3 flex justify-between">
                <span className="text-slate-700">Less: Owner Drawings Outflows</span>
                <span className="font-mono tabular-nums text-rose-700">-{formatPKR(s.ownerDrawingsOutflowPaisa)}</span>
              </div>
              <div className="px-6 py-3 flex justify-between">
                <span className="text-slate-700">Other Cash Adjustments (Net)</span>
                <span className="font-mono tabular-nums">{formatPKR(s.otherCashAdjustmentsNetPaisa)}</span>
              </div>
              <div className="px-6 py-4 flex justify-between font-semibold text-base bg-slate-900 text-white">
                <span>Net Cash Flow for Period</span>
                <span className="font-mono tabular-nums">{formatPKR(s.netCashFlowPaisa)}</span>
              </div>
              <div className="px-6 py-3.5 flex justify-between font-semibold bg-slate-50 text-slate-900">
                <span>Ending Book Cash &amp; Bank Balance (as of {data.range.endYmd})</span>
                <span className="font-mono tabular-nums">{formatPKR(s.endingCashBalancePaisa)}</span>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 font-display text-sm font-semibold">
              Period Flow by Channel
            </div>
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-5 py-3">Account</th>
                  <th className="px-4 py-3 text-right">Inflows</th>
                  <th className="px-4 py-3 text-right">Outflows</th>
                  <th className="px-5 py-3 text-right">Net Period Flow</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.channels.map((ch) => (
                  <tr key={ch.code}>
                    <td className="px-5 py-3 font-medium text-slate-900">
                      <span className="font-mono text-slate-500 mr-2">{ch.code}</span>
                      {ch.name}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-700">
                      {formatPKR(ch.inflowPaisa)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-rose-700">
                      {formatPKR(ch.outflowPaisa)}
                    </td>
                    <td className="px-5 py-3 text-right font-mono font-semibold tabular-nums">
                      {formatPKR(ch.netFlowPaisa)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
};
