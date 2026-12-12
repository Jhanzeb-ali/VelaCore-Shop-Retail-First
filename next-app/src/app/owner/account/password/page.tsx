import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { AccountPasswordView } from '../../../../components/pages/SharedBusinessViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerAccountPasswordRoute() {
  return (
    <OwnerPageGuard pageTitle="Account Security & Password">
      <AccountPasswordView />
    </OwnerPageGuard>
  );
}
