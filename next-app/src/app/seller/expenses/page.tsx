import React from 'react';
import { SellerPageGuard } from '../../../components/ServerGuards.tsx';
import { ExpensesView } from '../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerExpensesRoute() {
  return (
    <SellerPageGuard pageTitle="Branch Expenses">
      <ExpensesView />
    </SellerPageGuard>
  );
}
