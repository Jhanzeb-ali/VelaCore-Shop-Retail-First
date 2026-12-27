import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Download, Loader2, Search } from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import { formatMovementTypeLabel, formatQty } from '../shared/catalog.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useShopScope } from '../context/ShopScopeContext.tsx';
import { OwnerShopTabs, ShopBadge } from '../components/ShopBadge.tsx';
import { TableRowsSkeleton } from '../components/Loaders.tsx';

interface MovementRow {
  id: number;
  shopId?: number;
  shopCode?: string | null;
  shopName?: string | null;
  productId: number;
  productName: string;
  sku: string;
  unit: string;
  movementType: string;
  quantityChange: number;
  previousQty: number;
  newQty: number;
  unitCostSnapshotPaisa?: number;
  totalCostPaisa?: number;
  reason: string;
  notes: string | null;
  userName: string | null;
  createdAt: string;
}

export const InventoryMovementsPage: React.FC<{ onNavigate: (path: string) => void }> = ({
  onNavigate,
}) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const { isAllShopsMode } = useShopScope();
  const showShopCol = isOwner && isAllShopsMode;
  const base = isOwner ? '/owner' : '/seller';

  const [movements, setMovements] = useState<MovementRow[]>([]);
  const [pagination, setPagination] = useState({ total: 0, page: 1, pageSize: 50, totalPages: 1 });
  const [typeFilter, setTypeFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [exportingCsv, setExportingCsv] = useState(false);

  const loadMovements = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        movementType: typeFilter,
        page: String(page),
        pageSize: '50',
      });
      if (search.trim()) qs.set('q', search.trim());
      if (startDate) qs.set('start', startDate);
      if (endDate) qs.set('end', endDate);

      const res = await apiFetch<{
        movements: MovementRow[];
        pagination: { total: number; page: number; pageSize: number; totalPages: number };
      }>(`/api/inventory/movements?${qs.toString()}`);
      setMovements(res.movements);
      if (res.pagination) setPagination(res.pagination);
    } finally {
      setLoading(false);
    }
  }, [endDate, page, search, startDate, typeFilter]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadMovements();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadMovements]);

  const colCount = (isOwner ? 9 : 7) + (showShopCol ? 1 : 0);

  return (
    <div className="space-y-4">
      <OwnerShopTabs label="Movements by Shop" />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => onNavigate(`${base}/inventory`)}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Inventory
        </button>

        {isOwner && (
          <button
            type="button"
            disabled={exportingCsv}
            onClick={async () => {
              setExportingCsv(true);
              try {
                await apiDownload('/api/exports/inventory', 'velacore-inventory-movements.csv');
              } finally {
                setExportingCsv(false);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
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

      {/* Filters */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search product, SKU, or reason..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 py-2 text-sm focus:bg-white focus:border-blue-600 focus:outline-none"
          />
        </div>

        <select
          value={typeFilter}
          onChange={(e) => {
            setTypeFilter(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
        >
          <option value="all">All Movement Types</option>
          <option value="opening_stock">Opening Stock</option>
          <option value="purchase">Purchase Received</option>
          <option value="sale">Sale</option>
          <option value="return_restock">Return Restocked</option>
          <option value="return_damaged">Return Damaged / Non-resaleable</option>
          <option value="manual_increase">Manual Stock Increase</option>
          <option value="manual_decrease">Manual Stock Decrease</option>
          <option value="damaged">Damaged Stock</option>
          <option value="expired">Expired Stock</option>
          <option value="lost">Lost Stock</option>
          <option value="stock_correction">Stock Count Correction</option>
        </select>

        <input
          type="date"
          value={startDate}
          onChange={(e) => {
            setStartDate(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-200 px-3 py-2 text-xs"
          aria-label="Start date"
        />
        <input
          type="date"
          value={endDate}
          onChange={(e) => {
            setEndDate(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-200 px-3 py-2 text-xs"
          aria-label="End date"
        />
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Date (PKT)</th>
                <th className="px-4 py-3">Product</th>
                {showShopCol && <th className="px-4 py-3">Shop</th>}
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3 text-right">Change</th>
                <th className="px-4 py-3 text-right">Before → After</th>
                {isOwner && <th className="px-4 py-3 text-right">Unit Cost</th>}
                {isOwner && <th className="px-4 py-3 text-right">Total Cost</th>}
                <th className="px-4 py-3">Reason</th>
                <th className="px-5 py-3">User</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <TableRowsSkeleton columns={colCount} rows={6} />
              ) : movements.length === 0 ? (
                <tr>
                  <td colSpan={colCount} className="px-5 py-8 text-center text-slate-500">
                    No inventory movements match the current filters.
                  </td>
                </tr>
              ) : (
                movements.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3 font-mono text-xs text-slate-500 whitespace-nowrap">
                      {formatDateTimeKarachi(m.createdAt)}
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => onNavigate(`${base}/products/${m.productId}`)}
                        className="font-medium text-slate-900 hover:text-blue-700 text-left"
                      >
                        {m.productName}
                      </button>
                      <div className="text-xs font-mono text-slate-400">{m.sku}</div>
                    </td>
                    {showShopCol && (
                      <td className="px-4 py-3">
                        <ShopBadge shopId={m.shopId} shopCode={m.shopCode} shopName={m.shopName} compact />
                      </td>
                    )}
                    <td className="px-4 py-3 text-xs text-slate-700 whitespace-nowrap">
                      {formatMovementTypeLabel(m.movementType)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                      <span
                        className={
                          m.quantityChange > 0
                            ? 'text-emerald-700'
                            : m.quantityChange < 0
                            ? 'text-rose-700'
                            : 'text-slate-500'
                        }
                      >
                        {m.quantityChange > 0 ? `+${formatQty(m.quantityChange)}` : formatQty(m.quantityChange)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                      {formatQty(m.previousQty)} → {formatQty(m.newQty)}
                    </td>
                    {isOwner && (
                      <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                        {formatPKR(m.unitCostSnapshotPaisa || 0)}
                      </td>
                    )}
                    {isOwner && (
                      <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-800 whitespace-nowrap">
                        {formatPKR(m.totalCostPaisa || 0)}
                      </td>
                    )}
                    <td className="px-4 py-3 text-xs text-slate-600 max-w-xs">
                      <div>{m.reason}</div>
                      {m.notes && <div className="text-slate-400">{m.notes}</div>}
                    </td>
                    <td className="px-5 py-3 text-xs text-slate-600 whitespace-nowrap">
                      {m.userName || 'System'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {pagination.totalPages > 1 && (
          <div className="flex items-center justify-between px-5 py-3 border-t border-slate-200 text-xs text-slate-600">
            <span>
              Page {pagination.page} of {pagination.totalPages} · {pagination.total} movements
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
