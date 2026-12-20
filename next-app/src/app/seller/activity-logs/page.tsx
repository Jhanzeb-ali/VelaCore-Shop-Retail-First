import React from 'react';
import { SellerPageGuard } from '../../../components/ServerGuards.tsx';
import { ActivityLogsView } from '../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerActivityLogsRoute() {
  return (
    <SellerPageGuard pageTitle="Branch Activity Logs">
      <ActivityLogsView />
    </SellerPageGuard>
  );
}
