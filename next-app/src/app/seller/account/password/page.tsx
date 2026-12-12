import React from 'react';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { AccountPasswordView } from '../../../../components/pages/SharedBusinessViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerAccountPasswordRoute() {
  return (
    <SellerPageGuard pageTitle="Account Security & Password">
      <AccountPasswordView />
    </SellerPageGuard>
  );
}
