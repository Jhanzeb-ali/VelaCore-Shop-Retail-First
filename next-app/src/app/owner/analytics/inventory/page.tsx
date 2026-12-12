import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { InventoryAnalyticsView } from '../../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerInventoryAnalyticsRoute() {
  return (
    <OwnerPageGuard pageTitle="Inventory Valuation & Movement Analytics">
      <InventoryAnalyticsView />
    </OwnerPageGuard>
  );
}
