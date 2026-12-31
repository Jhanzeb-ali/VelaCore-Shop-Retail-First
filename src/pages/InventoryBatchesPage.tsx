import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  Loader2,
  Lock,
  Search,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { formatDateKarachi, formatDateTimeKarachi, formatPKR, makeIdempotencyKey } from '../lib/format.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useShopScope } from '../context/ShopScopeContext.tsx';
import { useTargetWriteShop } from '../components/OwnerWriteShopSelector.tsx';
import { OwnerShopTabs, ShopBadge } from '../components/ShopBadge.tsx';
import { InlineLoader, TableRowsSkeleton } from '../components/Loaders.tsx';
import { compareQty, formatQty, parseQuantityStrict } from '../shared/catalog.ts';

interface BatchRow {
  id: number;
  shopId?: number;
  shopCode?: string | null;
  shopName?: string | null;
  batchNumber: string;
  productId: number;
  productName: string;
  sku: string;
  unit: string;
  categoryId: number | null;
  categoryName: string | null;
  expiryTrackingEnabled: boolean;
  batchTrackingEnabled: boolean;
  defaultExpiryAlertDays: number;
  sellingPricePaisa: number;
  purchaseId?: number | null;
  purchaseNumber?: string | null;
  supplierId?: number | null;
  supplierName?: string | null;
  manufacturingDate: string | null;
  expiryDate: string | null;
  receivedDate: string;
  initialQuantity: number;
  remainingQuantity: number;
  unitCostSnapshotPaisa?: number;
  remainingCostValuePaisa?: number;
  status: string;
  effectiveStatus: string;
  daysUntilExpiry: number | null;
  isLegacy: boolean;
  quarantineReason: string | null;
  quarantinedAt: string | null;
  writtenOffQty: number;
  writtenOffReason: string | null;
  writtenOffType: string | null;
  writtenOffAt: string | null;
  notes: string | null;
  createdAt: string;
}

interface BatchMovementRow {
  id: number;
  movementType: string;
  quantityChange: number;
  previousQty: number;
  newQty: number;
  unitCostSnapshotPaisa?: number;
  totalCostPaisa?: number;
  referenceType: string | null;
  referenceId: number | null;
  reason: string;
  notes: string | null;
  userName: string | null;
  createdAt: string;
}

interface CategoryOption {
  id: number;
  name: string;
}

interface SupplierOption {
  id: number;
  name: string;
}

function StatusBadge({ status, days }: { status: string; days: number | null }) {
  const base = 'inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize';
  if (status === 'expired') {
    return <span className={`${base} border-rose-200 bg-rose-50 text-rose-800`}>Expired</span>;
  }
  if (status === 'quarantined') {
    return <span className={`${base} border-amber-200 bg-amber-50 text-amber-800`}>Quarantined</span>;
  }
  if (status === 'written_off') {
    return <span className={`${base} border-slate-200 bg-slate-100 text-slate-600`}>Written Off</span>;
  }
  if (status === 'depleted') {
    return <span className={`${base} border-slate-200 bg-slate-50 text-slate-500`}>Depleted</span>;
  }
  if (days !== null && days >= 0 && days <= 30) {
    return <span className={`${base} border-amber-200 bg-amber-50 text-amber-800`}>Expiring ({days}d)</span>;
  }
  return <span className={`${base} border-emerald-200 bg-emerald-50 text-emerald-800`}>Active</span>;
}

export const InventoryBatchesPage: React.FC<{ onNavigate: (path: string) => void }> = ({ onNavigate }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const { isAllShopsMode } = useShopScope();
  const showShopCol = isOwner && isAllShopsMode;
  const base = isOwner ? '/owner' : '/seller';
  const { shopHeaders } = useTargetWriteShop();

  const [batches, setBatches] = useState<BatchRow[]>([]);
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);
  const [pagination, setPagination] = useState({ total: 0, page: 1, pageSize: 25, totalPages: 1 });

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('non_depleted');
  const [expiryWindow, setExpiryWindow] = useState('all');
  const [categoryId, setCategoryId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Detail modal
  const [detailBatch, setDetailBatch] = useState<BatchRow | null>(null);
  const [detailMovements, setDetailMovements] = useState<BatchMovementRow[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Action modal
  const [actionModal, setActionModal] = useState<{
    mode: 'quarantine' | 'release' | 'write_off';
    batch: BatchRow;
  } | null>(null);
  const [actionQty, setActionQty] = useState('1');
  const [writeOffType, setWriteOffType] = useState<'expired' | 'damaged' | 'lost'>('damaged');
  const [actionReason, setActionReason] = useState('');
  const [actionNotes, setActionNotes] = useState('');
  const [submittingAction, setSubmittingAction] = useState(false);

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

  const loadBatches = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        status,
        expiryWindow,
        page: String(page),
        pageSize: '25',
      });
      if (search.trim()) qs.set('q', search.trim());
      if (categoryId) qs.set('categoryId', categoryId);
      if (supplierId) qs.set('supplierId', supplierId);

      const res = await apiFetch<{
        batches: BatchRow[];
        pagination: { total: number; page: number; pageSize: number; totalPages: number };
      }>(`/api/inventory/batches?${qs.toString()}`);
      setBatches(res.batches);
      setPagination(res.pagination);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load stock batches');
    } finally {
      setLoading(false);
    }
  }, [status, expiryWindow, page, search, categoryId, supplierId]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadBatches();
    }, 150);
    return () => clearTimeout(t);
  }, [loadBatches]);

  const openDetailModal = async (batchId: number) => {
    setLoadingDetail(true);
    try {
      const res = await apiFetch<{ batch: BatchRow; movements: BatchMovementRow[] }>(
        `/api/inventory/batches/${batchId}`
      );
      setDetailBatch(res.batch);
      setDetailMovements(res.movements);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load batch details');
    } finally {
      setLoadingDetail(false);
    }
  };

  const openActionModal = (mode: 'quarantine' | 'release' | 'write_off', batch: BatchRow) => {
    setError(null);
    setSuccessMsg(null);
    setActionModal({ mode, batch });
    setActionQty(compareQty(batch.remainingQuantity, 0) > 0 ? formatQty(batch.remainingQuantity) : '1');
    setWriteOffType(batch.effectiveStatus === 'expired' ? 'expired' : 'damaged');
    setActionReason('');
    setActionNotes('');
  };

  const handleSubmitAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionModal || submittingAction) return;
    let qty: number;
    try {
      qty = parseQuantityStrict(actionQty, {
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
    if (!actionReason.trim()) {
      setError('A reason is required.');
      return;
    }

    setSubmittingAction(true);
    setError(null);
    try {
      const { mode, batch } = actionModal;
      const endpoint =
        mode === 'quarantine'
          ? `/api/inventory/batches/${batch.id}/quarantine`
          : mode === 'release'
          ? `/api/inventory/batches/${batch.id}/release`
          : `/api/inventory/batches/${batch.id}/write-off`;

      await apiFetch(endpoint, {
        method: 'POST',
        headers: {
          ...(batch.shopId ? { 'X-Shop-Id': String(batch.shopId) } : {}),
          ...(shopHeaders || {}),
        },
        body: JSON.stringify({
          ...(mode === 'write_off' ? { writeOffType } : {}),
          quantity: qty,
          reason: actionReason.trim(),
          notes: actionNotes.trim() || null,
          idempotencyKey: makeIdempotencyKey(`batch_${mode}_${batch.id}`),
        }),
      });

      setActionModal(null);
      setSuccessMsg(
        mode === 'quarantine'
          ? `Quarantined ${formatQty(qty)} unit(s) of batch ${batch.batchNumber}.`
          : mode === 'release'
          ? `Released ${formatQty(qty)} unit(s) of batch ${batch.batchNumber} back to saleable stock.`
          : `Wrote off ${formatQty(qty)} unit(s) from batch ${batch.batchNumber} as ${writeOffType}.`
      );
      await loadBatches();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Batch action failed');
    } finally {
      setSubmittingAction(false);
    }
  };

  const colCount = (isOwner ? 9 : 6) + (showShopCol ? 1 : 0);

  return (
    <div className="space-y-5">
      <OwnerShopTabs label="Batches by Shop" />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs text-slate-500">
            {isOwner
              ? 'FEFO batch tracking, quarantine controls, write-offs, and supplier provenance.'
              : 'FEFO batch tracking, expiry monitoring, quarantine controls, and write-offs.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate(`${base}/inventory/expiry`)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Expiry Monitor
          </button>
          <button
            type="button"
            onClick={() => onNavigate(`${base}/inventory/stock-counts`)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Stock Counts
          </button>
          {isOwner && (
            <button
              type="button"
              disabled={exportingCsv}
              onClick={async () => {
                setExportingCsv(true);
                try {
                  await apiDownload('/api/exports/inventory_batches', 'velacore-inventory-batches.csv');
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

      {/* Filter Bar */}
      <div
        className={`rounded-xl border border-slate-200 bg-white p-4 grid grid-cols-1 sm:grid-cols-2 ${
          isOwner ? 'lg:grid-cols-6' : 'lg:grid-cols-5'
        } gap-3`}
      >
        <div className="relative lg:col-span-2">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search batch #, product name, or SKU..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 py-2 text-sm focus:bg-white focus:border-blue-600 focus:outline-none"
          />
        </div>

        <select
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
        >
          <option value="non_depleted">Non-Depleted (On Hand)</option>
          <option value="active">Active Saleable Only</option>
          <option value="quarantined">Quarantined</option>
          <option value="expired">Expired</option>
          <option value="written_off">Written Off</option>
          <option value="depleted">Depleted (0 Qty)</option>
          <option value="all">All Statuses</option>
        </select>

        <select
          value={expiryWindow}
          onChange={(e) => {
            setExpiryWindow(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
        >
          <option value="all">All Expiry Windows</option>
          <option value="expired">Already Expired</option>
          <option value="7">Expiring Within 7 Days</option>
          <option value="30">Expiring Within 30 Days</option>
          <option value="60">Expiring Within 60 Days</option>
          <option value="90">Expiring Within 90 Days</option>
          <option value="missing">Missing Expiry Date</option>
        </select>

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
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Batches Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Batch #</th>
                <th className="px-4 py-3">Product</th>
                {showShopCol && <th className="px-4 py-3">Shop</th>}
                {isOwner && <th className="px-4 py-3">Supplier / Purchase</th>}
                <th className="px-4 py-3">Expiry (PKT)</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Remaining / Init</th>
                {isOwner && <th className="px-4 py-3 text-right">Unit Cost</th>}
                {isOwner && <th className="px-4 py-3 text-right">Cost Value</th>}
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <TableRowsSkeleton columns={colCount} rows={6} />
              ) : batches.length === 0 ? (
                <tr>
                  <td colSpan={colCount} className="px-5 py-10 text-center text-slate-500">
                    No stock batches match your current filters.
                  </td>
                </tr>
              ) : (
                batches.map((b) => {
                  const hasQty = b.remainingQuantity > 0;
                  const canQuarantine = hasQty && b.status === 'active' && b.effectiveStatus !== 'expired';
                  const canRelease = hasQty && b.status === 'quarantined' && b.effectiveStatus !== 'expired';
                  const canWriteOff = hasQty && b.status !== 'written_off';
                  return (
                    <tr key={b.id} className="hover:bg-slate-50">
                      <td className="px-5 py-3">
                        <div className="font-mono text-xs font-semibold text-slate-900">{b.batchNumber}</div>
                        <div className="text-[11px] text-slate-400">
                          Rec: {formatDateKarachi(b.receivedDate)}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => onNavigate(`${base}/products/${b.productId}`)}
                          className="font-medium text-slate-900 hover:text-blue-700 text-left"
                        >
                          {b.productName}
                        </button>
                        <div className="text-xs font-mono text-slate-500">
                          {b.sku} · {b.categoryName || 'Uncategorized'}
                        </div>
                      </td>
                      {showShopCol && (
                        <td className="px-4 py-3">
                          <ShopBadge shopId={b.shopId} shopCode={b.shopCode} shopName={b.shopName} compact />
                        </td>
                      )}
                      {isOwner && (
                        <td className="px-4 py-3 text-xs text-slate-600">
                          <div>{b.supplierName || (b.isLegacy ? 'Legacy Opening Balance' : 'Manual / Direct')}</div>
                          {b.purchaseNumber && b.purchaseId && (
                            <button
                              type="button"
                              onClick={() => onNavigate(`${base}/purchases/${b.purchaseId}`)}
                              className="font-mono text-[11px] text-blue-700 hover:underline"
                            >
                              {b.purchaseNumber}
                            </button>
                          )}
                        </td>
                      )}
                      <td className="px-4 py-3 text-xs font-mono">
                        {b.expiryDate ? (
                          <div>
                            <div
                              className={
                                b.daysUntilExpiry !== null && b.daysUntilExpiry < 0
                                  ? 'font-semibold text-rose-700'
                                  : b.daysUntilExpiry !== null && b.daysUntilExpiry <= 30
                                  ? 'font-semibold text-amber-700'
                                  : 'text-slate-700'
                              }
                            >
                              {formatDateKarachi(b.expiryDate)}
                            </div>
                            {b.daysUntilExpiry !== null && (
                              <div className="text-[11px] text-slate-400">
                                {b.daysUntilExpiry < 0
                                  ? `${Math.abs(b.daysUntilExpiry)}d ago`
                                  : `${b.daysUntilExpiry}d left`}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">No Expiry</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={b.effectiveStatus} days={b.daysUntilExpiry} />
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        <span className="font-semibold text-slate-900">{formatQty(b.remainingQuantity)}</span>
                        <span className="text-slate-400"> / {formatQty(b.initialQuantity)}</span>
                        <span className="text-xs text-slate-500 ml-1">{b.unit}</span>
                      </td>
                      {isOwner && (
                        <>
                          <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-700">
                            {formatPKR(b.unitCostSnapshotPaisa ?? 0)}
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-xs font-semibold tabular-nums text-slate-900">
                            {formatPKR(b.remainingCostValuePaisa ?? 0)}
                          </td>
                        </>
                      )}
                      <td className="px-5 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openDetailModal(b.id)}
                            className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                            title="Inspect batch history"
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                          {canQuarantine && (
                            <button
                              type="button"
                              onClick={() => openActionModal('quarantine', b)}
                              className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100"
                            >
                              <Lock className="h-3 w-3" />
                              Quarantine
                            </button>
                          )}
                          {canRelease && (
                            <button
                              type="button"
                              onClick={() => openActionModal('release', b)}
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-800 hover:bg-emerald-100"
                            >
                              <Unlock className="h-3 w-3" />
                              Release
                            </button>
                          )}
                          {canWriteOff && (
                            <button
                              type="button"
                              onClick={() => openActionModal('write_off', b)}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100"
                            >
                              <Trash2 className="h-3 w-3" />
                              Write Off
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

        {pagination.totalPages > 1 && (
          <div className="flex items-center justify-between px-5 py-3 border-t border-slate-200 text-xs text-slate-600">
            <span>
              Page {pagination.page} of {pagination.totalPages} · {pagination.total} batch(es)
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
                disabled={page >= pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="rounded border border-slate-200 px-2 py-1 hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Batch Detail Modal */}
      {(detailBatch || loadingDetail) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  {detailBatch ? `Batch ${detailBatch.batchNumber}` : 'Loading Batch...'}
                </h3>
                {detailBatch && (
                  <div className="text-xs text-slate-500">
                    {detailBatch.productName} ({detailBatch.sku})
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => setDetailBatch(null)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {loadingDetail ? (
              <InlineLoader label="Loading batch ledger..." className="p-8 w-full" />
            ) : (
              detailBatch && (
                <div className="p-5 overflow-y-auto space-y-4">
                  <div
                    className={`grid grid-cols-2 ${
                      isOwner ? 'sm:grid-cols-4' : 'sm:grid-cols-3'
                    } gap-3 text-xs rounded-lg border border-slate-200 bg-slate-50 p-3`}
                  >
                    <div>
                      <div className="text-slate-500">Status</div>
                      <div className="mt-1">
                        <StatusBadge
                          status={detailBatch.effectiveStatus}
                          days={detailBatch.daysUntilExpiry}
                        />
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Remaining / Initial</div>
                      <div className="mt-1 font-mono font-semibold text-slate-900">
                        {formatQty(detailBatch.remainingQuantity)} / {formatQty(detailBatch.initialQuantity)} {detailBatch.unit}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Mfg / Expiry</div>
                      <div className="mt-1 font-mono text-slate-800">
                        {detailBatch.manufacturingDate ? formatDateKarachi(detailBatch.manufacturingDate) : '—'} →{' '}
                        {detailBatch.expiryDate ? formatDateKarachi(detailBatch.expiryDate) : 'None'}
                      </div>
                    </div>
                    {isOwner && (
                      <div>
                        <div className="text-slate-500">Unit Cost / Value</div>
                        <div className="mt-1 font-mono font-semibold text-blue-700">
                          {formatPKR(detailBatch.unitCostSnapshotPaisa ?? 0)} (
                          {formatPKR(detailBatch.remainingCostValuePaisa ?? 0)})
                        </div>
                      </div>
                    )}
                  </div>

                  {detailBatch.quarantineReason && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                      <strong>Quarantine Note:</strong> {detailBatch.quarantineReason}
                    </div>
                  )}
                  {detailBatch.writtenOffReason && (
                    <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
                      <strong>Write-Off ({formatQty(detailBatch.writtenOffQty)} units · {detailBatch.writtenOffType}):</strong>{' '}
                      {detailBatch.writtenOffReason}
                    </div>
                  )}

                  <div>
                    <h4 className="font-display text-xs font-semibold text-slate-800 mb-2">
                      Batch Stock Movements ({detailMovements.length})
                    </h4>
                    <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg max-h-64 overflow-y-auto">
                      {detailMovements.length === 0 ? (
                        <div className="p-4 text-center text-xs text-slate-500">
                          No ledger movements linked directly to this batch yet.
                        </div>
                      ) : (
                        detailMovements.map((m) => (
                          <div key={m.id} className="px-3.5 py-2.5 flex items-center justify-between text-xs">
                            <div>
                              <div className="font-medium text-slate-900 capitalize">
                                {m.movementType.replace(/_/g, ' ')} · {m.userName || 'System'}
                              </div>
                              <div className="text-slate-500">
                                {m.reason} · {formatDateTimeKarachi(m.createdAt)}
                              </div>
                            </div>
                            <div className="text-right font-mono tabular-nums">
                              <span
                                className={
                                  m.quantityChange > 0
                                    ? 'text-emerald-700 font-semibold'
                                    : m.quantityChange < 0
                                    ? 'text-rose-700 font-semibold'
                                    : 'text-slate-600'
                                }
                              >
                                {m.quantityChange > 0 ? `+${formatQty(m.quantityChange)}` : formatQty(m.quantityChange)}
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
                </div>
              )
            )}
          </div>
        </div>
      )}

      {/* Quarantine / Release / Write-Off Modal */}
      {actionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <form
            onSubmit={handleSubmitAction}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle
                className={`h-5 w-5 ${
                  actionModal.mode === 'write_off'
                    ? 'text-rose-700'
                    : actionModal.mode === 'release'
                    ? 'text-emerald-700'
                    : 'text-amber-700'
                }`}
              />
              <h3 className="font-display text-base font-semibold text-slate-900">
                {actionModal.mode === 'quarantine'
                  ? 'Quarantine Stock Batch'
                  : actionModal.mode === 'release'
                  ? 'Release Batch from Quarantine'
                  : 'Write Off Batch Stock'}
              </h3>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-1">
              <div className="font-semibold text-slate-900">{actionModal.batch.productName}</div>
              <div className="font-mono text-slate-600">
                Batch: {actionModal.batch.batchNumber} · Available: {formatQty(actionModal.batch.remainingQuantity)}{' '}
                {actionModal.batch.unit}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Quantity ({actionModal.batch.unit})
                </label>
                <input
                  type="number"
                  required
                  min={0.001}
                  max={actionModal.batch.remainingQuantity}
                  step="any"
                  value={actionQty}
                  onChange={(e) => setActionQty(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>

              {actionModal.mode === 'write_off' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Write-Off Type
                  </label>
                  <select
                    value={writeOffType}
                    onChange={(e) => setWriteOffType(e.target.value as 'expired' | 'damaged' | 'lost')}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="expired">Expired</option>
                    <option value="damaged">Damaged</option>
                    <option value="lost">Lost / Shrinkage</option>
                  </select>
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Reason <span className="text-rose-600">*</span>
              </label>
              <input
                type="text"
                required
                value={actionReason}
                onChange={(e) => setActionReason(e.target.value)}
                placeholder={
                  actionModal.mode === 'quarantine'
                    ? 'e.g. Packaging inspection hold'
                    : actionModal.mode === 'release'
                    ? 'e.g. Passed QA inspection'
                    : 'e.g. Expired on shelf or broken seals'
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Notes (Optional)</label>
              <textarea
                rows={2}
                value={actionNotes}
                onChange={(e) => setActionNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setActionModal(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingAction}
                className={`rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-60 ${
                  actionModal.mode === 'write_off'
                    ? 'bg-rose-700 hover:bg-rose-800'
                    : actionModal.mode === 'release'
                    ? 'bg-emerald-700 hover:bg-emerald-800'
                    : 'bg-amber-700 hover:bg-amber-800'
                }`}
              >
                {submittingAction ? 'Applying...' : 'Confirm Action'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
