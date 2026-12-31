import React, { useEffect, useMemo, useState } from 'react';
import { Store } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useShopScope } from '../context/ShopScopeContext.tsx';

export function useTargetWriteShop() {
  const { user } = useAuth();
  const { activeShops, selectedShopId, selectedShop, isAllShopsMode } = useShopScope();
  const isOwner = user?.role === 'owner';

  const [overrideShopId, setOverrideShopId] = useState<number | ''>(() => {
    if (typeof selectedShopId === 'number') return selectedShopId;
    if (activeShops.length === 1) return activeShops[0].id;
    return '';
  });

  useEffect(() => {
    if (typeof selectedShopId === 'number') {
      setOverrideShopId(selectedShopId);
    } else if (activeShops.length === 1) {
      setOverrideShopId(activeShops[0].id);
    } else if (overrideShopId && !activeShops.some((s) => s.id === overrideShopId)) {
      setOverrideShopId('');
    }
  }, [selectedShopId, activeShops, overrideShopId]);

  const effectiveShopId = !isOwner
    ? user?.assignedShopId ?? null
    : typeof selectedShopId === 'number'
      ? selectedShopId
      : typeof overrideShopId === 'number'
        ? overrideShopId
        : null;

  const shopHeaders = useMemo(
    () => (effectiveShopId ? { 'X-Shop-Id': String(effectiveShopId) } : undefined),
    [effectiveShopId]
  );

  return {
    isOwner,
    isAllShopsMode,
    activeShops,
    selectedShop,
    overrideShopId,
    setOverrideShopId,
    effectiveShopId,
    shopHeaders,
    needsSelection: isOwner && !effectiveShopId,
  };
}

export const TargetShopBanner: React.FC<{
  label?: string;
  compact?: boolean;
  overrideShopId: number | '';
  setOverrideShopId: (id: number | '') => void;
}> = ({ label = 'Target Branch', compact = false, overrideShopId, setOverrideShopId }) => {
  const { user } = useAuth();
  const { activeShops, selectedShop, isAllShopsMode } = useShopScope();

  if (user?.role !== 'owner') {
    if (!user?.assignedShopName) return null;
    return (
      <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
        <Store className="h-3.5 w-3.5 text-blue-700 shrink-0" />
        <span className="font-medium">Branch:</span>
        <span className="font-mono text-slate-900">
          {user.assignedShopCode ? `${user.assignedShopCode} · ` : ''}
          {user.assignedShopName}
        </span>
      </div>
    );
  }

  if (!isAllShopsMode && selectedShop) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs text-blue-950">
        <div className="flex items-center gap-2 min-w-0">
          <Store className="h-3.5 w-3.5 text-blue-700 shrink-0" />
          <span className="font-medium shrink-0">{label}:</span>
          <span className="font-mono font-semibold truncate">
            {selectedShop.code} · {selectedShop.name}
          </span>
        </div>
        {selectedShop.city && (
          <span className="text-[11px] text-blue-700 shrink-0">{selectedShop.city}</span>
        )}
      </div>
    );
  }

  return (
    <div
      className={`rounded-lg border border-amber-200 bg-amber-50/80 ${
        compact ? 'p-2.5' : 'p-3'
      } flex flex-wrap items-center justify-between gap-3`}
    >
      <div className="flex items-center gap-2 text-xs text-amber-950">
        <Store className="h-4 w-4 text-amber-700 shrink-0" />
        <div>
          <span className="font-semibold">{label}:</span>{' '}
          <span className="text-amber-800">
            Select which active branch this record belongs to.
          </span>
        </div>
      </div>
      <select
        aria-label={label}
        required
        value={overrideShopId}
        onChange={(e) => setOverrideShopId(e.target.value ? Number(e.target.value) : '')}
        className="w-full sm:w-auto sm:min-w-[210px] max-w-full rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-900 focus:border-blue-600 focus:outline-none"
      >
        <option value="">-- Choose Active Shop --</option>
        {activeShops.map((s) => (
          <option key={s.id} value={s.id}>
            {s.code} · {s.name}
            {s.city ? ` (${s.city})` : ''}
          </option>
        ))}
      </select>
    </div>
  );
};
