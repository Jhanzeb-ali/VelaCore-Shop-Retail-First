import React from 'react';
import { OwnerPageGuard } from '../../../components/ServerGuards.tsx';
import { StockPurchasesView } from '../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerPurchasesRoute() {
  return (
    <OwnerPageGuard pageTitle="Stock Purchases">
      <StockPurchasesView />
    </OwnerPageGuard>
  );
}
