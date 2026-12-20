import React from 'react';
import { SellerPageGuard } from '../../../components/ServerGuards.tsx';
import { ReportsHubView } from '../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerReportsRoute() {
  return (
    <SellerPageGuard pageTitle="Branch Reports Center">
      <ReportsHubView initialCategory="sales" />
    </SellerPageGuard>
  );
}
