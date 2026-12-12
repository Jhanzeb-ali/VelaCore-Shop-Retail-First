import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { SupplierReportsView } from '../../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerSupplierReportsRoute() {
  return (
    <OwnerPageGuard pageTitle="Supplier Analytics & Reports">
      <SupplierReportsView />
    </OwnerPageGuard>
  );
}
