import React, { useState } from 'react';
import { PackagePlus, ShieldCheck, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { makeIdempotencyKey } from '../lib/format.ts';
import { addQty, formatQty, parseQuantityStrict } from '../shared/catalog.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { ShopBadge } from './ShopBadge.tsx';

export interface AddStockTarget {
  id: number;
  name: string;
  sku: string;
  unit: string;
  currentQty: number;
  shopId?: number | null;
  shopCode?: string | null;
  shopName?: string | null;
}

export const AddStockModal: React.FC<{
  target: AddStockTarget | null;
  onClose: () => void;
  onAdded: (result: { newQty: number; addedQty: number; productName: string }) => void;
}> = ({ target, onClose, onAdded }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';

  const [quantity, setQuantity] = useState('1');
  const [reason, setReason] = useState('New stock received');
  const [batchNumber, setBatchNumber] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [unitCostPkr, setUnitCostPkr] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!target) return null;

  let parsedQty = 0;
  try {
    if (quantity.trim() !== '') {
      parsedQty = parseQuantityStrict(quantity, {
        allowZero: false,
        min: 0.001,
        max: 1_000_000,
        label: 'Quantity to add',
      });
    }
  } catch {
    parsedQty = 0;
  }
  const projectedQty = addQty(target.currentQty, Math.max(0, parsedQty));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    let validatedQty: number;
    try {
      validatedQty = parseQuantityStrict(quantity, {
        allowZero: false,
        min: 0.001,
        max: 1_000_000,
        label: 'Quantity to add',
      });
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'Please enter a valid quantity greater than 0 (up to 3 decimal places).'
      );
      return;
    }
    if (!reason.trim()) {
      setError('Reason is required (e.g. "New delivery received").');
      return;
    }

    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        productId: target.id,
        adjustmentType: 'manual_increase',
        quantity: validatedQty,
        reason: reason.trim(),
        notes: notes.trim() || null,
        idempotencyKey: makeIdempotencyKey(`addstock_${target.id}`),
      };
      if (batchNumber.trim()) payload.batchNumber = batchNumber.trim();
      if (expiryDate) payload.expiryDate = expiryDate;
      if (isOwner && unitCostPkr.trim() !== '') {
        payload.unitCostPkr = unitCostPkr.trim();
      }

      const headers: HeadersInit = target.shopId
        ? { 'X-Shop-Id': String(target.shopId) }
        : {};

      const res = await apiFetch<{ newQty: number }>('/api/inventory/adjustments', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });

      onAdded({
        newQty: res.newQty ?? addQty(target.currentQty, validatedQty),
        addedQty: validatedQty,
        productName: target.name,
      });
      setQuantity('1');
      setReason('New stock received');
      setBatchNumber('');
      setExpiryDate('');
      setUnitCostPkr('');
      setNotes('');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to add stock');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden">
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-slate-200 bg-slate-50">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <PackagePlus className="h-4 w-4 text-emerald-700 shrink-0" />
              Add New Stock
            </div>
            <div className="text-xs text-slate-600 truncate">
              <span className="font-medium text-slate-900">{target.name}</span> ·{' '}
              <span className="font-mono">{target.sku}</span>
            </div>
            {(target.shopCode || target.shopName) && (
              <ShopBadge
                shopId={target.shopId}
                shopCode={target.shopCode}
                shopName={target.shopName}
              />
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {!isOwner && (
            <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-2 text-[11px] text-blue-900 flex items-start gap-2">
              <ShieldCheck className="h-3.5 w-3.5 text-blue-700 shrink-0 mt-0.5" />
              <span>
                Every stock addition is permanently recorded with your name and automatically sends
                an alert to the Owner.
              </span>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
            <div>
              <div className="text-slate-500">Current Stock</div>
              <div className="font-mono text-base font-semibold text-slate-900">
                {formatQty(target.currentQty)} {target.unit}
              </div>
            </div>
            <div>
              <div className="text-slate-500">After Adding</div>
              <div className="font-mono text-base font-semibold text-emerald-700">
                {formatQty(projectedQty)} {target.unit}
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Quantity to Add ({target.unit}) *
            </label>
            <input
              type="number"
              min={0.001}
              max={1000000}
              step="any"
              required
              autoFocus
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Reason / Delivery Note *
            </label>
            <input
              type="text"
              required
              maxLength={200}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. New stock received from supplier"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Batch # (optional)
              </label>
              <input
                type="text"
                maxLength={80}
                value={batchNumber}
                onChange={(e) => setBatchNumber(e.target.value)}
                placeholder="Auto if blank"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Expiry Date (optional)
              </label>
              <input
                type="date"
                value={expiryDate}
                onChange={(e) => setExpiryDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
          </div>

          {isOwner && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Unit Cost Override (PKR, optional)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={unitCostPkr}
                onChange={(e) => setUnitCostPkr(e.target.value)}
                placeholder="Leave blank to use current WAC"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Additional Notes (optional)
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Invoice/slip reference or carton details..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-60"
            >
              <PackagePlus className="h-3.5 w-3.5" />
              {submitting ? 'Adding Stock...' : `Add +${Math.max(0, parsedQty)} ${target.unit}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
