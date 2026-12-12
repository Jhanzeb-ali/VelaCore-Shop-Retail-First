import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { CashFlowStatementView } from '../../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerCashFlowRoute() {
  return (
    <OwnerPageGuard pageTitle="Cash Flow Statement">
      <CashFlowStatementView />
    </OwnerPageGuard>
  );
}
