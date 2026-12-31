import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  CheckCircle2,
  ClipboardCheck,
  Save,
} from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api.ts';
import { formatDateKarachi, formatDateTimeKarachi, formatPKR, makeIdempotencyKey } from '../lib/format.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useTargetWriteShop } from '../components/OwnerWriteShopSelector.tsx';
import { DetailPageSkeleton } from '../components/Loaders.tsx';
import {
  addQty,
  calcAmountPaisaForQty,
  compareQty,
  formatQty,
  parseQuantityStrict,
  subQty,
} from '../shared/catalog.ts';

interface StockCountItemRow {
  id: number;
  productId: number;
  productName: string;
  sku: string;
  unit: string;
  categoryName: string | null;
  batchId: number | null;
  batchNumberSnapshot: string | null;
  expiryDateSnapshot: string | null;
  batchStatus: string | null;
  liveSystemQty: number;
  hasLiveDrift: boolean;
  wacPaisa?: number;
  expectedQuantity: number;
  countedQuantity: number | null;
  differenceQuantity: number;
  varianceCostImpactPaisa?: number;
  concurrentMovementDetected: boolean;
  currentSystemQtyAtConfirm: number | null;
  adjustmentReason: string | null;
  notes: string | null;
  appliedMovementId: number | null;
}

interface StockCountDetailResponse {
  stockCount: {
    id: number;
    countNumber: string;
    status: 'in_progress' | 'completed' | 'cancelled';
    scopeType: string;
    categoryId: number | null;
    notes: string | null;
    startedByName: string | null;
    completedByName: string | null;
    cancelledByName: string | null;
    startedAt: string;
    completedAt: string | null;
    cancelledAt: string | null;
    cancelReason: string | null;
  };
  items: StockCountItemRow[];
}

interface StaleItemWarning {
  itemId: number;
  productName: string;
  batchNumberSnapshot: string | null;
  frozenExpectedQty: number;
  currentSystemQty: number;
  countedQuantity: number;
}

export const StockCountDetailPage: React.FC<{
  countId: number;
  onNavigate: (path: string) => void;
}> = ({ countId, onNavigate }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const base = isOwner ? '/owner' : '/seller';
  const { shopHeaders } = useTargetWriteShop();

  const [data, setData] = useState<StockCountDetailResponse | null>(null);
  const [edits, setEdits] = useState<
    Record<number, { counted: string; reason: string; notes: string }>
  >({});
  const [sessionNotes, setSessionNotes] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [staleConflict, setStaleConflict] = useState<StaleItemWarning[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<StockCountDetailResponse>(`/api/inventory/stock-counts/${countId}`);
      setData(res);
      setSessionNotes(res.stockCount.notes || '');
      const initEdits: Record<number, { counted: string; reason: string; notes: string }> = {};
      for (const item of res.items) {
        initEdits[item.id] = {
          counted: item.countedQuantity === null ? '' : String(item.countedQuantity),
          reason: item.adjustmentReason || '',
          notes: item.notes || '',
        };
      }
      setEdits(initEdits);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load stock count');
    } finally {
      setLoading(false);
    }
  }, [countId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const buildDirtyUpdates = () => {
    if (!data) return [];
    const updates: Array<{
      itemId: number;
      countedQuantity: number | null;
      adjustmentReason: string | null;
      notes: string | null;
    }> = [];

    for (const item of data.items) {
      const ed = edits[item.id];
      if (!ed) continue;
      let countedVal: number | null = null;
      if (ed.counted.trim() !== '') {
        try {
          countedVal = parseQuantityStrict(ed.counted.trim(), {
            allowZero: true,
            max: 1_000_000,
            label: `Counted quantity for ${item.productName}`,
          });
        } catch (err: unknown) {
          throw new Error(
            err instanceof Error
              ? err.message
              : `Invalid counted quantity for ${item.productName}. Must be >= 0 (up to 3 decimals).`
          );
        }
      }
      const prevCounted = item.countedQuantity;
      const prevReason = item.adjustmentReason || '';
      const prevNotes = item.notes || '';
      const qtyChanged =
        (countedVal === null) !== (prevCounted === null) ||
        (countedVal !== null && prevCounted !== null && compareQty(countedVal, prevCounted) !== 0);
      if (
        qtyChanged ||
        ed.reason.trim() !== prevReason ||
        ed.notes.trim() !== prevNotes
      ) {
        updates.push({
          itemId: item.id,
          countedQuantity: countedVal,
          adjustmentReason: ed.reason.trim() || null,
          notes: ed.notes.trim() || null,
        });
      }
    }
    return updates;
  };

  const handleSaveProgress = async (): Promise<boolean> => {
    if (!data || saving) return false;
    setError(null);
    setSuccessMsg(null);
    let updates;
    try {
      updates = buildDirtyUpdates();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Invalid count entries');
      return false;
    }

    if (updates.length === 0 && sessionNotes.trim() === (data.stockCount.notes || '')) {
      setSuccessMsg('No unsaved changes.');
      return true;
    }

    if (updates.length === 0 && data.items.length > 0) {
      const first = data.items[0];
      const ed = edits[first.id];
      updates = [
        {
          itemId: first.id,
          countedQuantity: ed?.counted.trim() === '' ? null : Number(ed.counted.trim()),
          adjustmentReason: ed?.reason.trim() || null,
          notes: ed?.notes.trim() || null,
        },
      ];
    }

    setSaving(true);
    try {
      const res = await apiFetch<StockCountDetailResponse>(`/api/inventory/stock-counts/${countId}`, {
        method: 'PATCH',
        headers: shopHeaders,
        body: JSON.stringify({
          notes: sessionNotes.trim() || null,
          items: updates,
        }),
      });
      setData(res);
      setSuccessMsg('Stock count worksheet saved.');
      return true;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save count progress');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleComplete = async (acknowledgeConcurrentChanges = false) => {
    if (!data || completing) return;
    setError(null);
    setSuccessMsg(null);

    // Check locally that all rows are filled
    for (const item of data.items) {
      const ed = edits[item.id];
      if (!ed || ed.counted.trim() === '') {
        setError(`Enter a physical counted quantity for "${item.productName}" before completing.`);
        return;
      }
      let countedVal: number;
      try {
        countedVal = parseQuantityStrict(ed.counted.trim(), {
          allowZero: true,
          max: 1_000_000,
          label: `Counted quantity for "${item.productName}"`,
        });
      } catch (err: unknown) {
        setError(
          err instanceof Error
            ? err.message
            : `Invalid counted quantity for "${item.productName}".`
        );
        return;
      }
      if (compareQty(countedVal, item.expectedQuantity) !== 0 && !ed.reason.trim()) {
        setError(`Please enter an adjustment reason for variance on "${item.productName}".`);
        return;
      }
    }

    const savedOk = await handleSaveProgress();
    if (!savedOk) return;

    setCompleting(true);
    try {
      await apiFetch(`/api/inventory/stock-counts/${countId}/complete`, {
        method: 'POST',
        headers: shopHeaders,
        body: JSON.stringify({
          acknowledgeConcurrentChanges,
          notes: sessionNotes.trim() || null,
          idempotencyKey: makeIdempotencyKey(`sc_comp_${countId}`),
        }),
      });
      setStaleConflict(null);
      setSuccessMsg('Stock count completed and inventory balances updated.');
      await loadDetail();
    } catch (err: unknown) {
      if (err instanceof ApiError && err.code === 'CONCURRENT_STOCK_MOVEMENT') {
        const items = Array.isArray(err.data?.staleItems)
          ? (err.data?.staleItems as StaleItemWarning[])
          : [];
        setStaleConflict(items);
      } else {
        setError(err instanceof Error ? err.message : 'Failed to complete stock count');
      }
    } finally {
      setCompleting(false);
    }
  };

  const handleCancelCount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelReason.trim() || cancelling) return;
    setCancelling(true);
    setError(null);
    try {
      await apiFetch(`/api/inventory/stock-counts/${countId}/cancel`, {
        method: 'POST',
        headers: shopHeaders,
        body: JSON.stringify({ reason: cancelReason.trim() }),
      });
      setCancelModalOpen(false);
      setSuccessMsg('Stock count session cancelled. No inventory adjustments were applied.');
      await loadDetail();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to cancel stock count');
    } finally {
      setCancelling(false);
    }
  };

  const fillUncountedWithExpected = () => {
    if (!data) return;
    setEdits((prev) => {
      const next = { ...prev };
      for (const item of data.items) {
        const cur = next[item.id];
        if (!cur || cur.counted.trim() === '') {
          next[item.id] = {
            counted: String(item.expectedQuantity),
            reason: cur?.reason || '',
            notes: cur?.notes || '',
          };
        }
      }
      return next;
    });
  };

  const summaryStats = useMemo(() => {
    if (!data) return { total: 0, counted: 0, variances: 0, netUnits: 0, costImpactPaisa: 0 };
    let counted = 0;
    let variances = 0;
    let netUnits = 0;
    let costImpactPaisa = 0;
    for (const item of data.items) {
      const ed = edits[item.id];
      const raw = ed ? ed.counted.trim() : item.countedQuantity === null ? '' : String(item.countedQuantity);
      if (raw !== '') {
        counted += 1;
        const val = Number(raw);
        const diff =
          data.stockCount.status === 'completed'
            ? item.differenceQuantity
            : Number.isFinite(val)
              ? subQty(val, item.expectedQuantity)
              : 0;
        if (compareQty(diff, 0) !== 0) {
          variances += 1;
          netUnits = addQty(netUnits, diff);
          if (isOwner) {
            costImpactPaisa += calcAmountPaisaForQty(Number(item.wacPaisa ?? 0), diff);
          }
        }
      }
    }
    return {
      total: data.items.length,
      counted,
      variances,
      netUnits,
      costImpactPaisa,
    };
  }, [data, edits, isOwner]);

  if (loading) {
    return <DetailPageSkeleton />;
  }

  if (!data) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={() => onNavigate(`${base}/inventory/stock-counts`)}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Stock Counts
        </button>
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700">
          {error || 'Stock count session not found'}
        </div>
      </div>
    );
  }

  const sc = data.stockCount;
  const isEditable = sc.status === 'in_progress';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate(`${base}/inventory/stock-counts`)}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="h-4 w-4" />
            All Counts
          </button>
          <span className="text-slate-300">|</span>
          <span className="font-mono text-sm font-bold text-slate-900">{sc.countNumber}</span>
          <span
            className={`rounded-md border px-2 py-0.5 text-xs font-medium capitalize ${
              sc.status === 'completed'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : sc.status === 'in_progress'
                ? 'border-amber-200 bg-amber-50 text-amber-800'
                : 'border-slate-200 bg-slate-100 text-slate-600'
            }`}
          >
            {sc.status.replace('_', ' ')}
          </span>
        </div>

        {isEditable && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={fillUncountedWithExpected}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Fill Uncounted = Expected
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSaveProgress()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? 'Saving...' : 'Save Progress'}
            </button>
            <button
              type="button"
              onClick={() => setCancelModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100"
            >
              <Ban className="h-3.5 w-3.5" />
              Cancel Count
            </button>
            <button
              type="button"
              disabled={completing}
              onClick={() => void handleComplete(false)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
            >
              <ClipboardCheck className="h-3.5 w-3.5" />
              {completing ? 'Completing...' : 'Complete & Apply Adjustments'}
            </button>
          </div>
        )}
      </div>

      {/* KPI Strip */}
      <div className={`grid grid-cols-2 ${isOwner ? 'md:grid-cols-5' : 'md:grid-cols-4'} gap-3`}>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Lines Counted</div>
          <div className="mt-1 font-mono text-base font-semibold text-slate-900">
            {summaryStats.counted} / {summaryStats.total}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Variance Lines</div>
          <div className="mt-1 font-mono text-base font-semibold text-amber-700">
            {summaryStats.variances}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Net Variance Units</div>
          <div
            className={`mt-1 font-mono text-base font-semibold ${
              summaryStats.netUnits > 0
                ? 'text-emerald-700'
                : summaryStats.netUnits < 0
                ? 'text-rose-700'
                : 'text-slate-900'
            }`}
          >
            {summaryStats.netUnits > 0
              ? `+${formatQty(summaryStats.netUnits)}`
              : formatQty(summaryStats.netUnits)}
          </div>
        </div>
        {isOwner && (
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <div className="text-xs text-slate-500">Est. Cost Impact</div>
            <div className="mt-1 font-mono text-base font-semibold text-blue-700">
              {formatPKR(summaryStats.costImpactPaisa)}
            </div>
          </div>
        )}
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Started At (PKT)</div>
          <div className="mt-1 font-mono text-xs font-medium text-slate-800">
            {formatDateTimeKarachi(sc.startedAt)}
          </div>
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
      {sc.cancelReason && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-700">
          <strong>Cancellation Reason:</strong> {sc.cancelReason}
        </div>
      )}

      {/* Worksheet */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">Product</th>
                <th className="px-4 py-3">Batch / Expiry</th>
                <th className="px-4 py-3 text-right">Expected (Frozen)</th>
                <th className="px-4 py-3 text-right">Live Stock</th>
                <th className="px-4 py-3 text-center">Physical Count</th>
                <th className="px-4 py-3 text-right">Variance</th>
                {isOwner && <th className="px-4 py-3 text-right">Cost Impact</th>}
                <th className="px-4 py-3">Variance Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.map((item) => {
                const ed = edits[item.id] || { counted: '', reason: '', notes: '' };
                const countedNum = ed.counted.trim() === '' ? null : Number(ed.counted.trim());
                const variance =
                  sc.status === 'completed'
                    ? item.differenceQuantity
                    : countedNum === null || !Number.isFinite(countedNum)
                    ? 0
                    : subQty(countedNum, item.expectedQuantity);
                const costImpact =
                  sc.status === 'completed'
                    ? Number(item.varianceCostImpactPaisa ?? 0)
                    : calcAmountPaisaForQty(Number(item.wacPaisa ?? 0), variance);
                return (
                  <tr key={item.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{item.productName}</div>
                      <div className="text-xs font-mono text-slate-500">
                        {item.sku} · {item.categoryName || 'Uncategorized'}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs font-mono">
                      <div>{item.batchNumberSnapshot || 'Product Level'}</div>
                      {item.expiryDateSnapshot && (
                        <div className="text-[11px] text-slate-400">
                          Exp: {formatDateKarachi(item.expiryDateSnapshot)}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                      {formatQty(item.expectedQuantity)} {item.unit}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">
                      <span className={item.hasLiveDrift ? 'font-semibold text-amber-700' : 'text-slate-600'}>
                        {formatQty(item.liveSystemQty)}
                      </span>
                      {item.hasLiveDrift && isEditable && (
                        <div className="text-[10px] text-amber-700 font-sans">Moved since start</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-center">
                      {isEditable ? (
                        <input
                          type="number"
                          min={0}
                          max={1000000}
                          step="any"
                          value={ed.counted}
                          onChange={(e) =>
                            setEdits((prev) => ({
                              ...prev,
                              [item.id]: { ...ed, counted: e.target.value },
                            }))
                          }
                          placeholder="Qty"
                          className="w-24 rounded-lg border border-slate-300 px-2 py-1.5 text-center font-mono text-sm tabular-nums"
                        />
                      ) : (
                        <span className="font-mono font-semibold text-slate-900">
                          {item.countedQuantity === null ? '—' : formatQty(item.countedQuantity)}
                        </span>
                      )}
                    </td>
                    <td
                      className={`px-4 py-3 text-right font-mono font-semibold tabular-nums ${
                        variance > 0
                          ? 'text-emerald-700'
                          : variance < 0
                          ? 'text-rose-700'
                          : 'text-slate-500'
                      }`}
                    >
                      {countedNum === null && isEditable
                        ? '—'
                        : variance > 0
                        ? `+${formatQty(variance)}`
                        : formatQty(variance)}
                    </td>
                    {isOwner && (
                      <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-700">
                        {countedNum === null && isEditable ? '—' : formatPKR(costImpact)}
                      </td>
                    )}
                    <td className="px-4 py-3">
                      {isEditable ? (
                        <input
                          type="text"
                          value={ed.reason}
                          onChange={(e) =>
                            setEdits((prev) => ({
                              ...prev,
                              [item.id]: { ...ed, reason: e.target.value },
                            }))
                          }
                          placeholder={variance !== 0 ? 'Required for variance' : 'Optional note'}
                          className={`w-full min-w-[160px] rounded-lg border px-2.5 py-1.5 text-xs ${
                            variance !== 0 && !ed.reason.trim()
                              ? 'border-amber-400 bg-amber-50/40'
                              : 'border-slate-200'
                          }`}
                        />
                      ) : (
                        <span className="text-xs text-slate-600">{item.adjustmentReason || '—'}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Stale Stock Conflict Confirmation Modal */}
      {staleConflict && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-4">
          <div className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-xl">
            <div className="flex items-center gap-2 text-amber-700">
              <AlertTriangle className="h-5 w-5" />
              <h3 className="font-display text-base font-semibold text-slate-900">
                Stock Changed During This Count
              </h3>
            </div>
            <p className="text-xs text-slate-600">
              Sales, purchases, or adjustments modified the live stock of the items below since this count session started. Review the live system quantities before applying your physical counted values:
            </p>
            <div className="max-h-56 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100 text-xs">
              {staleConflict.map((sItem) => (
                <div key={sItem.itemId} className="p-3 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-slate-900">{sItem.productName}</div>
                    <div className="font-mono text-slate-500">
                      Batch: {sItem.batchNumberSnapshot || 'N/A'}
                    </div>
                  </div>
                  <div className="text-right font-mono tabular-nums">
                    <div>
                      Frozen: {formatQty(sItem.frozenExpectedQty)} → Live:{' '}
                      <strong>{formatQty(sItem.currentSystemQty)}</strong>
                    </div>
                    <div className="text-blue-700">Counted: {formatQty(sItem.countedQuantity)}</div>
                  </div>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setStaleConflict(null);
                  void loadDetail();
                }}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Refresh Worksheet
              </button>
              <button
                type="button"
                disabled={completing}
                onClick={() => void handleComplete(true)}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
              >
                Acknowledge &amp; Apply Physical Counts
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cancel Modal */}
      {cancelModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <form
            onSubmit={handleCancelCount}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-xl"
          >
            <h3 className="font-display text-base font-semibold text-slate-900">
              Cancel Stock Count {sc.countNumber}?
            </h3>
            <p className="text-xs text-slate-600">
              Cancelling discards this count worksheet without creating any inventory adjustments.
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Cancellation Reason <span className="text-rose-600">*</span>
              </label>
              <input
                type="text"
                required
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="e.g. Store recount rescheduled"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCancelModalOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Keep Session
              </button>
              <button
                type="submit"
                disabled={cancelling}
                className="rounded-lg bg-rose-700 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-60"
              >
                {cancelling ? 'Cancelling...' : 'Confirm Cancel'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
