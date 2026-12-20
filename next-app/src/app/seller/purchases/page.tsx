import React from 'react';
import { SellerPageGuard } from '../../../components/ServerGuards.tsx';
import { StockPurchasesView } from '../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerPurchasesRoute() {
  return (
    <SellerPageGuard pageTitle="Branch Stock Purchases">
      <StockPurchasesView />
    </SellerPageGuard>
  );
}
