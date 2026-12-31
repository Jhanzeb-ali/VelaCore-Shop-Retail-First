import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  Lock,
  Search,
  Trash2,
} from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { formatDateKarachi, formatPKR, makeIdempotencyKey } from '../lib/format.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useShopScope } from '../context/ShopScopeContext.tsx';
import { useTargetWriteShop } from '../components/OwnerWriteShopSelector.tsx';
import { OwnerShopTabs, ShopBadge } from '../components/ShopBadge.tsx';
import { TableRowsSkeleton } from '../components/Loaders.tsx';
import { formatQty, parseQuantityStrict } from '../shared/catalog.ts';

interface ExpiryBatchRow {
  id: number;
  shopId?: number;
  shopCode?: string | null;
  shopName?: string | null;
  batchNumber: string;
  productId: number;
  productName: string;
  sku: string;
  unit: string;
  categoryName: string | null;
  supplierName?: string | null;
  expiryDate: string | null;
  remainingQuantity: number;
  unitCostSnapshotPaisa?: number;
  remainingCostValuePaisa?: number;
  status: string;
  effectiveStatus: string;
  daysUntilExpiry: number | null;
}

interface ExpiryResponse {
  todayYmd: string;
  summary: {
    expiredBatches: number;
    expiredUnits: number;
    expiredCostPaisa?: number;
    within7DaysBatches: number;
    within7DaysUnits: number;
    within7DaysCostPaisa?: number;
    within30DaysBatches: number;
    within30DaysUnits: number;
    within30DaysCostPaisa?: number;
    within60DaysBatches: number;
    within60DaysUnits: number;
    within90DaysBatches: number;
    within90DaysUnits: number;
    missingExpiryBatches: number;
  };
  items: ExpiryBatchRow[];
  pagination: { total: number; page: number; pageSize: number; totalPages: number };
}

interface CategoryOption {
  id: number;
  name: string;
}

interface SupplierOption {
  id: number;
  name: string;
}

export const ExpiryManagementPage: React.FC<{ onNavigate: (path: string) => void }> = ({ onNavigate }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const { isAllShopsMode } = useShopScope();
  const showShopCol = isOwner && isAllShopsMode;
  const base = isOwner ? '/owner' : '/seller';
  const { shopHeaders } = useTargetWriteShop();

  const [data, setData] = useState<ExpiryResponse | null>(null);
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);

  const [windowFilter, setWindowFilter] = useState<'all' | 'expired' | '7' | '30' | '60' | '90' | 'missing'>('30');
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [actionModal, setActionModal] = useState<{
    mode: 'quarantine' | 'write_off';
    batch: ExpiryBatchRow;
  } | null>(null);
  const [qty, setQty] = useState('1');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    Promise.all([
      apiFetch<{ categories: CategoryOption[] }>('/api/categories?status=all'),
      isOwner
        ? apiFetch<{ suppliers: SupplierOption[] }>('/api/suppliers?status=all&pageSize=200')
        : Promise.resolve({ suppliers: [] as SupplierOption[] }),
    ])
      .then(([cats, sups]) => {
        setCategories(cats.categories);
        setSuppliers(sups.suppliers);
      })
      .catch(() => {});
  }, [isOwner]);

  const loadExpiry = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        window: windowFilter,
        status: 'all',
        page: String(page),
        pageSize: '25',
      });
      if (search.trim()) qs.set('q', search.trim());
      if (categoryId) qs.set('categoryId', categoryId);
      if (supplierId) qs.set('supplierId', supplierId);

      const res = await apiFetch<ExpiryResponse>(`/api/inventory/expiry?${qs.toString()}`);
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load expiry monitor');
    } finally {
      setLoading(false);
    }
  }, [windowFilter, search, categoryId, supplierId, page]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadExpiry();
    }, 150);
    return () => clearTimeout(t);
  }, [loadExpiry]);

  const handleActionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionModal || submitting) return;
    let parsedQty: number;
    try {
      parsedQty = parseQuantityStrict(qty, {
        allowZero: false,
        max: actionModal.batch.remainingQuantity,
        label: 'Quantity',
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Quantity must be between 0.001 and ${formatQty(actionModal.batch.remainingQuantity)}.`
      );
      return;
    }
    if (!reason.trim()) {
      setError('Reason is required.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const { mode, batch } = actionModal;
      const actionHeaders = {
        ...(batch.shopId ? { 'X-Shop-Id': String(batch.shopId) } : {}),
        ...(shopHeaders || {}),
      };
      if (mode === 'quarantine') {
        await apiFetch(`/api/inventory/batches/${batch.id}/quarantine`, {
          method: 'POST',
          headers: actionHeaders,
          body: JSON.stringify({
            quantity: parsedQty,
            reason: reason.trim(),
            idempotencyKey: makeIdempotencyKey(`exp_q_${batch.id}`),
          }),
        });
        setSuccessMsg(`Quarantined ${formatQty(parsedQty)} unit(s) of ${batch.batchNumber}.`);
      } else {
        await apiFetch(`/api/inventory/batches/${batch.id}/write-off`, {
          method: 'POST',
          headers: actionHeaders,
          body: JSON.stringify({
            writeOffType: batch.effectiveStatus === 'expired' ? 'expired' : 'damaged',
            quantity: parsedQty,
            reason: reason.trim(),
            idempotencyKey: makeIdempotencyKey(`exp_wo_${batch.id}`),
          }),
        });
        setSuccessMsg(`Wrote off ${formatQty(parsedQty)} unit(s) from ${batch.batchNumber}.`);
      }
      setActionModal(null);
      await loadExpiry();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update batch');
    } finally {
      setSubmitting(false);
    }
  };

  const s = data?.summary;

  const colCount = (isOwner ? 8 : 6) + (showShopCol ? 1 : 0);

  return (
    <div className="space-y-5">
      <OwnerShopTabs label="Expiry by Shop" />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-slate-500 flex items-center gap-2">
          <CalendarClock className="h-4 w-4 text-slate-400" />
          <span>
            Shop Date (Asia/Karachi): <strong className="font-mono text-slate-800">{data?.todayYmd || '—'}</strong> ·
            Expired batches are automatically blocked from POS sales and restock returns.
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate(`${base}/inventory/batches`)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            All Batches
          </button>
          {isOwner && (
            <button
              type="button"
              disabled={exportingCsv}
              onClick={async () => {
                setExportingCsv(true);
                try {
                  await apiDownload('/api/exports/inventory_expiry', 'velacore-expiry-monitor.csv');
                } finally {
                  setExportingCsv(false);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {exportingCsv ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {exportingCsv ? 'Exporting...' : 'Export CSV'}
            </button>
          )}
        </div>
      </div>

      {/* Summary KPI Cards */}
      {s && (
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
          {[
            {
              key: 'expired' as const,
              label: 'Expired On Hand',
              value: `${s.expiredBatches} batch(es)`,
              sub:
                isOwner && s.expiredCostPaisa !== undefined
                  ? `${formatQty(s.expiredUnits)} units · ${formatPKR(s.expiredCostPaisa)}`
                  : `${formatQty(s.expiredUnits)} units`,
              tone: s.expiredBatches > 0 ? 'text-rose-700' : 'text-slate-900',
            },
            {
              key: '7' as const,
              label: 'Expiring ≤ 7 Days',
              value: `${s.within7DaysBatches} batch(es)`,
              sub:
                isOwner && s.within7DaysCostPaisa !== undefined
                  ? `${formatQty(s.within7DaysUnits)} units · ${formatPKR(s.within7DaysCostPaisa)}`
                  : `${formatQty(s.within7DaysUnits)} units`,
              tone: s.within7DaysBatches > 0 ? 'text-rose-700' : 'text-slate-900',
            },
            {
              key: '30' as const,
              label: 'Expiring ≤ 30 Days',
              value: `${s.within30DaysBatches} batch(es)`,
              sub:
                isOwner && s.within30DaysCostPaisa !== undefined
                  ? `${formatQty(s.within30DaysUnits)} units · ${formatPKR(s.within30DaysCostPaisa)}`
                  : `${formatQty(s.within30DaysUnits)} units`,
              tone: s.within30DaysBatches > 0 ? 'text-amber-700' : 'text-slate-900',
            },
            {
              key: '60' as const,
              label: 'Expiring ≤ 60 Days',
              value: `${s.within60DaysBatches} batch(es)`,
              sub: `${formatQty(s.within60DaysUnits)} units`,
              tone: 'text-slate-900',
            },
            {
              key: '90' as const,
              label: 'Expiring ≤ 90 Days',
              value: `${s.within90DaysBatches} batch(es)`,
              sub: `${formatQty(s.within90DaysUnits)} units`,
              tone: 'text-slate-900',
            },
            {
              key: 'missing' as const,
              label: 'Missing Expiry Date',
              value: `${s.missingExpiryBatches} batch(es)`,
              sub: 'Expiry-tracked SKUs',
              tone: s.missingExpiryBatches > 0 ? 'text-amber-700' : 'text-slate-900',
            },
          ].map((card) => (
            <button
              key={card.key}
              type="button"
              onClick={() => {
                setWindowFilter(card.key);
                setPage(1);
              }}
              className={`text-left rounded-xl border p-3.5 transition-colors ${
                windowFilter === card.key
                  ? 'border-blue-600 bg-blue-50/40'
                  : 'border-slate-200 bg-white hover:border-slate-300'
              }`}
            >
              <div className="text-xs font-medium text-slate-500">{card.label}</div>
              <div className={`mt-1 font-mono text-base font-semibold tabular-nums ${card.tone}`}>
                {card.value}
              </div>
              <div className="text-[11px] font-mono text-slate-500 mt-0.5 truncate">{card.sub}</div>
            </button>
          ))}
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}
      {successMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Window Tabs & Filters */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          {(
            [
              { key: 'expired', label: 'Expired' },
              { key: '7', label: '≤ 7 Days' },
              { key: '30', label: '≤ 30 Days' },
              { key: '60', label: '≤ 60 Days' },
              { key: '90', label: '≤ 90 Days' },
              { key: 'missing', label: 'Missing Expiry' },
              { key: 'all', label: 'All Non-Depleted' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => {
                setWindowFilter(tab.key);
                setPage(1);
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                windowFilter === tab.key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className={`grid grid-cols-1 ${isOwner ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-3`}>
          <div className="relative">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search batch #, product, or SKU..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 py-2 text-sm focus:bg-white focus:border-blue-600 focus:outline-none"
            />
          </div>

          <select
            value={categoryId}
            onChange={(e) => {
              setCategoryId(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
          >
            <option value="">All Categories</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          {isOwner && (
            <select
              value={supplierId}
              onChange={(e) => {
                setSupplierId(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
            >
              <option value="">All Suppliers</option>
              {suppliers.map((sup) => (
                <option key={sup.id} value={sup.id}>
                  {sup.name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Batch #</th>
                <th className="px-4 py-3">Product</th>
                {showShopCol && <th className="px-4 py-3">Shop</th>}
                {isOwner && <th className="px-4 py-3">Supplier</th>}
                <th className="px-4 py-3">Expiry Date</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Qty On Hand</th>
                {isOwner && <th className="px-4 py-3 text-right">Cost Value</th>}
                <th className="px-5 py-3 text-right">Quick Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <TableRowsSkeleton columns={colCount} rows={6} />
              ) : !data || data.items.length === 0 ? (
                <tr>
                  <td colSpan={colCount} className="px-5 py-10 text-center text-slate-500">
                    No batches found in this expiry window.
                  </td>
                </tr>
              ) : (
                data.items.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3 font-mono text-xs font-semibold text-slate-900">
                      {b.batchNumber}
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => onNavigate(`${base}/products/${b.productId}`)}
                        className="font-medium text-slate-900 hover:text-blue-700 text-left"
                      >
                        {b.productName}
                      </button>
                      <div className="text-xs font-mono text-slate-500">{b.sku}</div>
                    </td>
                    {showShopCol && (
                      <td className="px-4 py-3">
                        <ShopBadge shopId={b.shopId} shopCode={b.shopCode} shopName={b.shopName} compact />
                      </td>
                    )}
                    {isOwner && (
                      <td className="px-4 py-3 text-xs text-slate-600">{b.supplierName || '—'}</td>
                    )}
                    <td className="px-4 py-3 text-xs font-mono">
                      {b.expiryDate ? (
                        <div>
                          <div
                            className={
                              b.daysUntilExpiry !== null && b.daysUntilExpiry < 0
                                ? 'text-rose-700 font-semibold'
                                : 'text-amber-700 font-semibold'
                            }
                          >
                            {formatDateKarachi(b.expiryDate)}
                          </div>
                          {b.daysUntilExpiry !== null && (
                            <div className="text-[11px] text-slate-500">
                              {b.daysUntilExpiry < 0
                                ? `Expired ${Math.abs(b.daysUntilExpiry)}d ago`
                                : `${b.daysUntilExpiry}d remaining`}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-amber-700">Missing Expiry</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs capitalize">
                      <span
                        className={`font-medium ${
                          b.effectiveStatus === 'expired'
                            ? 'text-rose-700'
                            : b.effectiveStatus === 'quarantined'
                            ? 'text-amber-700'
                            : 'text-slate-700'
                        }`}
                      >
                        {b.effectiveStatus.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                      {formatQty(b.remainingQuantity)} <span className="text-xs text-slate-400">{b.unit}</span>
                    </td>
                    {isOwner && (
                      <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-900">
                        {formatPKR(b.remainingCostValuePaisa ?? 0)}
                      </td>
                    )}
                    <td className="px-5 py-3 text-right whitespace-nowrap">
                      {b.remainingQuantity > 0 && b.status !== 'written_off' && (
                        <div className="inline-flex items-center gap-1.5">
                          {b.status === 'active' && b.effectiveStatus !== 'expired' && (
                            <button
                              type="button"
                              onClick={() => {
                                setActionModal({ mode: 'quarantine', batch: b });
                                setQty(formatQty(b.remainingQuantity));
                                setReason('Expiry proximity review hold');
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100"
                            >
                              <Lock className="h-3 w-3" />
                              Quarantine
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setActionModal({ mode: 'write_off', batch: b });
                              setQty(formatQty(b.remainingQuantity));
                              setReason(
                                b.effectiveStatus === 'expired'
                                  ? 'Expired batch removed from shelf'
                                  : 'Expiry write-off'
                              );
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100"
                          >
                            <Trash2 className="h-3 w-3" />
                            Write Off
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {data && data.pagination.totalPages > 1 && (
          <div className="flex items-center justify-between px-5 py-3 border-t border-slate-200 text-xs text-slate-600">
            <span>
              Page {data.pagination.page} of {data.pagination.totalPages} · {data.pagination.total} batch(es)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="rounded border border-slate-200 px-2 py-1 hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                disabled={page >= data.pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="rounded border border-slate-200 px-2 py-1 hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {actionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <form
            onSubmit={handleActionSubmit}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle
                className={`h-5 w-5 ${actionModal.mode === 'write_off' ? 'text-rose-700' : 'text-amber-700'}`}
              />
              <h3 className="font-display text-base font-semibold text-slate-900">
                {actionModal.mode === 'write_off' ? 'Write Off Batch' : 'Quarantine Batch'}
              </h3>
            </div>
            <div className="text-xs text-slate-600">
              {actionModal.batch.productName} · Batch{' '}
              <strong className="font-mono">{actionModal.batch.batchNumber}</strong>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Quantity (Max {formatQty(actionModal.batch.remainingQuantity)})
              </label>
              <input
                type="number"
                required
                min={0.001}
                max={actionModal.batch.remainingQuantity}
                step="any"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Reason</label>
              <input
                type="text"
                required
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setActionModal(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className={`rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-60 ${
                  actionModal.mode === 'write_off'
                    ? 'bg-rose-700 hover:bg-rose-800'
                    : 'bg-amber-700 hover:bg-amber-800'
                }`}
              >
                {submitting ? 'Saving...' : 'Confirm'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
