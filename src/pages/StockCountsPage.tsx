import React, { useCallback, useEffect, useState } from 'react';
import {
  ClipboardCheck,
  Download,
  Loader2,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi, makeIdempotencyKey } from '../lib/format.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { isPathPending, useNavigationStatus } from '../context/NavigationContext.tsx';
import { useShopScope } from '../context/ShopScopeContext.tsx';
import { TargetShopBanner, useTargetWriteShop } from '../components/OwnerWriteShopSelector.tsx';
import { OwnerShopTabs, ShopBadge } from '../components/ShopBadge.tsx';
import { TableRowsSkeleton } from '../components/Loaders.tsx';

interface StockCountRow {
  id: number;
  shopId?: number;
  shopCode?: string | null;
  shopName?: string | null;
  countNumber: string;
  status: 'in_progress' | 'completed' | 'cancelled';
  scopeType: 'full' | 'category' | 'custom';
  categoryId: number | null;
  categoryName: string | null;
  notes: string | null;
  startedByName: string | null;
  startedAt: string;
  completedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  totalLines: number;
  countedLines: number;
  varianceLines: number;
  netVarianceQty: number;
}

interface CategoryOption {
  id: number;
  name: string;
}

interface ProductOption {
  id: number;
  name: string;
  sku: string;
  currentQty: number;
}

export const StockCountsPage: React.FC<{ onNavigate: (path: string) => void }> = ({ onNavigate }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const { isAllShopsMode } = useShopScope();
  const showShopCol = isOwner && isAllShopsMode;
  const base = isOwner ? '/owner' : '/seller';
  const { overrideShopId, setOverrideShopId, shopHeaders, needsSelection } = useTargetWriteShop();

  const [counts, setCounts] = useState<StockCountRow[]>([]);
  const [statusFilter, setStatusFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Start Stock Count modal
  const [createOpen, setCreateOpen] = useState(false);
  const [scopeType, setScopeType] = useState<'full' | 'category' | 'custom'>('full');
  const [categoryId, setCategoryId] = useState('');
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [products, setProducts] = useState<ProductOption[]>([]);
  const [productSearch, setProductSearch] = useState('');
  const [selectedProductIds, setSelectedProductIds] = useState<Record<number, boolean>>({});
  const [notes, setNotes] = useState('');
  const [creating, setCreating] = useState(false);
  const [openingModalRefs, setOpeningModalRefs] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const { isNavigating, pendingPath } = useNavigationStatus();

  const loadCounts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ stockCounts: StockCountRow[] }>(
        `/api/inventory/stock-counts?status=${encodeURIComponent(statusFilter)}&page=1&pageSize=50`
      );
      setCounts(res.stockCounts);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load stock counts');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void loadCounts();
  }, [loadCounts]);

  const openCreateModal = async () => {
    setCreateOpen(true);
    setOpeningModalRefs(true);
    setError(null);
    try {
      const [cats, prods] = await Promise.all([
        apiFetch<{ categories: CategoryOption[] }>('/api/categories?status=active', {
          headers: shopHeaders,
        }),
        apiFetch<{ products: ProductOption[] }>('/api/products?status=active&pageSize=200', {
          headers: shopHeaders,
        }),
      ]);
      setCategories(cats.categories);
      setProducts(prods.products);
    } catch {
      // non-blocking
    } finally {
      setOpeningModalRefs(false);
    }
  };

  const handleExportCsv = async () => {
    if (exportingCsv) return;
    setExportingCsv(true);
    setError(null);
    try {
      await apiDownload('/api/exports/stock_counts', 'velacore-stock-counts.csv');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to export stock counts CSV');
    } finally {
      setExportingCsv(false);
    }
  };

  const handleStartCount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    if (needsSelection) {
      setError('Select a target branch shop first.');
      return;
    }
    setError(null);
    const chosenIds = Object.entries(selectedProductIds)
      .filter(([, checked]) => checked)
      .map(([id]) => Number(id));

    if (scopeType === 'category' && !categoryId) {
      setError('Select a category for a category-scoped stock count.');
      return;
    }
    if (scopeType === 'custom' && chosenIds.length === 0) {
      setError('Select at least one product for a custom stock count.');
      return;
    }

    setCreating(true);
    try {
      const res = await apiFetch<{ stockCount: { id: number } }>('/api/inventory/stock-counts', {
        method: 'POST',
        headers: shopHeaders,
        body: JSON.stringify({
          scopeType,
          categoryId: scopeType === 'category' ? Number(categoryId) : null,
          productIds: scopeType === 'custom' ? chosenIds : undefined,
          notes: notes.trim() || null,
          idempotencyKey: makeIdempotencyKey('sc'),
        }),
      });
      setCreateOpen(false);
      onNavigate(`${base}/inventory/stock-counts/${res.stockCount.id}`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to start stock count');
    } finally {
      setCreating(false);
    }
  };

  const filteredProducts = products.filter((p) => {
    if (!productSearch.trim()) return true;
    const q = productSearch.trim().toLowerCase();
    return p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q);
  });

  const colCount = 8 + (showShopCol ? 1 : 0);

  return (
    <div className="space-y-5">
      <TargetShopBanner
        label="Stock Count Branch Scope"
        overrideShopId={overrideShopId}
        setOverrideShopId={setOverrideShopId}
      />
      <OwnerShopTabs label="Stock Counts by Shop" />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {(
            [
              { key: 'all', label: 'All Sessions' },
              { key: 'in_progress', label: 'In Progress' },
              { key: 'completed', label: 'Completed' },
              { key: 'cancelled', label: 'Cancelled' },
            ] as const
          ).map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setStatusFilter(t.key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                statusFilter === t.key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {isOwner && (
            <button
              type="button"
              disabled={exportingCsv}
              onClick={() => void handleExportCsv()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {exportingCsv ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
                  Exporting...
                </>
              ) : (
                <>
                  <Download className="h-3.5 w-3.5" />
                  Export CSV
                </>
              )}
            </button>
          )}
          <button
            type="button"
            disabled={needsSelection || openingModalRefs}
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
          >
            {openingModalRefs ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            )}
            Start Physical Stock Count
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Count #</th>
                {showShopCol && <th className="px-4 py-3">Shop</th>}
                <th className="px-4 py-3">Scope</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Progress</th>
                <th className="px-4 py-3 text-right">Variance Lines</th>
                <th className="px-4 py-3 text-right">Net Variance</th>
                <th className="px-4 py-3">Started By / Time (PKT)</th>
                <th className="px-5 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <TableRowsSkeleton columns={colCount} rows={5} />
              ) : counts.length === 0 ? (
                <tr>
                  <td colSpan={colCount} className="px-5 py-10 text-center text-slate-500">
                    No physical stock count sessions found. Click &quot;Start Physical Stock Count&quot; to begin an audit.
                  </td>
                </tr>
              ) : (
                counts.map((sc) => (
                  <tr
                    key={sc.id}
                    onClick={() => onNavigate(`${base}/inventory/stock-counts/${sc.id}`)}
                    className="hover:bg-slate-50 cursor-pointer"
                  >
                    <td className="px-5 py-3 font-mono text-xs font-semibold text-blue-700">
                      {sc.countNumber}
                    </td>
                    {showShopCol && (
                      <td className="px-4 py-3">
                        <ShopBadge shopId={sc.shopId} shopCode={sc.shopCode} shopName={sc.shopName} compact />
                      </td>
                    )}
                    <td className="px-4 py-3 text-xs text-slate-700 capitalize">
                      {sc.scopeType === 'category' && sc.categoryName
                        ? `Category: ${sc.categoryName}`
                        : `${sc.scopeType} Inventory`}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${
                          sc.status === 'completed'
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                            : sc.status === 'in_progress'
                            ? 'border-amber-200 bg-amber-50 text-amber-800'
                            : 'border-slate-200 bg-slate-100 text-slate-600'
                        }`}
                      >
                        {sc.status.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-700">
                      {sc.countedLines} / {sc.totalLines} lines
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">
                      {sc.varianceLines}
                    </td>
                    <td
                      className={`px-4 py-3 text-right font-mono text-xs font-semibold tabular-nums ${
                        sc.netVarianceQty > 0
                          ? 'text-emerald-700'
                          : sc.netVarianceQty < 0
                          ? 'text-rose-700'
                          : 'text-slate-600'
                      }`}
                    >
                      {sc.netVarianceQty > 0 ? `+${sc.netVarianceQty}` : sc.netVarianceQty}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      <div>{sc.startedByName || 'Owner'}</div>
                      <div className="text-[11px] font-mono text-slate-400">
                        {formatDateTimeKarachi(sc.startedAt)}
                      </div>
                    </td>
                    <td className="px-5 py-3 text-right">
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-blue-700">
                        {isPathPending(`${base}/inventory/stock-counts/${sc.id}`, pendingPath, isNavigating) ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Opening...
                          </>
                        ) : (
                          <>
                            <ClipboardCheck className="h-3.5 w-3.5" />
                            {sc.status === 'in_progress' ? 'Continue Count' : 'View Audit'}
                          </>
                        )}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <form
            onSubmit={handleStartCount}
            className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Start Physical Stock Count Session
              </h3>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500">
              Starting a session freezes expected batch quantities at this exact moment and alerts you if POS sales or purchases change stock before completion.
            </p>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">Audit Scope</label>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'full', label: 'Full Shop' },
                    { id: 'category', label: 'By Category' },
                    { id: 'custom', label: 'Selected SKUs' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setScopeType(opt.id)}
                    className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                      scopeType === opt.id
                        ? 'border-blue-600 bg-blue-50 text-blue-700'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {scopeType === 'category' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                <select
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="">-- Choose Category --</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {scopeType === 'custom' && (
              <div className="space-y-2">
                <div className="relative">
                  <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                    placeholder="Filter products..."
                    className="w-full rounded-lg border border-slate-200 pl-8 pr-3 py-1.5 text-xs"
                  />
                </div>
                <div className="max-h-44 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                  {filteredProducts.map((p) => (
                    <label
                      key={p.id}
                      className="flex items-center justify-between px-3 py-2 text-xs hover:bg-slate-50 cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={Boolean(selectedProductIds[p.id])}
                          onChange={(e) =>
                            setSelectedProductIds((prev) => ({
                              ...prev,
                              [p.id]: e.target.checked,
                            }))
                          }
                          className="rounded border-slate-300"
                        />
                        <span className="font-medium text-slate-800">{p.name}</span>
                        <span className="font-mono text-slate-400">({p.sku})</span>
                      </span>
                      <span className="font-mono text-slate-500">{p.currentQty} on hand</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Session Notes (Optional)</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Monthly skincare shelf verification"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
              >
                {creating ? 'Starting Session...' : 'Start Count Session'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
