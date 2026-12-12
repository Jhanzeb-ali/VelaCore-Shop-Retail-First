import React from 'react';
import { OwnerPageGuard } from '../../../components/ServerGuards.tsx';
import { ReturnsView } from '../../../components/pages/SharedBusinessViews.tsx';
import { firstSearchParam, type RawSearchParams } from '../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerReturnsRoute({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const sp = await searchParams;
  const q = firstSearchParam(sp, 'q');
  const flaggedOnly =
    firstSearchParam(sp, 'flaggedOnly') === '1' ||
    firstSearchParam(sp, 'flagged') === 'true';
  return (
    <OwnerPageGuard pageTitle="Returns & Refunds">
      <ReturnsView initialQuery={q} initialFlaggedOnly={flaggedOnly} />
    </OwnerPageGuard>
  );
}
