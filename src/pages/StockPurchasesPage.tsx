import React, { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  Edit2,
  Eye,
  Loader2,
  Plus,
  Search,
  ShoppingBag,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { isPathPending, useNavigationStatus } from '../context/NavigationContext.tsx';
import { useShopScope } from '../context/ShopScopeContext.tsx';
import { formatDateKarachi, formatPKR } from '../lib/format.ts';
import { OwnerShopTabs, ShopBadge } from '../components/ShopBadge.tsx';
import { MobileCardsSkeleton, TableRowsSkeleton } from '../components/Loaders.tsx';

interface PurchaseRow {
  id: number;
  shopId?: number;
  shopCode?: string | null;
  shopName?: string | null;
  purchaseNumber: string;
  supplierId: number | null;
  supplierName: string | null;
  supplierPhone: string | null;
  supplierInvoiceNumber: string | null;
  purchaseDate: string;
  subtotalPaisa: number;
  discountAmountPaisa: number;
  additionalExpensesPaisa: number;
  totalAmountPaisa: number;
  paidAmountPaisa: number;
  amountDuePaisa: number;
  paymentStatus: 'unpaid' | 'partial' | 'paid' | string;
  purchaseStatus: 'draft' | 'received' | 'cancelled' | string;
  createdByName: string | null;
  receivedAt: string | null;
  items: Array<{
    id: number;
    productName: string;
    sku: string;
    unit: string;
    quantity: number;
    purchasePricePaisa: number;
    lineTotalPaisa: number;
  }>;
}

const PURCHASE_STATUS_BADGE: Record<string, string> = {
  draft: 'border-amber-200 bg-amber-50 text-amber-800',
  received: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  cancelled: 'border-slate-200 bg-slate-100 text-slate-500',
};

const PAYMENT_STATUS_BADGE: Record<string, string> = {
  paid: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  partial: 'border-blue-200 bg-blue-50 text-blue-800',
  unpaid: 'border-rose-200 bg-rose-50 text-rose-700',
};

export const StockPurchasesPage: React.FC<{ onNavigate: (path: string) => void }> = ({
  onNavigate,
}) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const { isAllShopsMode } = useShopScope();
  const showShopCol = isOwner && isAllShopsMode;
  const base = isOwner ? '/owner' : '/seller';
  const { isNavigating, pendingPath } = useNavigationStatus();

  const [purchases, setPurchases] = useState<PurchaseRow[]>([]);
  const [pagination, setPagination] = useState({ total: 0, page: 1, pageSize: 20, totalPages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [purchaseStatus, setPurchaseStatus] = useState<'all' | 'draft' | 'received' | 'cancelled'>('all');
  const [paymentStatus, setPaymentStatus] = useState<'all' | 'unpaid' | 'partial' | 'paid'>('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [page, setPage] = useState(1);

  const loadPurchases = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: '20',
        purchaseStatus,
        paymentStatus,
      });
      if (search.trim()) qs.set('q', search.trim());
      if (startDate) qs.set('start', startDate);
      if (endDate) qs.set('end', endDate);

      const res = await apiFetch<{
        purchases: PurchaseRow[];
        pagination: { total: number; page: number; pageSize: number; totalPages: number };
      }>(`/api/purchases?${qs.toString()}`);

      setPurchases(res.purchases);
      setPagination(res.pagination);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load stock purchases');
    } finally {
      setLoading(false);
    }
  }, [endDate, page, paymentStatus, purchaseStatus, search, startDate]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadPurchases();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadPurchases]);

  const resetFilters = () => {
    setSearch('');
    setPurchaseStatus('all');
    setPaymentStatus('all');
    setStartDate('');
    setEndDate('');
    setPage(1);
  };

  const colCount = 9 + (showShopCol ? 1 : 0);

  return (
    <div className="space-y-4">
      <OwnerShopTabs label="Purchases by Shop" />
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs text-slate-500">
            Create draft stock orders, receive deliveries into Weighted Average Cost inventory, and
            track supplier payables separately from operating expenses.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate(`${base}/suppliers`)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap disabled:opacity-60"
          >
            {isPathPending(`${base}/suppliers`, pendingPath, isNavigating) ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
            ) : (
              <Building2 className="h-3.5 w-3.5" />
            )}
            {isPathPending(`${base}/suppliers`, pendingPath, isNavigating) ? 'Opening...' : 'Suppliers'}
          </button>
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate(`${base}/purchases/new`)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap disabled:opacity-75"
          >
            {isPathPending(`${base}/purchases/new`, pendingPath, isNavigating) ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            )}
            {isPathPending(`${base}/purchases/new`, pendingPath, isNavigating) ? 'Opening...' : 'New Purchase'}
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
          <div className="lg:col-span-2">
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Search Purchase
            </label>
            <div className="relative">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Purchase #, supplier, invoice #..."
                className="w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 py-2 text-sm focus:bg-white focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Purchase Status
            </label>
            <select
              value={purchaseStatus}
              onChange={(e) => {
                setPurchaseStatus(e.target.value as 'all' | 'draft' | 'received' | 'cancelled');
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
            >
              <option value="all">All Statuses</option>
              <option value="draft">Draft (Pending Receipt)</option>
              <option value="received">Received</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              Payment Status
            </label>
            <select
              value={paymentStatus}
              onChange={(e) => {
                setPaymentStatus(e.target.value as 'all' | 'unpaid' | 'partial' | 'paid');
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
            >
              <option value="all">All Payment States</option>
              <option value="unpaid">Unpaid</option>
              <option value="partial">Partial</option>
              <option value="paid">Paid</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">From Date</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => {
                setStartDate(e.target.value);
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700"
            />
          </div>

          <div className="flex items-end gap-2">
            <div className="flex-1">
              <label className="block text-xs font-medium text-slate-600 mb-1">To Date</label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => {
                  setEndDate(e.target.value);
                  setPage(1);
                }}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700"
              />
            </div>
            {(search || purchaseStatus !== 'all' || paymentStatus !== 'all' || startDate || endDate) && (
              <button
                type="button"
                onClick={resetFilters}
                className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 whitespace-nowrap"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}

      {/* Desktop Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Purchase #</th>
                {showShopCol && <th className="px-4 py-3">Shop</th>}
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Supplier</th>
                <th className="px-4 py-3">Items</th>
                <th className="px-4 py-3 text-right">Grand Total</th>
                <th className="px-4 py-3 text-right">Paid / Due</th>
                <th className="px-4 py-3">Stock Status</th>
                <th className="px-4 py-3">Payment</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <TableRowsSkeleton columns={colCount} rows={6} />
              ) : purchases.length === 0 ? (
                <tr>
                  <td colSpan={colCount} className="px-5 py-10 text-center text-slate-500">
                    <div className="flex flex-col items-center gap-2">
                      <ShoppingBag className="h-6 w-6 text-slate-300" />
                      <span>No stock purchases match your filters.</span>
                    </div>
                  </td>
                </tr>
              ) : (
                purchases.map((p) => {
                  const totalUnits = p.items.reduce((s, item) => s + item.quantity, 0);
                  return (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="px-5 py-3">
                        <button
                          type="button"
                          onClick={() => onNavigate(`${base}/purchases/${p.id}`)}
                          className="font-mono text-xs font-semibold text-blue-700 hover:underline"
                        >
                          {p.purchaseNumber}
                        </button>
                        {p.supplierInvoiceNumber && (
                          <div className="text-[11px] text-slate-400 font-mono">
                            Inv: {p.supplierInvoiceNumber}
                          </div>
                        )}
                      </td>
                      {showShopCol && (
                        <td className="px-4 py-3">
                          <ShopBadge shopId={p.shopId} shopCode={p.shopCode} shopName={p.shopName} compact />
                        </td>
                      )}
                      <td className="px-4 py-3 text-xs text-slate-600 whitespace-nowrap">
                        {formatDateKarachi(p.purchaseDate)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">
                          {p.supplierName || <span className="text-slate-400">No Supplier</span>}
                        </div>
                        {p.supplierPhone && (
                          <div className="text-xs text-slate-400">{p.supplierPhone}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        <div className="font-mono">
                          {p.items.length} line{p.items.length === 1 ? '' : 's'} ({totalUnits} units)
                        </div>
                        {p.items[0] && (
                          <div className="text-[11px] text-slate-400 truncate max-w-[180px]">
                            {p.items[0].productName}
                            {p.items.length > 1 ? ` +${p.items.length - 1} more` : ''}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                        {formatPKR(p.totalAmountPaisa)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">
                        <div className="text-slate-700">{formatPKR(p.paidAmountPaisa)}</div>
                        {p.amountDuePaisa > 0 && p.purchaseStatus !== 'cancelled' && (
                          <div className="text-[11px] text-rose-700">
                            Due: {formatPKR(p.amountDuePaisa)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${
                            PURCHASE_STATUS_BADGE[p.purchaseStatus] ||
                            'border-slate-200 bg-slate-50 text-slate-700'
                          }`}
                        >
                          {p.purchaseStatus}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${
                            PAYMENT_STATUS_BADGE[p.paymentStatus] ||
                            'border-slate-200 bg-slate-50 text-slate-700'
                          }`}
                        >
                          {p.paymentStatus}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isNavigating}
                            onClick={() => onNavigate(`${base}/purchases/${p.id}`)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
                          >
                            {isPathPending(`${base}/purchases/${p.id}`, pendingPath, isNavigating) ? (
                              <Loader2 className="h-3 w-3 animate-spin text-blue-700" />
                            ) : (
                              <Eye className="h-3 w-3" />
                            )}
                            {isPathPending(`${base}/purchases/${p.id}`, pendingPath, isNavigating) ? 'Opening...' : 'View'}
                          </button>
                          {isOwner && p.purchaseStatus === 'draft' && (
                            <button
                              type="button"
                              disabled={isNavigating}
                              onClick={() => onNavigate(`/owner/purchases/${p.id}/edit`)}
                              className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-60"
                            >
                              {isPathPending(`/owner/purchases/${p.id}/edit`, pendingPath, isNavigating) ? (
                                <Loader2 className="h-3 w-3 animate-spin text-blue-700" />
                              ) : (
                                <Edit2 className="h-3 w-3" />
                              )}
                              Edit
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Cards */}
        <div className="md:hidden divide-y divide-slate-100">
          {loading ? (
            <div className="p-3">
              <MobileCardsSkeleton count={4} />
            </div>
          ) : purchases.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No stock purchases match your filters.
            </div>
          ) : (
            purchases.map((p) => (
              <div key={p.id} className="p-4 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onNavigate(`${base}/purchases/${p.id}`)}
                        className="font-mono text-xs font-semibold text-blue-700"
                      >
                        {p.purchaseNumber}
                      </button>
                      {showShopCol && (
                        <ShopBadge shopId={p.shopId} shopCode={p.shopCode} shopName={p.shopName} compact />
                      )}
                    </div>
                    <div className="text-sm font-medium text-slate-900">
                      {p.supplierName || 'No Supplier'}
                    </div>
                    <div className="text-xs text-slate-500">
                      {formatDateKarachi(p.purchaseDate)}
                      {p.supplierInvoiceNumber ? ` · Inv ${p.supplierInvoiceNumber}` : ''}
                    </div>
                  </div>
                  <div className="text-right font-mono">
                    <div className="text-sm font-semibold text-slate-900">
                      {formatPKR(p.totalAmountPaisa)}
                    </div>
                    {p.amountDuePaisa > 0 && p.purchaseStatus !== 'cancelled' && (
                      <div className="text-[11px] text-rose-700">
                        Due {formatPKR(p.amountDuePaisa)}
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex items-center justify-between pt-1">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${
                        PURCHASE_STATUS_BADGE[p.purchaseStatus] || 'border-slate-200 text-slate-700'
                      }`}
                    >
                      {p.purchaseStatus}
                    </span>
                    <span
                      className={`rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${
                        PAYMENT_STATUS_BADGE[p.paymentStatus] || 'border-slate-200 text-slate-700'
                      }`}
                    >
                      {p.paymentStatus}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onNavigate(`${base}/purchases/${p.id}`)}
                      className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700"
                    >
                      View
                    </button>
                    {isOwner && p.purchaseStatus === 'draft' && (
                      <button
                        type="button"
                        onClick={() => onNavigate(`/owner/purchases/${p.id}/edit`)}
                        className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700"
                      >
                        Edit
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        {pagination.totalPages > 1 && (
          <div className="flex items-center justify-between px-5 py-3 border-t border-slate-200 text-xs text-slate-600">
            <span>
              Page {pagination.page} of {pagination.totalPages} · {pagination.total} purchases
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="rounded-lg border border-slate-200 px-3 py-1.5 font-medium disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={page >= pagination.totalPages}
                onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                className="rounded-lg border border-slate-200 px-3 py-1.5 font-medium disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
