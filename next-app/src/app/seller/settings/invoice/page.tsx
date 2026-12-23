import React from 'react';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { BranchInvoiceSettingsView } from '../../../../components/pages/SharedBusinessViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerInvoiceSettingsRoute() {
  return (
    <SellerPageGuard pageTitle="Invoice Settings">
      <BranchInvoiceSettingsView />
    </SellerPageGuard>
  );
}
