import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { ProductFormView } from '../../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerProductNewRoute() {
  return (
    <OwnerPageGuard pageTitle="Add New Product">
      <ProductFormView />
    </OwnerPageGuard>
  );
}
