import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { InventoryBatchesView } from '../../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerInventoryBatchesRoute() {
  return (
    <OwnerPageGuard pageTitle="Batch & Lot Tracking">
      <InventoryBatchesView />
    </OwnerPageGuard>
  );
}
