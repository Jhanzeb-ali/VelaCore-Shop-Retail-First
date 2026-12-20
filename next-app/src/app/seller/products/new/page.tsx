import React from 'react';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { ProductFormView } from '../../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerProductNewRoute() {
  return (
    <SellerPageGuard pageTitle="Add Branch Product">
      <ProductFormView />
    </SellerPageGuard>
  );
}
