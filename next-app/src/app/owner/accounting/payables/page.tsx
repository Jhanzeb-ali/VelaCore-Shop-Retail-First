import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { PayablesView } from '../../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerPayablesRoute() {
  return (
    <OwnerPageGuard pageTitle="Supplier Payables & Bills">
      <PayablesView />
    </OwnerPageGuard>
  );
}
