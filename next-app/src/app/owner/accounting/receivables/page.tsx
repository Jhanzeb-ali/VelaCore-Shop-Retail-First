import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { ReceivablesView } from '../../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerReceivablesRoute() {
  return (
    <OwnerPageGuard pageTitle="Customer Receivables & Aging">
      <ReceivablesView />
    </OwnerPageGuard>
  );
}
