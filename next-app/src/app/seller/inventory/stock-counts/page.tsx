import React from 'react';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { StockCountsView } from '../../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerStockCountsRoute() {
  return (
    <SellerPageGuard pageTitle="Stock Counts">
      <StockCountsView />
    </SellerPageGuard>
  );
}
