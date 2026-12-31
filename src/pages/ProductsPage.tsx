import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ChevronLeft,
  ChevronRight,
  Download,
  Edit2,
  Loader2,
  Package,
  PackagePlus,
  Plus,
  RotateCcw,
  Search,
  Store,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { isPathPending, useNavigationStatus } from '../context/NavigationContext.tsx';
import { useShopScope } from '../context/ShopScopeContext.tsx';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { formatPKR } from '../lib/format.ts';
import { compareQty, formatQty } from '../shared/catalog.ts';
import { MobileCardsSkeleton, TableRowsSkeleton } from '../components/Loaders.tsx';
import { OwnerShopTabs, ShopBadge, groupRowsByShop } from '../components/ShopBadge.tsx';
import { AddStockModal, type AddStockTarget } from '../components/AddStockModal.tsx';

interface ProductRow {
  id: number;
  shopId?: number | null;
  shopCode?: string | null;
  shopName?: string | null;
  sku: string;
  barcode: string | null;
  name: string;
  categoryId: number | null;
  categoryName: string | null;
  brand: string | null;
  imageUrl: string | null;
  unit: string;
  purchasePricePaisa?: number;
  sellingPricePaisa: number;
  currentQty: number;
  minStockLevel: number;
  status: string;
}

interface PaginationMeta {
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

interface CategoryOption {
  id: number;
  name: string;
  status?: string;
}

const PAGE_SIZE = 30;

export const ProductsPage: React.FC<{
  onNavigate: (path: string) => void;
  initialQuery?: string;
}> = ({ onNavigate, initialQuery = '' }) => {
  const { user } = useAuth();
  const { isAllShopsMode, setSelectedShopId, selectedShop } = useShopScope();
  const isOwner = user?.role === 'owner';

  const [products, setProducts] = useState<ProductRow[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta>({
    total: 0,
    page: 1,
    pageSize: PAGE_SIZE,
    totalPages: 1,
  });
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [search, setSearch] = useState(initialQuery);
  const [appliedSearch, setAppliedSearch] = useState(initialQuery);
  const [categoryId, setCategoryId] = useState('');
  const [stockFilter, setStockFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('active');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<ProductRow | null>(null);
  const [addStockTarget, setAddStockTarget] = useState<AddStockTarget | null>(null);
  const [actionBusyId, setActionBusyId] = useState<number | null>(null);
  const [openingEditId, setOpeningEditId] = useState<number | null>(null);
  const [openingAddProduct, setOpeningAddProduct] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const { isNavigating, pendingPath } = useNavigationStatus();

  const detailBase = isOwner ? '/owner/products' : '/seller/products';
  const addProductPath = `${detailBase}/new`;
  const isAddingProductLoading =
    openingAddProduct || isPathPending(addProductPath, pendingPath, isNavigating);
  const showShopGrouping = isOwner && isAllShopsMode;

  const openProductEdit = useCallback(
    (productId: number) => {
      if (openingEditId !== null || openingAddProduct) return;
      setOpeningEditId(productId);
      onNavigate(`${detailBase}/${productId}`);
    },
    [detailBase, onNavigate, openingAddProduct, openingEditId]
  );

  const openAddProduct = useCallback(() => {
    if (openingAddProduct || openingEditId !== null) return;
    setOpeningAddProduct(true);
    onNavigate(addProductPath);
  }, [addProductPath, onNavigate, openingAddProduct, openingEditId]);

  const handleExportCsv = async () => {
    if (exportingCsv) return;
    setExportingCsv(true);
    setError(null);
    try {
      await apiDownload('/api/exports/products', 'velacore-products.csv');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to export products CSV');
    } finally {
      setExportingCsv(false);
    }
  };
  const shopGroups = useMemo(() => groupRowsByShop(products), [products]);

  const loadProducts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        stock: stockFilter,
        status: isOwner ? statusFilter : 'active',
        page: String(page),
        pageSize: String(PAGE_SIZE),
      });
      if (appliedSearch.trim()) params.set('q', appliedSearch.trim());
      if (categoryId) params.set('categoryId', categoryId);

      const res = await apiFetch<{ products: ProductRow[]; pagination: PaginationMeta }>(
        `/api/products?${params.toString()}`
      );
      setProducts(res.products);
      if (res.pagination) {
        setPagination(res.pagination);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load products');
    } finally {
      setLoading(false);
    }
  }, [appliedSearch, categoryId, isOwner, page, statusFilter, stockFilter]);

  useEffect(() => {
    const statusParam = isOwner ? 'all' : 'active';
    apiFetch<{ categories: CategoryOption[] }>(`/api/categories?status=${statusParam}`)
      .then((r) => setCategories(r.categories))
      .catch(() => {});
  }, [isOwner]);

  useEffect(() => {
    loadProducts();
  }, [loadProducts]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setAppliedSearch(search);
  };

  const executeStatusChange = async (product: ProductRow) => {
    if (!isOwner) return;
    const isArchived = product.status === 'archived';
    const endpoint = isArchived
      ? `/api/products/${product.id}/restore`
      : `/api/products/${product.id}/archive`;
    setActionBusyId(product.id);
    setError(null);
    setNotice(null);
    try {
      await apiFetch(endpoint, { method: 'POST' });
      setConfirmTarget(null);
      setNotice(
        isArchived
          ? `Restored "${product.name}" to active catalog.`
          : `Archived "${product.name}". Historical sales and stock records are preserved.`
      );
      await loadProducts();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update product status');
    } finally {
      setActionBusyId(null);
    }
  };

  const startItem = pagination.total === 0 ? 0 : (pagination.page - 1) * pagination.pageSize + 1;
  const endItem = Math.min(pagination.total, pagination.page * pagination.pageSize);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="font-display text-lg font-semibold text-slate-900">Products</h2>
            {isOwner && selectedShop && (
              <ShopBadge
                shopId={selectedShop.id}
                shopCode={selectedShop.code}
                shopName={selectedShop.name}
              />
            )}
          </div>
          <p className="text-xs text-slate-500">
            {isOwner
              ? isAllShopsMode
                ? 'Products are grouped clearly by branch shop below. Select a shop tab to focus on one branch.'
                : `Managing products strictly in ${selectedShop?.name || 'selected branch'}.`
              : 'Update safe product details (name, image, barcode, description) and add newly received stock. Prices, SKU, and deletion are Owner-only.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isOwner && (
            <button
              type="button"
              disabled={exportingCsv || isAddingProductLoading}
              onClick={() => void handleExportCsv()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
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
            disabled={isAddingProductLoading || openingEditId !== null}
            onClick={openAddProduct}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-75"
          >
            {isAddingProductLoading ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Opening...
              </>
            ) : (
              <>
                <Plus className="h-3.5 w-3.5" />
                Add Product
              </>
            )}
          </button>
        </div>
      </div>

      {isOwner && <OwnerShopTabs label="Shop Products" />}

      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <form
          onSubmit={handleSearchSubmit}
          className={`grid grid-cols-1 sm:grid-cols-2 ${
            isOwner ? 'lg:grid-cols-6' : 'lg:grid-cols-5'
          } gap-3`}
        >
          <div className="relative sm:col-span-2 flex gap-2">
            <div className="relative flex-1">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearch(val);
                  if (!val.trim() && appliedSearch) {
                    setPage(1);
                    setAppliedSearch('');
                  }
                }}
                placeholder="Search name, SKU, barcode, or brand..."
                className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-xs focus:border-blue-600 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              Search
            </button>
          </div>

          <select
            value={categoryId}
            onChange={(e) => {
              setPage(1);
              setCategoryId(e.target.value);
            }}
            aria-label="Filter by category"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          >
            <option value="">All Categories</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.status === 'archived' ? ' (Archived)' : ''}
              </option>
            ))}
          </select>

          <select
            value={stockFilter}
            onChange={(e) => {
              setPage(1);
              setStockFilter(e.target.value);
            }}
            aria-label="Filter by stock availability"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          >
            <option value="all">All Stock Levels</option>
            <option value="in">In Stock</option>
            <option value="low">Low Stock</option>
            <option value="out">Out of Stock</option>
          </select>

          {isOwner && (
            <select
              value={statusFilter}
              onChange={(e) => {
                setPage(1);
                setStatusFilter(e.target.value);
              }}
              aria-label="Filter by product status"
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
            >
              <option value="active">Active Products</option>
              <option value="archived">Archived</option>
              <option value="all">All Statuses</option>
            </select>
          )}
        </form>
      </div>

      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          {notice}
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 flex items-center justify-between gap-3">
          <span>{error}</span>
          <button
            type="button"
            onClick={loadProducts}
            className="rounded-md border border-rose-300 bg-white px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50"
          >
            Retry
          </button>
        </div>
      )}

      {/* Desktop Table */}
      <div className="hidden md:block rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Product</th>
                {isOwner && isAllShopsMode && <th className="px-4 py-3">Shop</th>}
                <th className="px-4 py-3">SKU / Barcode</th>
                <th className="px-4 py-3">Category</th>
                <th className="px-4 py-3">Brand</th>
                {isOwner && <th className="px-4 py-3 text-right">Purchase Price</th>}
                <th className="px-4 py-3 text-right">Selling Price</th>
                <th className="px-4 py-3 text-right">Availability</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <TableRowsSkeleton columns={isOwner ? (isAllShopsMode ? 10 : 9) : 8} rows={6} />
              ) : products.length === 0 ? (
                <tr>
                  <td
                    colSpan={isOwner ? (isAllShopsMode ? 10 : 9) : 8}
                    className="px-5 py-10 text-center text-slate-500"
                  >
                    No matching products found.
                  </td>
                </tr>
              ) : (
                (showShopGrouping ? shopGroups : [{ key: 'single', shopId: null, shopCode: null, shopName: null, label: '', items: products }]).map(
                  (grp) => (
                    <React.Fragment key={grp.key}>
                      {showShopGrouping && (
                        <tr className="bg-blue-50/70 border-y border-blue-200/80">
                          <td colSpan={10} className="px-5 py-2.5">
                            <div className="flex items-center justify-between gap-3">
                              <div className="flex items-center gap-2 text-xs font-semibold text-blue-950">
                                <Store className="h-3.5 w-3.5 text-blue-700" />
                                <span className="font-mono">{grp.shopCode || `#${grp.shopId ?? '?'}`}</span>
                                <span>· {grp.shopName || grp.label}</span>
                                <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-medium text-blue-800">
                                  {grp.items.length} {grp.items.length === 1 ? 'product' : 'products'}
                                </span>
                              </div>
                              {grp.shopId && (
                                <button
                                  type="button"
                                  onClick={() => setSelectedShopId(grp.shopId!)}
                                  className="text-[11px] font-medium text-blue-700 hover:underline"
                                >
                                  Open only this shop →
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                      {grp.items.map((p) => {
                        const isOut = compareQty(p.currentQty, 0) <= 0;
                        const isLow =
                          compareQty(p.currentQty, 0) > 0 &&
                          compareQty(p.currentQty, p.minStockLevel) <= 0;
                        return (
                          <tr
                            key={p.id}
                            onClick={() => openProductEdit(p.id)}
                            className={`hover:bg-slate-50 cursor-pointer ${
                              openingEditId === p.id ? 'bg-blue-50/50' : ''
                            }`}
                          >
                            <td className="px-5 py-3">
                              <div className="flex items-center gap-3">
                                {p.imageUrl ? (
                                  <img
                                    src={p.imageUrl}
                                    alt={p.name}
                                    referrerPolicy="no-referrer"
                                    className="h-10 w-10 rounded-lg object-cover border border-slate-200 shrink-0"
                                  />
                                ) : (
                                  <div className="h-10 w-10 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0">
                                    <Package className="h-4 w-4 text-slate-400" />
                                  </div>
                                )}
                                <div>
                                  <div className="font-medium text-slate-900">{p.name}</div>
                                  <div className="text-xs text-slate-500">{p.unit}</div>
                                </div>
                              </div>
                            </td>
                            {isOwner && isAllShopsMode && (
                              <td className="px-4 py-3">
                                <ShopBadge
                                  shopId={p.shopId}
                                  shopCode={p.shopCode}
                                  shopName={p.shopName}
                                  compact
                                />
                              </td>
                            )}
                            <td className="px-4 py-3 font-mono text-xs text-slate-600">
                              <div>{p.sku}</div>
                              {p.barcode && <div className="text-slate-400">{p.barcode}</div>}
                            </td>
                            <td className="px-4 py-3 text-slate-600 text-xs">
                              {p.categoryName || 'Uncategorized'}
                            </td>
                            <td className="px-4 py-3 text-slate-600 text-xs">{p.brand || '—'}</td>
                            {isOwner && (
                              <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">
                                {formatPKR(p.purchasePricePaisa ?? 0)}
                              </td>
                            )}
                            <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                              {formatPKR(p.sellingPricePaisa)}
                            </td>
                            <td className="px-4 py-3 text-right font-mono tabular-nums text-xs">
                              {isOut ? (
                                <span className="inline-flex items-center gap-1.5">
                                  <span className="rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-rose-700">
                                    SOLD OUT
                                  </span>
                                  <span className="text-slate-400">/ min {formatQty(p.minStockLevel)}</span>
                                </span>
                              ) : (
                                <>
                                  <span className={isLow ? 'text-amber-700 font-semibold' : 'text-slate-900'}>
                                    {formatQty(p.currentQty)}
                                  </span>
                                  <span className="text-slate-400"> / min {formatQty(p.minStockLevel)}</span>
                                </>
                              )}
                            </td>
                            <td className="px-4 py-3 text-xs">
                              <span
                                className={
                                  p.status === 'active'
                                    ? 'font-medium text-emerald-700'
                                    : 'font-medium text-slate-400'
                                }
                              >
                                {p.status === 'active' ? 'Active' : 'Archived'}
                              </span>
                            </td>
                            <td
                              className="px-5 py-3 text-right space-x-1.5 whitespace-nowrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {p.status === 'active' && (
                                <button
                                  type="button"
                                  disabled={openingEditId !== null || actionBusyId !== null}
                                  onClick={() =>
                                    setAddStockTarget({
                                      id: p.id,
                                      name: p.name,
                                      sku: p.sku,
                                      unit: p.unit,
                                      currentQty: p.currentQty,
                                      shopId: p.shopId,
                                      shopCode: p.shopCode,
                                      shopName: p.shopName,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                                >
                                  <PackagePlus className="h-3 w-3" />
                                  Add Stock
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={openingEditId !== null || actionBusyId !== null}
                                onClick={() => openProductEdit(p.id)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-100 disabled:opacity-60"
                              >
                                {openingEditId === p.id ? (
                                  <>
                                    <Loader2 className="h-3 w-3 animate-spin text-blue-700" />
                                    Opening...
                                  </>
                                ) : (
                                  <>
                                    <Edit2 className="h-3 w-3" />
                                    Edit
                                  </>
                                )}
                              </button>
                              {isOwner && (
                                <button
                                  type="button"
                                  disabled={openingEditId !== null || actionBusyId === p.id}
                                  onClick={() =>
                                    p.status === 'archived'
                                      ? executeStatusChange(p)
                                      : setConfirmTarget(p)
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50"
                                >
                                  {p.status === 'archived' ? (
                                    <>
                                      <RotateCcw className="h-3 w-3" />
                                      Restore
                                    </>
                                  ) : (
                                    <>
                                      <Archive className="h-3 w-3" />
                                      Archive
                                    </>
                                  )}
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </React.Fragment>
                  )
                )
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Mobile Cards */}
      <div className="md:hidden space-y-3">
        {loading ? (
          <MobileCardsSkeleton count={4} />
        ) : products.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
            No matching products found.
          </div>
        ) : (
          (showShopGrouping ? shopGroups : [{ key: 'single', shopId: null, shopCode: null, shopName: null, label: '', items: products }]).map(
            (grp) => (
              <div key={grp.key} className="space-y-3">
                {showShopGrouping && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-blue-950">
                      <Store className="h-3.5 w-3.5 text-blue-700" />
                      <span className="font-mono">{grp.shopCode || `#${grp.shopId ?? '?'}`}</span>
                      <span>· {grp.shopName || grp.label}</span>
                      <span className="text-blue-700 font-normal">({grp.items.length})</span>
                    </div>
                    {grp.shopId && (
                      <button
                        type="button"
                        onClick={() => setSelectedShopId(grp.shopId!)}
                        className="text-[11px] font-medium text-blue-700 hover:underline shrink-0"
                      >
                        Only this shop
                      </button>
                    )}
                  </div>
                )}
                {grp.items.map((p) => (
                  <div
                    key={p.id}
                    onClick={() => openProductEdit(p.id)}
                    className={`rounded-xl border border-slate-200 bg-white p-4 space-y-3 cursor-pointer ${
                      openingEditId === p.id ? 'bg-blue-50/50 border-blue-200' : ''
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        {p.imageUrl ? (
                          <img
                            src={p.imageUrl}
                            alt={p.name}
                            referrerPolicy="no-referrer"
                            className="h-11 w-11 rounded-lg object-cover border border-slate-200 shrink-0"
                          />
                        ) : (
                          <div className="h-11 w-11 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0">
                            <Package className="h-5 w-5 text-slate-400" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="font-medium text-sm text-slate-900 truncate">{p.name}</div>
                          <div className="text-xs font-mono text-slate-500">
                            SKU: {p.sku}
                            {p.barcode ? ` · ${p.barcode}` : ''}
                          </div>
                          <div className="text-xs text-slate-500">
                            {p.categoryName || 'Uncategorized'}
                            {p.brand ? ` · ${p.brand}` : ''} · {p.unit}
                          </div>
                          {isOwner && isAllShopsMode && (
                            <div className="mt-1">
                              <ShopBadge
                                shopId={p.shopId}
                                shopCode={p.shopCode}
                                shopName={p.shopName}
                                compact
                              />
                            </div>
                          )}
                        </div>
                      </div>
                      <span
                        className={`text-xs font-medium shrink-0 ${
                          p.status === 'active' ? 'text-emerald-700' : 'text-slate-400'
                        }`}
                      >
                        {p.status === 'active' ? 'Active' : 'Archived'}
                      </span>
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs flex-wrap gap-2">
                      <div className="space-y-0.5">
                        <div className="font-mono font-semibold text-slate-900">
                          Sell: {formatPKR(p.sellingPricePaisa)}
                        </div>
                        {isOwner && (
                          <div className="font-mono text-slate-500">
                            Cost: {formatPKR(p.purchasePricePaisa ?? 0)}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2 flex-wrap" onClick={(e) => e.stopPropagation()}>
                        {compareQty(p.currentQty, 0) <= 0 ? (
                          <span className="rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-rose-700">
                            SOLD OUT
                          </span>
                        ) : (
                          <span className="font-mono text-slate-600">Qty: {formatQty(p.currentQty)}</span>
                        )}
                        {p.status === 'active' && (
                          <button
                            type="button"
                            disabled={openingEditId !== null || actionBusyId !== null}
                            onClick={() =>
                              setAddStockTarget({
                                id: p.id,
                                name: p.name,
                                sku: p.sku,
                                unit: p.unit,
                                currentQty: p.currentQty,
                                shopId: p.shopId,
                                shopCode: p.shopCode,
                                shopName: p.shopName,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                          >
                            <PackagePlus className="h-3 w-3" />
                            Add Stock
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={openingEditId !== null || actionBusyId !== null}
                          onClick={() => openProductEdit(p.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                        >
                          {openingEditId === p.id ? (
                            <>
                              <Loader2 className="h-3 w-3 animate-spin text-blue-700" />
                              Opening...
                            </>
                          ) : (
                            <>
                              <Edit2 className="h-3 w-3" />
                              Edit
                            </>
                          )}
                        </button>
                        {isOwner && (
                          <button
                            type="button"
                            disabled={openingEditId !== null || actionBusyId === p.id}
                            onClick={() =>
                              p.status === 'archived' ? executeStatusChange(p) : setConfirmTarget(p)
                            }
                            className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                          >
                            {p.status === 'archived' ? 'Restore' : 'Archive'}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )
          )
        )}
      </div>

      {/* Pagination Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600">
        <div>
          Showing <span className="font-medium text-slate-900">{startItem}</span>–
          <span className="font-medium text-slate-900">{endItem}</span> of{' '}
          <span className="font-medium text-slate-900">{pagination.total}</span> products
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={pagination.page <= 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Previous
          </button>
          <span className="px-2 font-mono">
            Page {pagination.page} / {pagination.totalPages}
          </span>
          <button
            type="button"
            disabled={pagination.page >= pagination.totalPages || loading}
            onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            Next
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Add Stock Modal (Owner & Shopkeeper) */}
      <AddStockModal
        target={addStockTarget}
        onClose={() => setAddStockTarget(null)}
        onAdded={async ({ addedQty, newQty, productName }) => {
          setAddStockTarget(null);
          setNotice(
            `Added +${formatQty(addedQty)} stock to "${productName}" (new total: ${formatQty(newQty)}).`
          );
          await loadProducts();
        }}
      />

      {/* Archive Confirmation Modal */}
      {confirmTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 shadow-lg space-y-4">
            <h3 className="font-display text-base font-semibold text-slate-900">
              Archive Product?
            </h3>
            <p className="text-sm text-slate-600">
              Archiving <strong>{confirmTarget.name}</strong> ({confirmTarget.sku}) hides it from
              active POS and Shopkeeper listings while preserving all historical invoices, price history,
              and inventory records. You can restore it anytime.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmTarget(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={actionBusyId === confirmTarget.id}
                onClick={() => executeStatusChange(confirmTarget)}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
              >
                {actionBusyId === confirmTarget.id ? 'Archiving...' : 'Confirm Archive'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
