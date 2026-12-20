import React from 'react';
import { OwnerPageGuard } from '../../../components/ServerGuards.tsx';
import { SellersView } from '../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerSellersRoute() {
  return (
    <OwnerPageGuard pageTitle="Shopkeeper Accounts">
      <SellersView />
    </OwnerPageGuard>
  );
}
