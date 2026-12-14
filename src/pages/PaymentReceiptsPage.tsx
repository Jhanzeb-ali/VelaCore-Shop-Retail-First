import React, { useEffect, useState } from 'react';
import { ArrowLeft, Download, Eye, Printer, Receipt, Search } from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { PaymentReceiptPrint, type PrintablePaymentReceipt } from '../components/PrintViews.tsx';
import { DetailPageSkeleton, TableRowsSkeleton } from '../components/Loaders.tsx';

export const PaymentReceiptsPage: React.FC<{
  receiptId?: number;
  onNavigate: (path: string) => void;
}> = ({ receiptId, onNavigate }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';

  const [detail, setDetail] = useState<PrintablePaymentReceipt | null>(null);
  const [list, setList] = useState<PrintablePaymentReceipt[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      if (receiptId) {
        const res = await apiFetch<{ receipt: PrintablePaymentReceipt }>(
          `/api/payment-receipts/${receiptId}`
        );
        setDetail(res.receipt);
      } else {
        const qs = new URLSearchParams({ pageSize: '50' });
        if (search.trim()) qs.set('q', search.trim());
        const res = await apiFetch<{ receipts: PrintablePaymentReceipt[] }>(
          `/api/payment-receipts?${qs.toString()}`
        );
        setList(res.receipts || []);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load payment receipts');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [receiptId]);

  if (receiptId) {
    return (
      <div className="space-y-5">
        <div className="no-print flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() =>
                onNavigate(isOwner ? '/owner/payment-receipts' : '/seller/payment-receipts')
              }
              className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
            >
              <ArrowLeft className="h-4 w-4" />
              All Payment Receipts
            </button>
            {detail?.invoiceId && (
              <>
                <span className="text-slate-300">|</span>
                <button
                  type="button"
                  onClick={() =>
                    onNavigate(
                      isOwner
                        ? `/owner/invoices/${detail.invoiceId}`
                        : `/seller/invoices/${detail.invoiceId}`
                    )
                  }
                  className="text-sm font-medium text-blue-700 hover:underline"
                >
                  Open Invoice {detail.invoiceNumberSnapshot}
                </button>
              </>
            )}
            {detail?.orderId && (
              <>
                <span className="text-slate-300">|</span>
                <button
                  type="button"
                  onClick={() =>
                    onNavigate(
                      isOwner ? `/owner/orders/${detail.orderId}` : `/seller/orders/${detail.orderId}`
                    )
                  }
                  className="inline-flex items-center gap-1 text-sm font-medium text-slate-600 hover:text-slate-900"
                >
                  <Eye className="h-3.5 w-3.5" />
                  Order {detail.orderNumberSnapshot}
                </button>
              </>
            )}
          </div>
        </div>

        {loading ? (
          <DetailPageSkeleton />
        ) : error || !detail ? (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700">
            {error || 'Payment receipt not found'}
          </div>
        ) : (
          <PaymentReceiptPrint receipt={detail} />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900">
            Payment Receipts
          </h2>
          <p className="text-xs text-slate-500">
            Official customer payment receipts for installment & balance collections without modifying original invoices.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate(isOwner ? '/owner/invoices' : '/seller/invoices')}
          className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          View Invoices
        </button>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          loadData();
        }}
        className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center gap-3"
      >
        <div className="relative flex-1 min-w-[220px]">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search receipt #, invoice #, order #, customer or ref..."
            className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
          />
        </div>
        <button
          type="submit"
          className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
        >
          Search
        </button>
      </form>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        {loading ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <tbody className="divide-y divide-slate-100">
                <TableRowsSkeleton columns={6} rows={5} />
              </tbody>
            </table>
          </div>
        ) : list.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Receipt className="h-8 w-8 text-slate-300 mx-auto" />
            <div className="text-sm font-medium text-slate-700">No payment receipts yet</div>
            <div className="text-xs text-slate-500">
              Receipts are automatically created when collecting partial/unpaid order balances, or generated from any order&apos;s payment ledger.
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">Receipt #</th>
                  <th className="px-4 py-3">Invoice / Order</th>
                  <th className="px-4 py-3">Received (PKT)</th>
                  <th className="px-4 py-3">Customer</th>
                  <th className="px-4 py-3">Method</th>
                  <th className="px-4 py-3 text-right">Amount Received</th>
                  <th className="px-4 py-3 text-right">Balance After</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {list.map((r) => {
                  const detailPath = isOwner
                    ? `/owner/payment-receipts/${r.id}`
                    : `/seller/payment-receipts/${r.id}`;
                  return (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono text-xs font-semibold text-emerald-700">
                        <button
                          type="button"
                          onClick={() => onNavigate(detailPath)}
                          className="hover:underline"
                        >
                          {r.receiptNumber}
                        </button>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700">
                        <div>{r.invoiceNumberSnapshot}</div>
                        <div className="text-[11px] text-slate-500">{r.orderNumberSnapshot}</div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600 whitespace-nowrap">
                        {formatDateTimeKarachi(r.receivedAt)}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <div className="font-medium text-slate-900">{r.customerNameSnapshot}</div>
                        {r.customerPhoneSnapshot && (
                          <div className="font-mono text-slate-500">{r.customerPhoneSnapshot}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700">
                        <div>{r.paymentMethod}</div>
                        {r.referenceNumber && (
                          <div className="font-mono text-[11px] text-slate-500">
                            Ref: {r.referenceNumber}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-emerald-700 tabular-nums">
                        {formatPKR(r.amountReceivedPaisa)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs text-slate-700 tabular-nums">
                        {formatPKR(r.remainingBalanceAfterPaisa)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => onNavigate(detailPath)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                          >
                            <Printer className="h-3.5 w-3.5" />
                            View
                          </button>
                          <button
                            type="button"
                            disabled={downloadingId === r.id}
                            onClick={async () => {
                              setDownloadingId(r.id);
                              try {
                                await apiDownload(
                                  `/api/payment-receipts/${r.id}/pdf`,
                                  `VelaCore-Receipt-${r.receiptNumber}.pdf`
                                );
                              } finally {
                                setDownloadingId(null);
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                          >
                            <Download className="h-3.5 w-3.5" />
                            PDF
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
