import React from 'react';
import { OwnerPageGuard } from '../../../components/ServerGuards.tsx';
import { ExpensesView } from '../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerExpensesRoute() {
  return (
    <OwnerPageGuard pageTitle="Operating Expenses & Categories">
      <ExpensesView />
    </OwnerPageGuard>
  );
}
