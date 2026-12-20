import React from 'react';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { InventoryMovementsView } from '../../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerInventoryMovementsRoute() {
  return (
    <SellerPageGuard pageTitle="Stock Movements">
      <InventoryMovementsView />
    </SellerPageGuard>
  );
}
