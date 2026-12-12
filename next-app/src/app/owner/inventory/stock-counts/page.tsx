import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { StockCountsView } from '../../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerStockCountsRoute() {
  return (
    <OwnerPageGuard pageTitle="Physical Stock Counts">
      <StockCountsView />
    </OwnerPageGuard>
  );
}
