import React from 'react';
import { OwnerPageGuard } from '../../../components/ServerGuards.tsx';
import { ShopsView } from '../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerShopsRoute() {
  return (
    <OwnerPageGuard pageTitle="Shops & Branches">
      <ShopsView />
    </OwnerPageGuard>
  );
}
