import React from 'react';
import { OwnerPageGuard } from '../../../components/ServerGuards.tsx';
import { InvoicesView } from '../../../components/pages/SharedBusinessViews.tsx';
import { firstSearchParam, type RawSearchParams } from '../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerInvoicesRoute({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const sp = await searchParams;
  const q = firstSearchParam(sp, 'q');
  return (
    <OwnerPageGuard pageTitle="Invoices & Print Archive">
      <InvoicesView initialQuery={q} />
    </OwnerPageGuard>
  );
}
