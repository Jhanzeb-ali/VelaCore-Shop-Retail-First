import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Boxes,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  Layers,
  Loader2,
  PackagePlus,
  RefreshCw,
  Search,
  ShoppingBag,
  SlidersHorizontal,
  Store,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatDateKarachi, formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import {
  calcAmountPaisaForQty,
  compareQty,
  formatMovementTypeLabel,
  formatQty,
  parsePkrToPaisaStrict,
  parseQuantityStrict,
} from '../shared/catalog.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { isPathPending, useNavigationStatus } from '../context/NavigationContext.tsx';
import { useShopScope } from '../context/ShopScopeContext.tsx';
import { TargetShopBanner, useTargetWriteShop } from '../components/OwnerWriteShopSelector.tsx';
import { OwnerShopTabs, ShopBadge, groupRowsByShop } from '../components/ShopBadge.tsx';
import { AddStockModal, type AddStockTarget } from '../components/AddStockModal.tsx';
import { TableRowsSkeleton } from '../components/Loaders.tsx';

interface InventoryRow {
  id: number;
  shopId?: number;
  shopCode?: string | null;
  shopName?: string | null;
  sku: string;
  barcode: string | null;
  name: string;
  brand: string | null;
  categoryId: number | null;
  categoryName: string | null;
  unit: string;
  sellingPricePaisa: number;
  purchasePricePaisa?: number;
  quantityOnHand: number;
  saleableQty?: number;
  expiredOnHandQty?: number;
  quarantinedQty?: number;
  activeBatchCount?: number;
  nearestExpiryDate?: string | null;
  weightedAverageCostPaisa?: number;
  inventoryValuePaisa?: number;
  openingStockInitialized: boolean;
  minStockLevel: number;
  stockStatus: 'in' | 'low' | 'out';
}

interface SummaryData {
  summary: {
    activeProducts: number;
    totalUnits: number;
    lowStockCount: number;
    outOfStockCount: number;
    pendingOpeningStockCount: number;
    totalInventoryCostValuePaisa?: number;
  };
  attentionProducts: Array<{
    id: number;
    shopId?: number;
    shopCode?: string | null;
    shopName?: string | null;
    name: string;
    sku: string;
    unit: string;
    categoryName: string | null;
    quantityOnHand: number;
    minStockLevel: number;
    stockStatus: 'low' | 'out';
  }>;
  recentMovements: Array<{
    id: number;
    shopId?: number;
    shopCode?: string | null;
    shopName?: string | null;
    productId: number;
    productName: string;
    sku: string;
    movementType: string;
    quantityChange: number;
    previousQty: number;
    newQty: number;
    reason: string;
    userName: string | null;
    createdAt: string;
  }>;
  recentPurchases?: Array<{
    id: number;
    shopId?: number;
    shopCode?: string | null;
    shopName?: string | null;
    purchaseNumber: string;
    supplierName: string | null;
    purchaseDate: string;
    totalAmountPaisa: number;
    purchaseStatus: string;
    paymentStatus: string;
  }>;
}

interface CategoryOption {
  id: number;
  name: string;
}

export const InventoryPage: React.FC<{
  onNavigate: (path: string) => void;
  initialStockFilter?: 'all' | 'in' | 'low' | 'out';
}> = ({ onNavigate, initialStockFilter = 'all' }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const { isAllShopsMode, setSelectedShopId } = useShopScope();
  const showShopGrouping = isOwner && isAllShopsMode;
  const base = isOwner ? '/owner' : '/seller';
  const { overrideShopId, setOverrideShopId, shopHeaders, needsSelection } = useTargetWriteShop();
  const { isNavigating, pendingPath } = useNavigationStatus();

  const [activeTab, setActiveTab] = useState<'balances' | 'opening' | 'attention'>('balances');
  const [summaryData, setSummaryData] = useState<SummaryData | null>(null);
  const [items, setItems] = useState<InventoryRow[]>([]);
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [pagination, setPagination] = useState({ total: 0, page: 1, pageSize: 20, totalPages: 1 });

  // Filters
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [stockFilter, setStockFilter] = useState<'all' | 'in' | 'low' | 'out'>(initialStockFilter);
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Opening Stock Modal
  const [openingTarget, setOpeningTarget] = useState<InventoryRow | null>(null);
  const [openingQty, setOpeningQty] = useState('1');
  const [openingUnitCostPkr, setOpeningUnitCostPkr] = useState('0');
  const [openingDate, setOpeningDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [openingBatchNumber, setOpeningBatchNumber] = useState('');
  const [openingMfgDate, setOpeningMfgDate] = useState('');
  const [openingExpiryDate, setOpeningExpiryDate] = useState('');
  const [openingNotes, setOpeningNotes] = useState('');
  const [submittingOpening, setSubmittingOpening] = useState(false);

  // Quick Add Stock Modal
  const [addStockTarget, setAddStockTarget] = useState<AddStockTarget | null>(null);

  const loadCategories = useCallback(async () => {
    try {
      const res = await apiFetch<{ categories: CategoryOption[] }>('/api/categories?status=active');
      setCategories(res.categories);
    } catch {
      // Non-blocking
    }
  }, []);

  const loadInventory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: activeTab === 'opening' ? '50' : showShopGrouping ? '40' : '20',
        stock: activeTab === 'opening' ? 'all' : stockFilter,
        openingStatus: activeTab === 'opening' ? 'pending' : 'all',
      });
      if (search.trim()) qs.set('q', search.trim());
      if (categoryId) qs.set('categoryId', categoryId);

      const [invRes, sumRes] = await Promise.all([
        apiFetch<{
          items: InventoryRow[];
          pagination: { total: number; page: number; pageSize: number; totalPages: number };
        }>(`/api/inventory?${qs.toString()}`),
        apiFetch<SummaryData>('/api/inventory/summary'),
      ]);
      setItems(invRes.items);
      setPagination(invRes.pagination);
      setSummaryData(sumRes);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load inventory');
    } finally {
      setLoading(false);
    }
  }, [activeTab, categoryId, page, search, showShopGrouping, stockFilter]);

  useEffect(() => {
    loadCategories();
  }, [loadCategories]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadInventory();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadInventory]);

  const openOpeningModal = (row: InventoryRow) => {
    setOpeningTarget(row);
    setOpeningQty('1');
    setOpeningUnitCostPkr(
      row.purchasePricePaisa != null ? (row.purchasePricePaisa / 100).toFixed(2) : '0.00'
    );
    setOpeningDate(new Date().toISOString().slice(0, 10));
    setOpeningBatchNumber('');
    setOpeningMfgDate('');
    setOpeningExpiryDate('');
    setOpeningNotes('');
    setError(null);
    setSuccessMsg(null);
  };

  const handleOpeningSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!openingTarget || submittingOpening) return;
    if (needsSelection) {
      setError('Select a target branch shop first.');
      return;
    }
    let parsedOpenQty: number;
    try {
      parsedOpenQty = parseQuantityStrict(openingQty, {
        allowZero: false,
        min: 0.001,
        max: 1_000_000,
        label: 'Initial quantity',
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Enter a valid initial quantity.');
      return;
    }
    setSubmittingOpening(true);
    setError(null);
    try {
      const idempotencyKey = `open_${openingTarget.id}_${Date.now()}_${Math.random()
        .toString(36)
        .slice(2, 8)}`;
      await apiFetch('/api/inventory/opening-stock', {
        method: 'POST',
        headers: shopHeaders,
        body: JSON.stringify({
          productId: openingTarget.id,
          quantity: parsedOpenQty,
          unitCostPkr: openingUnitCostPkr.trim() || '0',
          openingDate: openingDate || undefined,
          batchNumber: openingBatchNumber.trim() || undefined,
          manufacturingDate: openingMfgDate || null,
          expiryDate: openingExpiryDate || null,
          notes: openingNotes.trim() || undefined,
          idempotencyKey,
        }),
      });
      setSuccessMsg(`Opening stock recorded for "${openingTarget.name}".`);
      setOpeningTarget(null);
      await loadInventory();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to initialize opening stock');
    } finally {
      setSubmittingOpening(false);
    }
  };

  const sum = summaryData?.summary;

  const colCount = (isOwner ? 9 : 7) + (showShopGrouping ? 1 : 0);
  const groupedItems = showShopGrouping && activeTab === 'balances' ? groupRowsByShop(items) : null;

  const renderInventoryRow = (p: InventoryRow) => (
    <tr key={p.id} className="hover:bg-slate-50">
      <td className="px-5 py-3">
        <button
          type="button"
          onClick={() => onNavigate(`${base}/products/${p.id}`)}
          className="font-medium text-slate-900 hover:text-blue-700 text-left"
        >
          {p.name}
        </button>
        {p.brand && <div className="text-xs text-slate-400">{p.brand}</div>}
      </td>
      {showShopGrouping && (
        <td className="px-4 py-3">
          <ShopBadge shopId={p.shopId} shopCode={p.shopCode} shopName={p.shopName} compact />
        </td>
      )}
      <td className="px-4 py-3 font-mono text-xs text-slate-500">{p.sku}</td>
      <td className="px-4 py-3 text-xs text-slate-600">{p.categoryName || 'Uncategorized'}</td>
      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-900">
        <div className="font-semibold">
          {formatQty(p.saleableQty ?? p.quantityOnHand)}{' '}
          <span className="text-xs font-normal text-slate-500">{p.unit}</span>
        </div>
        {((p.expiredOnHandQty || 0) > 0 || (p.quarantinedQty || 0) > 0) && (
          <div className="text-[11px] text-rose-700">
            On hand: {formatQty(p.quantityOnHand)} (Exp {formatQty(p.expiredOnHandQty || 0)} / Quar{' '}
            {formatQty(p.quarantinedQty || 0)})
          </div>
        )}
        {p.nearestExpiryDate && (
          <div className="text-[11px] text-slate-400">
            Exp: {formatDateKarachi(p.nearestExpiryDate)}
          </div>
        )}
      </td>
      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-500">
        {formatQty(p.minStockLevel)}
      </td>
      <td className="px-4 py-3 text-xs font-medium">
        {p.stockStatus === 'out' ? (
          <span className="text-rose-700">Out of Stock</span>
        ) : p.stockStatus === 'low' ? (
          <span className="text-amber-700">Low Stock</span>
        ) : (
          <span className="text-emerald-700">In Stock</span>
        )}
      </td>
      {isOwner && (
        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
          {formatPKR(p.weightedAverageCostPaisa ?? 0)}
        </td>
      )}
      {isOwner && (
        <td className="px-4 py-3 text-right font-mono font-medium tabular-nums text-slate-900">
          {formatPKR(p.inventoryValuePaisa ?? 0)}
        </td>
      )}
      <td className="px-5 py-3 text-right whitespace-nowrap">
        <div className="inline-flex items-center gap-1.5">
          {!p.openingStockInitialized && compareQty(p.quantityOnHand, 0) === 0 && (
            <button
              type="button"
              onClick={() => openOpeningModal(p)}
              className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100"
            >
              <PackagePlus className="h-3 w-3" />
              Set Opening
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              setAddStockTarget({
                id: p.id,
                name: p.name,
                sku: p.sku,
                unit: p.unit,
                currentQty: p.quantityOnHand,
                shopId: p.shopId,
                shopCode: p.shopCode,
                shopName: p.shopName,
              })
            }
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100"
          >
            <PackagePlus className="h-3 w-3" />
            Add Stock
          </button>
          <button
            type="button"
            onClick={() => onNavigate(`${base}/inventory/adjust?productId=${p.id}`)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            <SlidersHorizontal className="h-3 w-3" />
            Adjust
          </button>
        </div>
      </td>
    </tr>
  );

  return (
    <div className="space-y-6">
      <TargetShopBanner
        label="Inventory Branch Scope"
        overrideShopId={overrideShopId}
        setOverrideShopId={setOverrideShopId}
      />
      <OwnerShopTabs label="Inventory by Shop" />
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          <button
            type="button"
            onClick={() => {
              setActiveTab('balances');
              setPage(1);
            }}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'balances' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Stock Balances
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('opening');
              setPage(1);
            }}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'opening' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Opening Stock Setup ({sum?.pendingOpeningStockCount ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('attention')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'attention' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Attention & Activity
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate(`${base}/inventory/batches`)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap disabled:opacity-60"
          >
            {isPathPending(`${base}/inventory/batches`, pendingPath, isNavigating) ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
            ) : (
              <Layers className="h-3.5 w-3.5" />
            )}
            {isPathPending(`${base}/inventory/batches`, pendingPath, isNavigating) ? 'Opening...' : 'Batches'}
          </button>
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate(`${base}/inventory/expiry`)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap disabled:opacity-60"
          >
            {isPathPending(`${base}/inventory/expiry`, pendingPath, isNavigating) ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
            ) : (
              <CalendarClock className="h-3.5 w-3.5" />
            )}
            {isPathPending(`${base}/inventory/expiry`, pendingPath, isNavigating) ? 'Opening...' : 'Expiry Monitor'}
          </button>
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate(`${base}/inventory/reorder`)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap disabled:opacity-60"
          >
            {isPathPending(`${base}/inventory/reorder`, pendingPath, isNavigating) ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            {isPathPending(`${base}/inventory/reorder`, pendingPath, isNavigating) ? 'Opening...' : 'Reorder'}
          </button>
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate(`${base}/inventory/stock-counts`)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap disabled:opacity-60"
          >
            {isPathPending(`${base}/inventory/stock-counts`, pendingPath, isNavigating) ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
            ) : (
              <ClipboardCheck className="h-3.5 w-3.5" />
            )}
            {isPathPending(`${base}/inventory/stock-counts`, pendingPath, isNavigating) ? 'Opening...' : 'Stock Counts'}
          </button>
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate(`${base}/inventory/movements`)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap disabled:opacity-60"
          >
            {isPathPending(`${base}/inventory/movements`, pendingPath, isNavigating) ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
            ) : (
              <ClipboardList className="h-3.5 w-3.5" />
            )}
            {isPathPending(`${base}/inventory/movements`, pendingPath, isNavigating) ? 'Opening...' : 'Movements'}
          </button>
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate(`${base}/inventory/adjust`)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap disabled:opacity-60"
          >
            {isPathPending(`${base}/inventory/adjust`, pendingPath, isNavigating) ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
            ) : (
              <SlidersHorizontal className="h-3.5 w-3.5" />
            )}
            {isPathPending(`${base}/inventory/adjust`, pendingPath, isNavigating) ? 'Opening...' : 'Adjust'}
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
              <ShoppingBag className="h-3.5 w-3.5" />
            )}
            {isPathPending(`${base}/purchases/new`, pendingPath, isNavigating) ? 'Opening...' : 'New Purchase'}
          </button>
        </div>
      </div>

      {/* Owner Overview KPI Strip */}
      {sum && (
        <div className={`grid grid-cols-2 ${isOwner ? 'lg:grid-cols-4' : 'lg:grid-cols-3'} gap-4`}>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-medium text-slate-500">Active Products / Units</div>
            <div className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-slate-900">
              {sum.activeProducts}{' '}
              <span className="text-xs font-normal text-slate-500">
                ({formatQty(sum.totalUnits, { grouped: true })} units)
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-medium text-slate-500">Low-Stock Alerts</div>
            <div
              className={`mt-1.5 font-mono text-xl font-semibold tabular-nums ${
                sum.lowStockCount > 0 ? 'text-amber-700' : 'text-slate-900'
              }`}
            >
              {sum.lowStockCount}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-medium text-slate-500">Out of Stock</div>
            <div
              className={`mt-1.5 font-mono text-xl font-semibold tabular-nums ${
                sum.outOfStockCount > 0 ? 'text-rose-700' : 'text-slate-900'
              }`}
            >
              {sum.outOfStockCount}
            </div>
          </div>

          {isOwner && sum.totalInventoryCostValuePaisa !== undefined && (
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium text-slate-500">Total Inventory Cost Value (WAC)</div>
              <div className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-blue-700">
                {formatPKR(sum.totalInventoryCostValuePaisa)}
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

      {successMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {activeTab !== 'attention' ? (
        <>
          {/* Search & Filters Bar */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search by product name, SKU, barcode, or brand..."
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

            {activeTab === 'balances' && (
              <select
                value={stockFilter}
                onChange={(e) => {
                  setStockFilter(e.target.value as 'all' | 'in' | 'low' | 'out');
                  setPage(1);
                }}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
              >
                <option value="all">All Stock Levels</option>
                <option value="in">In Stock (&gt; 0)</option>
                <option value="low">Low Stock</option>
                <option value="out">Out of Stock (0)</option>
              </select>
            )}
          </div>

          {activeTab === 'opening' && (
            <div className="rounded-xl border border-blue-200 bg-blue-50/60 px-4 py-3 text-xs text-blue-900">
              Products listed here have not yet received an Opening Stock ledger entry. Initialize
              their starting quantity and unit cost once to seed Weighted Average Cost valuation.
            </div>
          )}

          {/* Inventory Table */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-5 py-3">Product</th>
                    {showShopGrouping && <th className="px-4 py-3">Shop</th>}
                    <th className="px-4 py-3">SKU</th>
                    <th className="px-4 py-3">Category</th>
                    <th className="px-4 py-3 text-right">On Hand</th>
                    <th className="px-4 py-3 text-right">Min Stock</th>
                    <th className="px-4 py-3">Stock Status</th>
                    {isOwner && <th className="px-4 py-3 text-right">Weighted Avg Cost</th>}
                    {isOwner && <th className="px-4 py-3 text-right">Cost Valuation</th>}
                    <th className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <TableRowsSkeleton columns={colCount} rows={6} />
                  ) : items.length === 0 ? (
                    <tr>
                      <td colSpan={colCount} className="px-5 py-10 text-center text-slate-500">
                        {activeTab === 'opening'
                          ? 'All active products already have opening stock initialized.'
                          : 'No inventory records match your current filters.'}
                      </td>
                    </tr>
                  ) : groupedItems ? (
                    groupedItems.map((group) => (
                      <React.Fragment key={group.key}>
                        <tr className="bg-blue-50/75 border-y border-blue-200/80">
                          <td colSpan={colCount} className="px-5 py-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <Store className="h-4 w-4 text-blue-700 shrink-0" />
                                <span className="text-xs font-semibold text-blue-950">
                                  {group.label}
                                </span>
                                <span className="text-[11px] font-mono text-blue-700 bg-white border border-blue-200 rounded px-1.5 py-0.5">
                                  {group.items.length} item{group.items.length === 1 ? '' : 's'}
                                </span>
                              </div>
                              {group.shopId !== null && (
                                <button
                                  type="button"
                                  onClick={() => setSelectedShopId(group.shopId!)}
                                  className="text-[11px] font-semibold text-blue-700 hover:text-blue-900 hover:underline whitespace-nowrap"
                                >
                                  Open only this shop →
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {group.items.map((p) => renderInventoryRow(p))}
                      </React.Fragment>
                    ))
                  ) : (
                    items.map((p) => renderInventoryRow(p))
                  )}
                </tbody>
              </table>
            </div>

            {pagination.totalPages > 1 && (
              <div className="flex items-center justify-between px-5 py-3 border-t border-slate-200 text-xs text-slate-600">
                <span>
                  Page {pagination.page} of {pagination.totalPages} · {pagination.total} items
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
        </>
      ) : (
        /* Attention & Recent Activity Tab */
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-600" />
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Products Requiring Restock ({summaryData?.attentionProducts.length ?? 0})
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate(`${base}/purchases/new`)}
                className="text-xs font-medium text-blue-700 hover:underline"
              >
                Create Purchase
              </button>
            </div>
            <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
              {(summaryData?.attentionProducts.length ?? 0) === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  All active products are comfortably above their minimum stock thresholds.
                </div>
              ) : (
                summaryData?.attentionProducts.map((ap) => (
                  <div
                    key={ap.id}
                    className="px-5 py-3 flex items-center justify-between gap-3 text-xs hover:bg-slate-50"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onNavigate(`${base}/products/${ap.id}`)}
                          className="font-medium text-slate-900 hover:text-blue-700"
                        >
                          {ap.name}
                        </button>
                        {showShopGrouping && (
                          <ShopBadge shopId={ap.shopId} shopCode={ap.shopCode} shopName={ap.shopName} compact />
                        )}
                      </div>
                      <div className="text-slate-500 font-mono">
                        {ap.sku} · {ap.categoryName || 'Uncategorized'}
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums">
                      <div
                        className={
                          ap.stockStatus === 'out'
                            ? 'text-rose-700 font-semibold'
                            : 'text-amber-700 font-semibold'
                        }
                      >
                        {formatQty(ap.quantityOnHand)} {ap.unit}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Min: {formatQty(ap.minStockLevel)}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="space-y-6">
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
                <div className="flex items-center gap-2">
                  <Boxes className="h-4 w-4 text-slate-500" />
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Recent Stock Movements
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate(`${base}/inventory/movements`)}
                  className="text-xs font-medium text-blue-700 hover:underline"
                >
                  Full Ledger
                </button>
              </div>
              <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto">
                {(summaryData?.recentMovements.length ?? 0) === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    No inventory movements recorded yet.
                  </div>
                ) : (
                  summaryData?.recentMovements.map((m) => (
                    <div key={m.id} className="px-5 py-2.5 flex items-center justify-between text-xs">
                      <div className="min-w-0 pr-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-slate-900 truncate">{m.productName}</span>
                          {showShopGrouping && (
                            <ShopBadge shopId={m.shopId} shopCode={m.shopCode} shopName={m.shopName} compact />
                          )}
                        </div>
                        <div className="text-slate-500 truncate">
                          {formatMovementTypeLabel(m.movementType)} ·{' '}
                          {formatDateTimeKarachi(m.createdAt)}
                        </div>
                      </div>
                      <div className="text-right font-mono tabular-nums shrink-0">
                        <span
                          className={
                            m.quantityChange > 0
                              ? 'text-emerald-700 font-semibold'
                              : m.quantityChange < 0
                              ? 'text-rose-700 font-semibold'
                              : 'text-slate-500'
                          }
                        >
                          {m.quantityChange > 0
                            ? `+${formatQty(m.quantityChange)}`
                            : formatQty(m.quantityChange)}
                        </span>
                        <div className="text-[11px] text-slate-400">
                          {formatQty(m.previousQty)} → {formatQty(m.newQty)}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {isOwner && (
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
                  <h2 className="font-display text-sm font-semibold text-slate-900">
                    Recent Stock Purchases
                  </h2>
                  <button
                    type="button"
                    onClick={() => onNavigate(`${base}/purchases`)}
                    className="text-xs font-medium text-blue-700 hover:underline"
                  >
                    All Purchases
                  </button>
                </div>
                <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto">
                  {(summaryData?.recentPurchases?.length ?? 0) === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-500">
                      No stock purchases created yet.
                    </div>
                  ) : (
                    summaryData?.recentPurchases?.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => onNavigate(`${base}/purchases/${p.id}`)}
                        className="w-full text-left px-5 py-2.5 flex items-center justify-between text-xs hover:bg-slate-50"
                      >
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono font-semibold text-blue-700">
                              {p.purchaseNumber}
                            </span>
                            {showShopGrouping && (
                              <ShopBadge shopId={p.shopId} shopCode={p.shopCode} shopName={p.shopName} compact />
                            )}
                          </div>
                          <div className="text-slate-500">
                            {p.supplierName || 'No Supplier'} · {formatDateKarachi(p.purchaseDate)}
                          </div>
                        </div>
                        <div className="text-right font-mono tabular-nums">
                          <div className="font-semibold text-slate-900">
                            {formatPKR(p.totalAmountPaisa)}
                          </div>
                          <div className="text-[11px] capitalize text-slate-500">
                            {p.purchaseStatus} · {p.paymentStatus}
                          </div>
                        </div>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Opening Stock Initialization Modal */}
      {openingTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <form
            onSubmit={handleOpeningSubmit}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-lg"
          >
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900">
                Initialize Opening Stock
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {openingTarget.name} ({openingTarget.sku}) · Recorded once as an authoritative
                ledger movement.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Initial Quantity ({openingTarget.unit})
                </label>
                <input
                  type="number"
                  required
                  min={0.001}
                  max={1000000}
                  step="any"
                  value={openingQty}
                  onChange={(e) => setOpeningQty(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Opening Unit Cost (PKR)
                </label>
                <input
                  type="number"
                  required
                  min={0}
                  step="0.01"
                  value={openingUnitCostPkr}
                  onChange={(e) => setOpeningUnitCostPkr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Opening Date
                </label>
                <input
                  type="date"
                  value={openingDate}
                  onChange={(e) => setOpeningDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 flex flex-col justify-center">
                <span className="text-[11px] text-slate-500">Opening Stock Value</span>
                <span className="font-mono text-sm font-semibold tabular-nums text-slate-900">
                  {formatPKR((() => {
                    try {
                      const q = parseQuantityStrict(openingQty || '0', { allowZero: true });
                      const c = parsePkrToPaisaStrict(openingUnitCostPkr || '0');
                      return calcAmountPaisaForQty(c, q);
                    } catch {
                      return 0;
                    }
                  })())}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Batch # (Optional)
                </label>
                <input
                  type="text"
                  value={openingBatchNumber}
                  onChange={(e) => setOpeningBatchNumber(e.target.value)}
                  placeholder="Auto if blank"
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Mfg Date</label>
                <input
                  type="date"
                  value={openingMfgDate}
                  onChange={(e) => setOpeningMfgDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Expiry Date</label>
                <input
                  type="date"
                  value={openingExpiryDate}
                  onChange={(e) => setOpeningExpiryDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Notes (Optional)
              </label>
              <input
                type="text"
                value={openingNotes}
                onChange={(e) => setOpeningNotes(e.target.value)}
                placeholder="e.g. Initial shelf count at store launch"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setOpeningTarget(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingOpening}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
              >
                {submittingOpening ? 'Recording...' : 'Confirm Opening Stock'}
              </button>
            </div>
          </form>
        </div>
      )}

      <AddStockModal
        target={addStockTarget}
        onClose={() => setAddStockTarget(null)}
        onAdded={async ({ productName, addedQty, newQty }) => {
          setAddStockTarget(null);
          setSuccessMsg(
            `Added +${formatQty(addedQty)} unit(s) to "${productName}". New stock: ${formatQty(newQty)}.`
          );
          await loadInventory();
        }}
      />
    </div>
  );
};
