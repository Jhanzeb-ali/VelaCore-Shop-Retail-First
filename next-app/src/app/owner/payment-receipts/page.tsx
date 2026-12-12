import React from 'react';
import { OwnerPageGuard } from '../../../components/ServerGuards.tsx';
import { PaymentReceiptsView } from '../../../components/pages/SharedBusinessViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerPaymentReceiptsRoute() {
  return (
    <OwnerPageGuard pageTitle="Payment Receipts">
      <PaymentReceiptsView />
    </OwnerPageGuard>
  );
}
