import React from 'react';
import { SellerPageGuard } from '../../../components/ServerGuards.tsx';
import { CustomersView } from '../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerCustomersRoute() {
  return (
    <SellerPageGuard pageTitle="Branch Customers">
      <CustomersView />
    </SellerPageGuard>
  );
}
