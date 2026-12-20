import React from 'react';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { InventoryBatchesView } from '../../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerInventoryBatchesRoute() {
  return (
    <SellerPageGuard pageTitle="Stock Batches">
      <InventoryBatchesView />
    </SellerPageGuard>
  );
}
