import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { ProfitLossStatementView } from '../../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerProfitLossRoute() {
  return (
    <OwnerPageGuard pageTitle="Profit & Loss Statement">
      <ProfitLossStatementView />
    </OwnerPageGuard>
  );
}
