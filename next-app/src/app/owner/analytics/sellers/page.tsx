import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { SellerAnalyticsView } from '../../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerSellerAnalyticsRoute() {
  return (
    <OwnerPageGuard pageTitle="Shopkeeper Performance Analytics">
      <SellerAnalyticsView />
    </OwnerPageGuard>
  );
}
