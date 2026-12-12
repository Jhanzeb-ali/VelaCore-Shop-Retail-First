import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { AccountingHealthView } from '../../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerAccountingHealthRoute() {
  return (
    <OwnerPageGuard pageTitle="Accounting Health & Reconciliation">
      <AccountingHealthView />
    </OwnerPageGuard>
  );
}
