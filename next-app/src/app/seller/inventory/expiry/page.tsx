import React from 'react';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { ExpiryManagementView } from '../../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerInventoryExpiryRoute() {
  return (
    <SellerPageGuard pageTitle="Expiry Monitor">
      <ExpiryManagementView />
    </SellerPageGuard>
  );
}
