'use client';

import React, { useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { ProductFormPage } from '@velacore/pages/ProductFormPage.tsx';
import { CategoriesPage } from '@velacore/pages/CategoriesPage.tsx';
import { InventoryPage } from '@velacore/pages/InventoryPage.tsx';
import { InventoryBatchesPage } from '@velacore/pages/InventoryBatchesPage.tsx';
import { ExpiryManagementPage } from '@velacore/pages/ExpiryManagementPage.tsx';
import { ReorderSuggestionsPage } from '@velacore/pages/ReorderSuggestionsPage.tsx';
import { StockCountsPage } from '@velacore/pages/StockCountsPage.tsx';
import { StockCountDetailPage } from '@velacore/pages/StockCountDetailPage.tsx';
import { StockAdjustmentPage } from '@velacore/pages/StockAdjustmentPage.tsx';
import { InventoryMovementsPage } from '@velacore/pages/InventoryMovementsPage.tsx';
import { SuppliersPage } from '@velacore/pages/SuppliersPage.tsx';
import { SupplierReportsPage } from '@velacore/pages/SupplierReportsPage.tsx';
import { SupplierDetailPage } from '@velacore/pages/SupplierDetailPage.tsx';
import { StockPurchasesPage } from '@velacore/pages/StockPurchasesPage.tsx';
import { PurchaseFormPage } from '@velacore/pages/PurchaseFormPage.tsx';
import { PurchaseDetailPage } from '@velacore/pages/PurchaseDetailPage.tsx';

function useNav() {
  const router = useRouter();
  return useCallback(
    (nextPath: string) => {
      router.push(nextPath.startsWith('/') ? nextPath : `/${nextPath}`);
    },
    [router]
  );
}

export function ProductFormView() {
  const onNavigate = useNav();
  return <ProductFormPage onNavigate={onNavigate} />;
}

export function CategoriesView() {
  return <CategoriesPage />;
}

export function InventoryView({
  initialStockFilter = 'all',
}: {
  initialStockFilter?: 'all' | 'in' | 'low' | 'out';
}) {
  const onNavigate = useNav();
  return (
    <InventoryPage
      key={initialStockFilter}
      initialStockFilter={initialStockFilter}
      onNavigate={onNavigate}
    />
  );
}

export function InventoryBatchesView() {
  const onNavigate = useNav();
  return <InventoryBatchesPage onNavigate={onNavigate} />;
}

export function ExpiryManagementView() {
  const onNavigate = useNav();
  return <ExpiryManagementPage onNavigate={onNavigate} />;
}

export function ReorderSuggestionsView() {
  const onNavigate = useNav();
  return <ReorderSuggestionsPage onNavigate={onNavigate} />;
}

export function StockCountsView() {
  const onNavigate = useNav();
  return <StockCountsPage onNavigate={onNavigate} />;
}

export function StockCountDetailView({ countId }: { countId: number }) {
  const onNavigate = useNav();
  return <StockCountDetailPage countId={countId} onNavigate={onNavigate} />;
}

export function StockAdjustmentView({ initialProductId }: { initialProductId?: number }) {
  const onNavigate = useNav();
  return (
    <StockAdjustmentPage
      key={String(initialProductId || 'none')}
      initialProductId={initialProductId}
      onNavigate={onNavigate}
    />
  );
}

export function InventoryMovementsView() {
  const onNavigate = useNav();
  return <InventoryMovementsPage onNavigate={onNavigate} />;
}

export function SuppliersView() {
  const onNavigate = useNav();
  return <SuppliersPage onNavigate={onNavigate} />;
}

export function SupplierReportsView() {
  const onNavigate = useNav();
  return <SupplierReportsPage onNavigate={onNavigate} />;
}

export function SupplierDetailView({ supplierId }: { supplierId: number }) {
  const onNavigate = useNav();
  return <SupplierDetailPage supplierId={supplierId} onNavigate={onNavigate} />;
}

export function StockPurchasesView() {
  const onNavigate = useNav();
  return <StockPurchasesPage onNavigate={onNavigate} />;
}

export function PurchaseFormView({
  purchaseId,
  initialSupplierId,
  initialItemsParam = '',
}: {
  purchaseId?: number;
  initialSupplierId?: number;
  initialItemsParam?: string;
}) {
  const onNavigate = useNav();
  return (
    <PurchaseFormPage
      key={`${purchaseId || ''}-${initialSupplierId || ''}-${initialItemsParam}`}
      purchaseId={purchaseId}
      initialSupplierId={initialSupplierId}
      initialItemsParam={initialItemsParam}
      onNavigate={onNavigate}
    />
  );
}

export function PurchaseDetailView({ purchaseId }: { purchaseId: number }) {
  const onNavigate = useNav();
  return <PurchaseDetailPage purchaseId={purchaseId} onNavigate={onNavigate} />;
}
