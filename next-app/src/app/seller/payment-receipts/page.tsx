import React from 'react';
import { SellerPageGuard } from '../../../components/ServerGuards.tsx';
import { PaymentReceiptsView } from '../../../components/pages/SharedBusinessViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerPaymentReceiptsRoute() {
  return (
    <SellerPageGuard pageTitle="Payment Receipts">
      <PaymentReceiptsView />
    </SellerPageGuard>
  );
}
