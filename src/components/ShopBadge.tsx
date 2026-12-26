import React from 'react';
import { Store } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useShopScope } from '../context/ShopScopeContext.tsx';

export interface ShopTagged {
  shopId?: number | null;
  shopCode?: string | null;
  shopName?: string | null;
}

export function formatShopLabel(item: ShopTagged): string {
  const code = item.shopCode?.trim();
  const name = item.shopName?.trim();
  if (code && name) return `${code} · ${name}`;
  if (name) return name;
  if (code) return code;
  if (item.shopId) return `Shop #${item.shopId}`;
  return 'Unassigned';
}

export const ShopBadge: React.FC<{
  shopId?: number | null;
  shopCode?: string | null;
  shopName?: string | null;
  compact?: boolean;
  className?: string;
}> = ({ shopId, shopCode, shopName, compact = false, className = '' }) => {
  if (!shopId && !shopCode && !shopName) return null;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 text-blue-800 font-medium whitespace-nowrap ${
        compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]'
      } ${className}`}
      title={formatShopLabel({ shopId, shopCode, shopName })}
    >
      <Store className={compact ? 'h-2.5 w-2.5 shrink-0' : 'h-3 w-3 shrink-0'} />
      <span className="font-mono">{shopCode || (shopId ? `#${shopId}` : '')}</span>
      {shopName && !compact && (
        <span className="font-sans truncate max-w-[140px]">· {shopName}</span>
      )}
    </span>
  );
};

export const OwnerShopTabs: React.FC<{
  label?: string;
  className?: string;
}> = ({ label = 'Filter by Shop', className = '' }) => {
  const { user } = useAuth();
  const { shops, selectedShopId, setSelectedShopId } = useShopScope();

  if (user?.role !== 'owner' || shops.length === 0) return null;

  return (
    <div
      className={`rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 flex flex-wrap items-center gap-2 ${className}`}
    >
      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500 mr-1 shrink-0">
        <Store className="h-3.5 w-3.5 text-blue-700" />
        {label}:
      </span>
      <button
        type="button"
        onClick={() => setSelectedShopId('all')}
        className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
          selectedShopId === 'all'
            ? 'bg-slate-900 text-white shadow-xs'
            : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
        }`}
      >
        All Shops ({shops.length})
      </button>
      {shops.map((shop) => {
        const isSelected = selectedShopId === shop.id;
        return (
          <button
            key={shop.id}
            type="button"
            onClick={() => setSelectedShopId(shop.id)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              isSelected
                ? 'bg-blue-700 text-white shadow-xs'
                : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-blue-50 hover:border-blue-200 hover:text-blue-800'
            }`}
          >
            <span className="font-mono text-[11px] opacity-85">{shop.code}</span>
            <span>{shop.name}</span>
            {shop.status !== 'active' && (
              <span
                className={`text-[10px] uppercase ${
                  isSelected ? 'text-blue-100' : 'text-amber-700'
                }`}
              >
                ({shop.status})
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
};

export interface ShopGroup<T extends ShopTagged> {
  key: string;
  shopId: number | null;
  shopCode: string | null;
  shopName: string | null;
  label: string;
  items: T[];
}

export function groupRowsByShop<T extends ShopTagged>(rows: T[]): ShopGroup<T>[] {
  const map = new Map<string, ShopGroup<T>>();
  for (const row of rows) {
    const id = row.shopId ?? null;
    const key = id !== null ? `shop-${id}` : `code-${row.shopCode || row.shopName || 'unknown'}`;
    let grp = map.get(key);
    if (!grp) {
      grp = {
        key,
        shopId: id,
        shopCode: row.shopCode ?? null,
        shopName: row.shopName ?? null,
        label: formatShopLabel(row),
        items: [],
      };
      map.set(key, grp);
    }
    grp.items.push(row);
  }
  return Array.from(map.values()).sort((a, b) => {
    const ac = a.shopCode || a.label;
    const bc = b.shopCode || b.label;
    return ac.localeCompare(bc);
  });
}
