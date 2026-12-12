import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { ExpiryManagementView } from '../../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerInventoryExpiryRoute() {
  return (
    <OwnerPageGuard pageTitle="Expiry Monitoring & Alerts">
      <ExpiryManagementView />
    </OwnerPageGuard>
  );
}
