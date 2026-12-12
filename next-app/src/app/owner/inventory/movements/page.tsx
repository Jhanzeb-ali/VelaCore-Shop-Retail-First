import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { InventoryMovementsView } from '../../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerInventoryMovementsRoute() {
  return (
    <OwnerPageGuard pageTitle="Stock Movement Ledger">
      <InventoryMovementsView />
    </OwnerPageGuard>
  );
}
