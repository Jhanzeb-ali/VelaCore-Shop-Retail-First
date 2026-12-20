import React from 'react';
import { SellerPageGuard } from '../../../components/ServerGuards.tsx';
import { CategoriesView } from '../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerCategoriesRoute() {
  return (
    <SellerPageGuard pageTitle="Product Categories">
      <CategoriesView />
    </SellerPageGuard>
  );
}
