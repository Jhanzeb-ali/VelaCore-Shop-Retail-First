import React, { useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatDateKarachi, formatPKR } from '../lib/format.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useShopScope } from '../context/ShopScopeContext.tsx';
import { TargetShopBanner, useTargetWriteShop } from '../components/OwnerWriteShopSelector.tsx';
import { formatShopLabel } from '../components/ShopBadge.tsx';
import { SettingsPanelSkeleton } from '../components/Loaders.tsx';
import {
  addQty,
  compareQty,
  formatQty,
  parseQuantityStrict,
  subQty,
  type InventoryAdjustmentType,
} from '../shared/catalog.ts';

interface ProductInventoryOption {
  id: number;
  shopId?: number;
  shopCode?: string | null;
  shopName?: string | null;
  name: string;
  sku: string;
  unit: string;
  quantityOnHand: number;
  weightedAverageCostPaisa?: number;
}

interface ProductBatchOption {
  id: number;
  batchNumber: string;
  expiryDate: string | null;
  remainingQuantity: number;
  status: string;
  effectiveStatus: string;
}

export const StockAdjustmentPage: React.FC<{
  onNavigate: (path: string) => void;
  initialProductId?: number;
}> = ({ onNavigate, initialProductId }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const { isAllShopsMode } = useShopScope();
  const base = isOwner ? '/owner' : '/seller';
  const { overrideShopId, setOverrideShopId, shopHeaders, needsSelection, effectiveShopId } =
    useTargetWriteShop();

  const [products, setProducts] = useState<ProductInventoryOption[]>([]);
  const [productBatches, setProductBatches] = useState<ProductBatchOption[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState<string>('');
  const [batchNumber, setBatchNumber] = useState('');
  const [manufacturingDate, setManufacturingDate] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [productSearch, setProductSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string>(
    initialProductId ? String(initialProductId) : ''
  );
  const [adjustmentType, setAdjustmentType] = useState<InventoryAdjustmentType>(
    isOwner ? 'manual_decrease' : 'manual_increase'
  );
  const [quantity, setQuantity] = useState('1');
  const [countedQuantity, setCountedQuantity] = useState('0');
  const [unitCostPkr, setUnitCostPkr] = useState('');
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');

  const [loading, setLoading] = useState(true);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadProducts = async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ items: ProductInventoryOption[] }>(
        '/api/inventory?pageSize=200',
        { headers: shopHeaders }
      );
      setProducts(res.items);
      if (!selectedId && res.items.length > 0) {
        const first = res.items[0];
        setSelectedId(String(first.id));
        setCountedQuantity(String(first.quantityOnHand));
      } else if (selectedId) {
        const match = res.items.find((p) => String(p.id) === selectedId);
        if (match) {
          setCountedQuantity(String(match.quantityOnHand));
        } else if (res.items.length > 0) {
          setSelectedId(String(res.items[0].id));
          setCountedQuantity(String(res.items[0].quantityOnHand));
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load products');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadProducts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveShopId]);

  useEffect(() => {
    setSelectedBatchId('');
    if (!selectedId) {
      setProductBatches([]);
      return;
    }
    let cancelled = false;
    apiFetch<{ batches?: ProductBatchOption[] }>(`/api/inventory/${selectedId}`, {
      headers: shopHeaders,
    })
      .then((res) => {
        if (!cancelled) {
          setProductBatches((res.batches || []).filter((b) => b.remainingQuantity > 0));
        }
      })
      .catch(() => {
        if (!cancelled) setProductBatches([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, shopHeaders]);

  const filteredProducts = products.filter((p) => {
    if (!productSearch.trim()) return true;
    const q = productSearch.trim().toLowerCase();
    return p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q);
  });

  const selectedProduct = products.find((p) => String(p.id) === selectedId) || null;
  const currentQty = selectedProduct?.quantityOnHand ?? 0;

  const safeQtyValue = (() => {
    try {
      return quantity.trim() === ''
        ? 0
        : parseQuantityStrict(quantity, { allowZero: true, max: 1_000_000 });
    } catch {
      return 0;
    }
  })();
  const safeCountedValue = (() => {
    try {
      return countedQuantity.trim() === ''
        ? 0
        : parseQuantityStrict(countedQuantity, { allowZero: true, max: 1_000_000 });
    } catch {
      return 0;
    }
  })();

  let projectedDelta = 0;
  if (adjustmentType === 'stock_correction') {
    projectedDelta = subQty(safeCountedValue, currentQty);
  } else if (adjustmentType === 'manual_increase') {
    projectedDelta = safeQtyValue;
  } else {
    projectedDelta = -safeQtyValue;
  }
  const projectedNewQty = addQty(currentQty, projectedDelta);

  const handleRequestConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    if (!selectedProduct) {
      setError('Please select a product.');
      return;
    }
    try {
      if (adjustmentType === 'stock_correction') {
        parseQuantityStrict(countedQuantity, {
          allowZero: true,
          max: 1_000_000,
          label: 'Counted quantity',
        });
      } else {
        parseQuantityStrict(quantity, {
          allowZero: false,
          min: 0.001,
          max: 1_000_000,
          label: 'Affected quantity',
        });
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Enter a valid quantity (up to 3 decimals).');
      return;
    }
    if (!reason.trim()) {
      setError('Adjustment reason is required.');
      return;
    }
    if (adjustmentType === 'stock_correction' && compareQty(projectedDelta, 0) === 0) {
      setError('Counted quantity matches current system stock. No adjustment needed.');
      return;
    }
    if (compareQty(projectedNewQty, 0) < 0) {
      setError(
        `Adjustment rejected: negative stock is not allowed (current: ${formatQty(currentQty)}, projected: ${formatQty(projectedNewQty)}).`
      );
      return;
    }
    setConfirmOpen(true);
  };

  const handleApply = async () => {
    if (!selectedProduct || submitting) return;
    if (needsSelection) {
      setError('Select a target branch shop first.');
      setConfirmOpen(false);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const idempotencyKey = `adj_${selectedProduct.id}_${Date.now()}_${Math.random()
        .toString(36)
        .slice(2, 8)}`;

      const endpoint =
        adjustmentType === 'damaged'
          ? '/api/inventory/damaged'
          : adjustmentType === 'expired'
          ? '/api/inventory/expired'
          : '/api/inventory/adjustments';

      const payload: Record<string, unknown> = {
        productId: selectedProduct.id,
        reason: reason.trim(),
        notes: notes.trim() || null,
        idempotencyKey,
      };

      if (adjustmentType !== 'manual_increase' && selectedBatchId) {
        payload.batchId = Number(selectedBatchId);
      }

      if (adjustmentType === 'damaged' || adjustmentType === 'expired') {
        payload.quantity = parseQuantityStrict(quantity, {
          allowZero: false,
          min: 0.001,
          max: 1_000_000,
          label: 'Affected quantity',
        });
      } else if (adjustmentType === 'stock_correction') {
        payload.adjustmentType = 'stock_correction';
        payload.countedQuantity = parseQuantityStrict(countedQuantity, {
          allowZero: true,
          max: 1_000_000,
          label: 'Counted quantity',
        });
      } else {
        payload.adjustmentType = adjustmentType;
        payload.quantity = parseQuantityStrict(quantity, {
          allowZero: false,
          min: 0.001,
          max: 1_000_000,
          label: 'Affected quantity',
        });
        if (adjustmentType === 'manual_increase') {
          if (isOwner && unitCostPkr.trim() !== '') payload.unitCostPkr = unitCostPkr.trim();
          if (batchNumber.trim()) payload.batchNumber = batchNumber.trim();
          if (manufacturingDate) payload.manufacturingDate = manufacturingDate;
          if (expiryDate) payload.expiryDate = expiryDate;
        }
      }

      await apiFetch(endpoint, {
        method: 'POST',
        headers: shopHeaders,
        body: JSON.stringify(payload),
      });

      setConfirmOpen(false);
      setSuccessMsg(
        `Recorded ${adjustmentType.replace(/_/g, ' ')} for "${selectedProduct.name}" (${formatQty(currentQty)} → ${formatQty(projectedNewQty)} ${selectedProduct.unit}).`
      );
      setReason('');
      setNotes('');
      setQuantity('1');
      setSelectedBatchId('');
      setBatchNumber('');
      setManufacturingDate('');
      setExpiryDate('');
      await loadProducts();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to apply inventory adjustment');
      setConfirmOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-3xl space-y-6">
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => onNavigate(`${base}/inventory`)}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Inventory
        </button>
      </div>

      <TargetShopBanner
        label="Stock Adjustment Branch"
        overrideShopId={overrideShopId}
        setOverrideShopId={setOverrideShopId}
      />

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

      {loading && products.length === 0 ? (
        <SettingsPanelSkeleton />
      ) : (
      <form
        onSubmit={handleRequestConfirm}
        className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
      >
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">
            {isOwner
              ? 'Stock Adjustment & Damaged / Expired Removal'
              : 'Add Stock & Report Damaged / Expired Items'}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Every adjustment creates a permanent, audited movement in the inventory ledger. Negative
            stock is strictly blocked.
          </p>
        </div>

        {!isOwner && (
          <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs text-blue-900 flex items-start gap-2">
            <ShieldCheck className="h-4 w-4 text-blue-700 shrink-0 mt-0.5" />
            <span>
              <strong>Branch Anti-Fraud Controls:</strong> Unexplained manual stock decreases, lost
              stock write-offs, and unit cost changes are restricted to the Owner. Every stock
              adjustment you submit permanently records your name and sends an instant alert to the
              Owner.
            </span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Filter Product</label>
            <input
              type="text"
              value={productSearch}
              onChange={(e) => setProductSearch(e.target.value)}
              placeholder="Search name or SKU..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Select Product</label>
            <select
              value={selectedId}
              disabled={loading}
              onChange={(e) => {
                const val = e.target.value;
                setSelectedId(val);
                const prod = products.find((p) => String(p.id) === val);
                if (prod) setCountedQuantity(String(prod.quantityOnHand));
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              {filteredProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {isOwner && isAllShopsMode && (p.shopCode || p.shopName)
                    ? `[${formatShopLabel(p)}] `
                    : ''}
                  {p.name} ({p.sku}) — {formatQty(p.quantityOnHand)} {p.unit}
                </option>
              ))}
            </select>
          </div>
        </div>

        {selectedProduct && (
          <div
            className={`grid ${isOwner ? 'grid-cols-3' : 'grid-cols-2'} gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs`}
          >
            <div>
              <div className="text-slate-500">Current System Stock</div>
              <div className="font-mono text-sm font-semibold text-slate-900 mt-0.5">
                {formatQty(selectedProduct.quantityOnHand)} {selectedProduct.unit}
              </div>
            </div>
            {isOwner && (
              <div>
                <div className="text-slate-500">Weighted Avg Cost</div>
                <div className="font-mono text-sm font-semibold text-slate-900 mt-0.5">
                  {formatPKR(selectedProduct.weightedAverageCostPaisa ?? 0)}
                </div>
              </div>
            )}
            <div>
              <div className="text-slate-500">Projected Stock After</div>
              <div
                className={`font-mono text-sm font-semibold mt-0.5 ${
                  projectedNewQty < 0 ? 'text-rose-700' : 'text-blue-700'
                }`}
              >
                {formatQty(projectedNewQty)} {selectedProduct.unit} (
                {projectedDelta > 0 ? `+${formatQty(projectedDelta)}` : formatQty(projectedDelta)})
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Adjustment Type
            </label>
            <select
              value={adjustmentType}
              onChange={(e) => setAdjustmentType(e.target.value as InventoryAdjustmentType)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="manual_increase">Manual Stock Increase (+)</option>
              {isOwner && <option value="manual_decrease">Manual Stock Decrease (-)</option>}
              <option value="damaged">Damaged Stock (-)</option>
              <option value="expired">Expired Stock (-)</option>
              {isOwner && <option value="lost">Lost / Missing Stock (-)</option>}
              <option value="stock_correction">Physical Stock Count Correction</option>
            </select>
          </div>

          {adjustmentType === 'stock_correction' ? (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Actual Physical Counted Quantity
              </label>
              <input
                type="number"
                required
                min={0}
                max={1000000}
                step="any"
                value={countedQuantity}
                onChange={(e) => setCountedQuantity(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Affected Quantity ({selectedProduct?.unit || 'Units'})
              </label>
              <input
                type="number"
                required
                min={0.001}
                max={1000000}
                step="any"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
          )}
        </div>

        {adjustmentType === 'manual_increase' ? (
          <div className={`grid grid-cols-1 sm:grid-cols-2 ${isOwner ? 'lg:grid-cols-4' : 'lg:grid-cols-3'} gap-3`}>
            {isOwner && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Unit Cost Override (PKR)
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={unitCostPkr}
                  onChange={(e) => setUnitCostPkr(e.target.value)}
                  placeholder={
                    selectedProduct
                      ? ((selectedProduct.weightedAverageCostPaisa ?? 0) / 100).toFixed(2)
                      : '0.00'
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Batch # (Optional)
              </label>
              <input
                type="text"
                value={batchNumber}
                onChange={(e) => setBatchNumber(e.target.value)}
                placeholder="Auto-generated if blank"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Mfg Date</label>
              <input
                type="date"
                value={manufacturingDate}
                onChange={(e) => setManufacturingDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Expiry Date</label>
              <input
                type="date"
                value={expiryDate}
                onChange={(e) => setExpiryDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>
        ) : (
          productBatches.length > 0 && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Target Batch (Optional — defaults to automatic FEFO / batch allocation)
              </label>
              <select
                value={selectedBatchId}
                onChange={(e) => setSelectedBatchId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono"
              >
                <option value="">Auto-allocate from eligible batches</option>
                {productBatches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.batchNumber} · Qty: {formatQty(b.remainingQuantity)} ·{' '}
                    {b.expiryDate ? `Exp: ${formatDateKarachi(b.expiryDate)}` : 'No Expiry'} ·{' '}
                    {b.effectiveStatus}
                  </option>
                ))}
              </select>
            </div>
          )
        )}

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Reason</label>
          <input
            type="text"
            required
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Broken glass bottles on shelf 3, expired stock batch, or monthly audit"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Additional Notes (Optional)
          </label>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => onNavigate(`${base}/inventory`)}
            className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={loading || !selectedProduct || needsSelection}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Review & Apply Adjustment
          </button>
        </div>
      </form>
      )}

      {confirmOpen && selectedProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-lg">
            <h3 className="font-display text-base font-semibold text-slate-900">
              Confirm Stock Adjustment
            </h3>
            <p className="text-sm text-slate-600">
              Apply <strong>{adjustmentType.replace(/_/g, ' ')}</strong> on{' '}
              <strong>{selectedProduct.name}</strong>?
            </p>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-1 font-mono">
              <div>
                Current Stock: {formatQty(currentQty)} {selectedProduct.unit}
              </div>
              <div>
                Adjustment Delta:{' '}
                {projectedDelta > 0 ? `+${formatQty(projectedDelta)}` : formatQty(projectedDelta)}{' '}
                {selectedProduct.unit}
              </div>
              <div className="font-semibold text-slate-900">
                New Stock Balance: {formatQty(projectedNewQty)} {selectedProduct.unit}
              </div>
              <div className="font-sans text-slate-600 pt-1">Reason: {reason}</div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleApply}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
              >
                {submitting ? 'Saving...' : 'Confirm & Record Movement'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
