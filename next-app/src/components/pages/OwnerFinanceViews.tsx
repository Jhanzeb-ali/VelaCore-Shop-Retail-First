'use client';

import React, { useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { CustomersPage } from '@velacore/pages/CustomersPage.tsx';
import { CustomerReportsPage } from '@velacore/pages/CustomerReportsPage.tsx';
import { CustomerDetailPage } from '@velacore/pages/CustomerDetailPage.tsx';
import { SellersPage } from '@velacore/pages/SellersPage.tsx';
import { ShopsPage } from '@velacore/pages/ShopsPage.tsx';
import { ExpensesPage } from '@velacore/pages/ExpensesPage.tsx';
import { AccountingOverviewPage } from '@velacore/pages/AccountingOverviewPage.tsx';
import {
  CashFlowStatementPage,
  ProfitLossStatementPage,
} from '@velacore/pages/FinancialStatementsPage.tsx';
import {
  CashBankPage,
  PayablesPage,
  ReceivablesPage,
} from '@velacore/pages/CashBankReceivablesPayablesPage.tsx';
import {
  AccountingHealthPage,
  ChartOfAccountsPage,
  JournalEntriesPage,
} from '@velacore/pages/LedgerAndHealthPage.tsx';
import { SellerAnalyticsPage } from '@velacore/pages/SellerAnalyticsPage.tsx';
import { ProductAnalyticsPage } from '@velacore/pages/ProductAnalyticsPage.tsx';
import { InventoryAnalyticsPage } from '@velacore/pages/InventoryAnalyticsPage.tsx';
import { ReportsHubPage } from '@velacore/pages/ReportsHubPage.tsx';
import { ActivityLogsPage } from '@velacore/pages/ActivityLogsPage.tsx';
import { SettingsPage } from '@velacore/pages/SettingsPage.tsx';
import type { ReportCategoryId } from '@velacore/components/ReportFilterBar.tsx';
import type { SettingsSectionId } from '@velacore/components/settings/types.ts';

function useNav() {
  const router = useRouter();
  return useCallback(
    (nextPath: string) => {
      router.push(nextPath.startsWith('/') ? nextPath : `/${nextPath}`);
    },
    [router]
  );
}

export function CustomersView() {
  const onNavigate = useNav();
  return <CustomersPage onNavigate={onNavigate} />;
}

export function CustomerReportsView() {
  const onNavigate = useNav();
  return <CustomerReportsPage onNavigate={onNavigate} />;
}

export function CustomerDetailView({ customerId }: { customerId: number }) {
  const onNavigate = useNav();
  return <CustomerDetailPage customerId={customerId} onNavigate={onNavigate} />;
}

export function ShopsView() {
  const onNavigate = useNav();
  return <ShopsPage onNavigate={onNavigate} />;
}

export function SellersView() {
  return <SellersPage />;
}

export function ExpensesView() {
  return <ExpensesPage />;
}

export function AccountingOverviewView() {
  const onNavigate = useNav();
  return <AccountingOverviewPage onNavigate={onNavigate} />;
}

export function ProfitLossStatementView() {
  return <ProfitLossStatementPage />;
}

export function CashFlowStatementView() {
  return <CashFlowStatementPage />;
}

export function CashBankView() {
  return <CashBankPage />;
}

export function ReceivablesView() {
  const onNavigate = useNav();
  return <ReceivablesPage onNavigate={onNavigate} />;
}

export function PayablesView() {
  const onNavigate = useNav();
  return <PayablesPage onNavigate={onNavigate} />;
}

export function ChartOfAccountsView() {
  return <ChartOfAccountsPage />;
}

export function JournalEntriesView() {
  return <JournalEntriesPage />;
}

export function AccountingHealthView() {
  return <AccountingHealthPage />;
}

export function SellerAnalyticsView({ sellerId }: { sellerId?: number }) {
  const onNavigate = useNav();
  return <SellerAnalyticsPage sellerId={sellerId} onNavigate={onNavigate} />;
}

export function ProductAnalyticsView() {
  const onNavigate = useNav();
  return <ProductAnalyticsPage onNavigate={onNavigate} />;
}

export function InventoryAnalyticsView() {
  const onNavigate = useNav();
  return <InventoryAnalyticsPage onNavigate={onNavigate} />;
}

export function ReportsHubView({ initialCategory = 'sales' }: { initialCategory?: ReportCategoryId }) {
  const onNavigate = useNav();
  return <ReportsHubPage initialCategory={initialCategory} onNavigate={onNavigate} />;
}

export function ActivityLogsView() {
  return <ActivityLogsPage />;
}

export function SettingsView({ initialSection = 'general' }: { initialSection?: SettingsSectionId }) {
  const onNavigate = useNav();
  return <SettingsPage initialSection={initialSection} onNavigate={onNavigate} />;
}
