import React from 'react';
import { SellerPageGuard } from '../../../components/ServerGuards.tsx';
import { InvoicesView } from '../../../components/pages/SharedBusinessViews.tsx';
import { firstSearchParam, type RawSearchParams } from '../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerInvoicesRoute({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const sp = await searchParams;
  const q = firstSearchParam(sp, 'q');

  return (
    <SellerPageGuard pageTitle="My Invoices">
      <InvoicesView initialQuery={q} />
    </SellerPageGuard>
  );
}
