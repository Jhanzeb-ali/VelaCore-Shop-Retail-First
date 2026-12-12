import React from 'react';
import { OwnerPageGuard } from '../../../components/ServerGuards.tsx';
import { SuppliersView } from '../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerSuppliersRoute() {
  return (
    <OwnerPageGuard pageTitle="Suppliers">
      <SuppliersView />
    </OwnerPageGuard>
  );
}
