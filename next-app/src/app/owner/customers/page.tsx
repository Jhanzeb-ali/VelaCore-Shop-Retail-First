import React from 'react';
import { OwnerPageGuard } from '../../../components/ServerGuards.tsx';
import { CustomersView } from '../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerCustomersRoute() {
  return (
    <OwnerPageGuard pageTitle="Customer Directory">
      <CustomersView />
    </OwnerPageGuard>
  );
}
