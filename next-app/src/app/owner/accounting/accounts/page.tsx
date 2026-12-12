import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { ChartOfAccountsView } from '../../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerChartOfAccountsRoute() {
  return (
    <OwnerPageGuard pageTitle="Chart of Accounts">
      <ChartOfAccountsView />
    </OwnerPageGuard>
  );
}
