import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { CashBankView } from '../../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerCashBankRoute() {
  return (
    <OwnerPageGuard pageTitle="Cash & Bank Management">
      <CashBankView />
    </OwnerPageGuard>
  );
}
