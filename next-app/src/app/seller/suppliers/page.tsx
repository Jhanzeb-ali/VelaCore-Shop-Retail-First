import React from 'react';
import { SellerPageGuard } from '../../../components/ServerGuards.tsx';
import { SuppliersView } from '../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerSuppliersRoute() {
  return (
    <SellerPageGuard pageTitle="Branch Suppliers">
      <SuppliersView />
    </SellerPageGuard>
  );
}
