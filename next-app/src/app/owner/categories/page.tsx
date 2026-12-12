import React from 'react';
import { OwnerPageGuard } from '../../../components/ServerGuards.tsx';
import { CategoriesView } from '../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerCategoriesRoute() {
  return (
    <OwnerPageGuard pageTitle="Product Categories">
      <CategoriesView />
    </OwnerPageGuard>
  );
}
