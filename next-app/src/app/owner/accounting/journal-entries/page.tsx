import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { JournalEntriesView } from '../../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerJournalEntriesRoute() {
  return (
    <OwnerPageGuard pageTitle="Double-Entry Journal Ledger">
      <JournalEntriesView />
    </OwnerPageGuard>
  );
}
