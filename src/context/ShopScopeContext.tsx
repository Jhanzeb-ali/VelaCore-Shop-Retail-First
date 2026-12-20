import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { apiFetch, setApiShopScope } from '../lib/api.ts';
import { useAuth } from './AuthContext.tsx';

export interface ShopSummaryItem {
  id: number;
  code: string;
  name: string;
  city: string | null;
  area: string | null;
  address: string;
  phone: string | null;
  email: string | null;
  status: 'active' | 'inactive' | 'archived';
  isPrimary: boolean;
  notes?: string | null;
  sellerCount?: number;
  activeSellerCount?: number;
  productCount?: number;
  activeProductCount?: number;
  orderCount?: number;
  grossSalesPaisa?: number;
  returnsPaisa?: number;
  netSalesPaisa?: number;
  createdAt?: string;
}

interface ShopScopeContextValue {
  shops: ShopSummaryItem[];
  activeShops: ShopSummaryItem[];
  loadingShops: boolean;
  selectedShopId: number | 'all';
  selectedShop: ShopSummaryItem | null;
  isAllShopsMode: boolean;
  scopeVersion: number;
  setSelectedShopId: (next: number | 'all') => void;
  refreshShops: () => Promise<ShopSummaryItem[]>;
}

const ShopScopeContext = createContext<ShopScopeContextValue | null>(null);

function readStoredOwnerScope(userId: number): number | 'all' {
  if (typeof window === 'undefined') return 'all';
  try {
    const raw = window.localStorage.getItem(`velacore_owner_shop_scope_${userId}`);
    if (!raw || raw === 'all') return 'all';
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : 'all';
  } catch {
    return 'all';
  }
}

function writeStoredOwnerScope(userId: number, scope: number | 'all') {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`velacore_owner_shop_scope_${userId}`, String(scope));
  } catch {
    // ignore storage failures
  }
}

export const ShopScopeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, refreshSettings } = useAuth();
  const [shops, setShops] = useState<ShopSummaryItem[]>([]);
  const [loadingShops, setLoadingShops] = useState(false);
  const [selectedShopId, setSelectedShopIdState] = useState<number | 'all'>('all');
  const [scopeVersion, setScopeVersion] = useState(0);

  const isOwner = user?.role === 'owner';

  const refreshShops = useCallback(async (): Promise<ShopSummaryItem[]> => {
    if (!isOwner) {
      setShops([]);
      return [];
    }
    setLoadingShops(true);
    try {
      const res = await apiFetch<{ shops: ShopSummaryItem[] }>(
        '/api/owner/shops?includeArchived=true'
      );
      const list = res.shops || [];
      setShops(list);
      return list;
    } catch {
      return [];
    } finally {
      setLoadingShops(false);
    }
  }, [isOwner]);

  useEffect(() => {
    if (!user) {
      setShops([]);
      setSelectedShopIdState('all');
      setApiShopScope(null);
      return;
    }

    if (user.role === 'seller') {
      const fixedId =
        typeof user.assignedShopId === 'number' && user.assignedShopId > 0
          ? user.assignedShopId
          : 'all';
      setApiShopScope(fixedId);
      setSelectedShopIdState(fixedId);
      setShops([]);
      return;
    }

    const stored = readStoredOwnerScope(user.id);
    setApiShopScope(stored);
    setSelectedShopIdState(stored);
    void refreshShops().then((list) => {
      if (typeof stored === 'number' && list.length > 0 && !list.some((s) => s.id === stored)) {
        setApiShopScope('all');
        setSelectedShopIdState('all');
        writeStoredOwnerScope(user.id, 'all');
      }
    });
  }, [user, refreshShops]);

  const setSelectedShopId = useCallback(
    (next: number | 'all') => {
      if (!user || user.role !== 'owner') return;
      setApiShopScope(next);
      setSelectedShopIdState(next);
      writeStoredOwnerScope(user.id, next);
      setScopeVersion((v) => v + 1);
      void refreshSettings();
    },
    [user, refreshSettings]
  );

  const activeShops = useMemo(
    () => shops.filter((s) => s.status === 'active'),
    [shops]
  );

  const selectedShop = useMemo(() => {
    if (typeof selectedShopId !== 'number') return null;
    return shops.find((s) => s.id === selectedShopId) ?? null;
  }, [shops, selectedShopId]);

  const value = useMemo<ShopScopeContextValue>(
    () => ({
      shops,
      activeShops,
      loadingShops,
      selectedShopId,
      selectedShop,
      isAllShopsMode: isOwner && selectedShopId === 'all',
      scopeVersion,
      setSelectedShopId,
      refreshShops,
    }),
    [
      shops,
      activeShops,
      loadingShops,
      selectedShopId,
      selectedShop,
      isOwner,
      scopeVersion,
      setSelectedShopId,
      refreshShops,
    ]
  );

  return <ShopScopeContext.Provider value={value}>{children}</ShopScopeContext.Provider>;
};

export function useShopScope() {
  const ctx = useContext(ShopScopeContext);
  if (!ctx) throw new Error('useShopScope must be used inside ShopScopeProvider');
  return ctx;
}
