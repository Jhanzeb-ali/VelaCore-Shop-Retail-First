import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { CustomerReportsView } from '../../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerCustomerReportsRoute() {
  return (
    <OwnerPageGuard pageTitle="Customer CRM Insights & Reports">
      <CustomerReportsView />
    </OwnerPageGuard>
  );
}
