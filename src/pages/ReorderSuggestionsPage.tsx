import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, Loader2, Search, ShoppingBag } from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { formatPKR } from '../lib/format.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useShopScope } from '../context/ShopScopeContext.tsx';
import { OwnerShopTabs, ShopBadge } from '../components/ShopBadge.tsx';
import { TableRowsSkeleton } from '../components/Loaders.tsx';
import {
  calcAmountPaisaForQty,
  compareQty,
  formatQty,
  parseQuantityStrict,
} from '../shared/catalog.ts';

interface ReorderSuggestion {
  productId: number;
  shopId?: number;
  shopCode?: string | null;
  shopName?: string | null;
  sku: string;
  name: string;
  brand: string | null;
  unit: string;
  categoryId: number | null;
  categoryName: string | null;
  saleableQty: number;
  onHandQty: number;
  expiredOnHandQty: number;
  quarantinedQty: number;
  minStockLevel: number;
  targetStockLevel: number;
  effectiveTarget: number;
  suggestedOrderQty: number;
  urgency: 'out_of_stock' | 'low_stock' | 'below_target';
  preferredSupplierId: number | null;
  preferredSupplierName: string | null;
  preferredSupplierPhone: string | null;
  lastPurchasePricePaisa?: number | null;
  lastPurchaseNumber?: string | null;
  referenceUnitCostPaisa?: number;
  estimatedLineCostPaisa?: number;
  sellingPricePaisa: number;
}

interface ReorderResponse {
  summary: {
    totalItemsNeedingReorder: number;
    outOfStockCount: number;
    lowStockCount: number;
    belowTargetCount: number;
    totalSuggestedUnits: number;
    estimatedOrderCostPaisa?: number;
  };
  suggestions: ReorderSuggestion[];
}

interface CategoryOption {
  id: number;
  name: string;
}

interface SupplierOption {
  id: number;
  name: string;
}

export const ReorderSuggestionsPage: React.FC<{ onNavigate: (path: string) => void }> = ({
  onNavigate,
}) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const { isAllShopsMode } = useShopScope();
  const showShopCol = isOwner && isAllShopsMode;
  const base = isOwner ? '/owner' : '/seller';

  const [data, setData] = useState<ReorderResponse | null>(null);
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);

  const [urgency, setUrgency] = useState<'all' | 'out_of_stock' | 'low_stock' | 'below_target'>('all');
  const [categoryId, setCategoryId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [search, setSearch] = useState('');

  const [selectedIds, setSelectedIds] = useState<Record<number, boolean>>({});
  const [qtyOverrides, setQtyOverrides] = useState<Record<number, number>>({});
  const [qtyDrafts, setQtyDrafts] = useState<Record<number, string>>({});

  const [loading, setLoading] = useState(true);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      apiFetch<{ categories: CategoryOption[] }>('/api/categories?status=all'),
      apiFetch<{ suppliers: SupplierOption[] }>('/api/suppliers?status=active&pageSize=200'),
    ])
      .then(([cats, sups]) => {
        setCategories(cats.categories);
        setSuppliers(sups.suppliers);
      })
      .catch(() => {});
  }, []);

  const loadSuggestions = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ urgency });
      if (search.trim()) qs.set('q', search.trim());
      if (categoryId) qs.set('categoryId', categoryId);
      if (supplierId) qs.set('supplierId', supplierId);

      const res = await apiFetch<ReorderResponse>(`/api/inventory/reorder-suggestions?${qs.toString()}`);
      setData(res);
      setQtyOverrides((prev) => {
        const next = { ...prev };
        for (const item of res.suggestions) {
          if (next[item.productId] === undefined) {
            next[item.productId] = item.suggestedOrderQty;
          }
        }
        return next;
      });
      setQtyDrafts((prev) => {
        const next = { ...prev };
        for (const item of res.suggestions) {
          if (next[item.productId] === undefined) {
            next[item.productId] = formatQty(item.suggestedOrderQty);
          }
        }
        return next;
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load reorder suggestions');
    } finally {
      setLoading(false);
    }
  }, [urgency, search, categoryId, supplierId]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadSuggestions();
    }, 150);
    return () => clearTimeout(t);
  }, [loadSuggestions]);

  const selectedItems = useMemo(() => {
    if (!data) return [];
    return data.suggestions.filter((s) => selectedIds[s.productId]);
  }, [data, selectedIds]);

  const buildDraftPurchaseUrl = (items: ReorderSuggestion[]) => {
    if (items.length === 0) return;
    const itemTokens = items.map((i) => {
      const rawQty = qtyOverrides[i.productId] ?? i.suggestedOrderQty;
      const safeQty = compareQty(rawQty, 0) > 0 ? rawQty : 1;
      return `${i.productId}:${formatQty(safeQty)}`;
    });
    const supIds = Array.from(
      new Set(items.map((i) => i.preferredSupplierId).filter((v): v is number => v !== null))
    );
    const params = new URLSearchParams();
    if (supIds.length === 1) {
      params.set('supplierId', String(supIds[0]));
    } else if (supplierId) {
      params.set('supplierId', supplierId);
    }
    params.set('items', itemTokens.join(','));
    onNavigate(`${base}/purchases/new?${params.toString()}`);
  };

  const s = data?.summary;

  const colCount = (isOwner ? 9 : 7) + (showShopCol ? 1 : 0);

  return (
    <div className="space-y-5">
      <OwnerShopTabs label="Reorder by Shop" />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-500">
          Reorder suggestions are based on <strong>saleable stock</strong> (excluding expired &amp;
          quarantined units) vs. Min Stock &amp; Target Stock levels. Selecting items pre-fills a Draft Purchase for your review.
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={selectedItems.length === 0}
            onClick={() => buildDraftPurchaseUrl(selectedItems)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
          >
            <ShoppingBag className="h-3.5 w-3.5" />
            Draft Purchase ({selectedItems.length} selected)
          </button>
          {isOwner && (
            <button
              type="button"
              disabled={exportingCsv}
              onClick={async () => {
                setExportingCsv(true);
                try {
                  await apiDownload('/api/exports/reorder_suggestions', 'velacore-reorder-suggestions.csv');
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

      {s && (
        <div className={`grid grid-cols-2 ${isOwner ? 'md:grid-cols-5' : 'md:grid-cols-4'} gap-3`}>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <div className="text-xs text-slate-500">Items Needing Reorder</div>
            <div className="mt-1 font-mono text-lg font-semibold text-slate-900">{s.totalItemsNeedingReorder}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <div className="text-xs text-slate-500">Out of Stock</div>
            <div className="mt-1 font-mono text-lg font-semibold text-rose-700">{s.outOfStockCount}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <div className="text-xs text-slate-500">Low Stock</div>
            <div className="mt-1 font-mono text-lg font-semibold text-amber-700">{s.lowStockCount}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <div className="text-xs text-slate-500">Suggested Units</div>
            <div className="mt-1 font-mono text-lg font-semibold text-slate-900">
              {formatQty(s.totalSuggestedUnits, { grouped: true })}
            </div>
          </div>
          {isOwner && s.estimatedOrderCostPaisa !== undefined && (
            <div className="rounded-xl border border-slate-200 bg-white p-3.5">
              <div className="text-xs text-slate-500">Est. Reorder Cost</div>
              <div className="mt-1 font-mono text-lg font-semibold text-blue-700">
                {formatPKR(s.estimatedOrderCostPaisa)}
              </div>
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="relative">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, SKU, or brand..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 py-2 text-sm focus:bg-white focus:border-blue-600 focus:outline-none"
          />
        </div>
        <select
          value={urgency}
          onChange={(e) => setUrgency(e.target.value as typeof urgency)}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
        >
          <option value="all">All Urgency Levels</option>
          <option value="out_of_stock">Out of Stock Only</option>
          <option value="low_stock">Low Stock Only</option>
          <option value="below_target">Below Target Stock</option>
        </select>
        <select
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
        >
          <option value="">All Categories</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          value={supplierId}
          onChange={(e) => setSupplierId(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
        >
          <option value="">All Preferred Suppliers</option>
          {suppliers.map((sup) => (
            <option key={sup.id} value={sup.id}>
              {sup.name}
            </option>
          ))}
        </select>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 w-10">
                  <input
                    type="checkbox"
                    aria-label="Select all reorder items"
                    checked={
                      Boolean(data?.suggestions.length) &&
                      data!.suggestions.every((sRow) => selectedIds[sRow.productId])
                    }
                    onChange={(e) => {
                      if (!data) return;
                      const next: Record<number, boolean> = {};
                      for (const item of data.suggestions) {
                        next[item.productId] = e.target.checked;
                      }
                      setSelectedIds(next);
                    }}
                    className="rounded border-slate-300"
                  />
                </th>
                <th className="px-4 py-3">Product</th>
                {showShopCol && <th className="px-4 py-3">Shop</th>}
                <th className="px-4 py-3">Urgency</th>
                <th className="px-4 py-3 text-right">Saleable / Min / Target</th>
                <th className="px-4 py-3">{isOwner ? 'Preferred / Last Supplier' : 'Preferred Supplier'}</th>
                {isOwner && <th className="px-4 py-3 text-right">Ref. Unit Cost</th>}
                <th className="px-4 py-3 text-center">Order Qty</th>
                {isOwner && <th className="px-4 py-3 text-right">Est. Total</th>}
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <TableRowsSkeleton columns={colCount} rows={6} />
              ) : !data || data.suggestions.length === 0 ? (
                <tr>
                  <td colSpan={colCount} className="px-5 py-10 text-center text-slate-500">
                    All active products meet their configured stock thresholds.
                  </td>
                </tr>
              ) : (
                data.suggestions.map((row) => {
                  const orderQty = qtyOverrides[row.productId] ?? row.suggestedOrderQty;
                  const estCost = calcAmountPaisaForQty(row.referenceUnitCostPaisa ?? 0, orderQty);
                  return (
                    <tr key={row.productId} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <input
                          type="checkbox"
                          checked={Boolean(selectedIds[row.productId])}
                          onChange={(e) =>
                            setSelectedIds((prev) => ({
                              ...prev,
                              [row.productId]: e.target.checked,
                            }))
                          }
                          className="rounded border-slate-300"
                        />
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => onNavigate(`${base}/products/${row.productId}`)}
                          className="font-medium text-slate-900 hover:text-blue-700 text-left"
                        >
                          {row.name}
                        </button>
                        <div className="text-xs font-mono text-slate-500">
                          {row.sku} · {row.categoryName || 'Uncategorized'}
                        </div>
                      </td>
                      {showShopCol && (
                        <td className="px-4 py-3">
                          <ShopBadge shopId={row.shopId} shopCode={row.shopCode} shopName={row.shopName} compact />
                        </td>
                      )}
                      <td className="px-4 py-3 text-xs">
                        {row.urgency === 'out_of_stock' ? (
                          <span className="inline-flex rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 font-medium text-rose-800">
                            Out of Stock
                          </span>
                        ) : row.urgency === 'low_stock' ? (
                          <span className="inline-flex rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 font-medium text-amber-800">
                            Low Stock
                          </span>
                        ) : (
                          <span className="inline-flex rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 font-medium text-blue-800">
                            Below Target
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">
                        <div className="font-semibold text-slate-900">
                          {formatQty(row.saleableQty)} / {formatQty(row.minStockLevel)} / {formatQty(row.effectiveTarget)} {row.unit}
                        </div>
                        {(row.expiredOnHandQty > 0 || row.quarantinedQty > 0) && (
                          <div className="text-[11px] text-rose-600">
                            {row.expiredOnHandQty > 0 ? `${formatQty(row.expiredOnHandQty)} exp` : ''}
                            {row.expiredOnHandQty > 0 && row.quarantinedQty > 0 ? ' · ' : ''}
                            {row.quarantinedQty > 0 ? `${formatQty(row.quarantinedQty)} quar` : ''}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        <div>{row.preferredSupplierName || 'No preferred supplier'}</div>
                        {isOwner && row.lastPurchaseNumber && (
                          <div className="font-mono text-[11px] text-slate-400">
                            Last: {row.lastPurchaseNumber}
                          </div>
                        )}
                      </td>
                      {isOwner && (
                        <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-700">
                          {formatPKR(row.referenceUnitCostPaisa ?? 0)}
                        </td>
                      )}
                      <td className="px-4 py-3 text-center">
                        <input
                          type="number"
                          min={0.001}
                          max={1000000}
                          step="any"
                          value={qtyDrafts[row.productId] ?? formatQty(orderQty)}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setQtyDrafts((prev) => ({ ...prev, [row.productId]: raw }));
                            try {
                              const parsed = parseQuantityStrict(raw, { allowZero: false });
                              setQtyOverrides((prev) => ({ ...prev, [row.productId]: parsed }));
                            } catch {
                              // allow intermediate decimal input
                            }
                          }}
                          onBlur={() => {
                            const raw = (qtyDrafts[row.productId] ?? '').trim();
                            try {
                              const parsed = parseQuantityStrict(raw, { allowZero: false });
                              setQtyOverrides((prev) => ({ ...prev, [row.productId]: parsed }));
                              setQtyDrafts((prev) => ({ ...prev, [row.productId]: formatQty(parsed) }));
                            } catch {
                              const fallback = row.suggestedOrderQty > 0 ? row.suggestedOrderQty : 1;
                              setQtyOverrides((prev) => ({ ...prev, [row.productId]: fallback }));
                              setQtyDrafts((prev) => ({ ...prev, [row.productId]: formatQty(fallback) }));
                            }
                          }}
                          className="w-24 rounded-lg border border-slate-300 px-2 py-1 text-center font-mono text-xs tabular-nums"
                        />
                      </td>
                      {isOwner && (
                        <td className="px-4 py-3 text-right font-mono text-xs font-semibold tabular-nums text-slate-900">
                          {formatPKR(estCost)}
                        </td>
                      )}
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => buildDraftPurchaseUrl([row])}
                          className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100"
                        >
                          <ShoppingBag className="h-3 w-3" />
                          Draft PO
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
