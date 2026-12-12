import React from 'react';
import { OwnerPageGuard } from '../../../components/ServerGuards.tsx';
import { AccountingOverviewView } from '../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerAccountingRoute() {
  return (
    <OwnerPageGuard pageTitle="Accounting & Financial Overview">
      <AccountingOverviewView />
    </OwnerPageGuard>
  );
}
