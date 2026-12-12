import React from 'react';
import { SellerPageGuard } from '../../../components/ServerGuards.tsx';
import { SellerDashboardView } from '../../../components/pages/DashboardViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerDashboardRoute() {
  return (
    <SellerPageGuard pageTitle="Seller Dashboard">
      <SellerDashboardView />
    </SellerPageGuard>
  );
}
