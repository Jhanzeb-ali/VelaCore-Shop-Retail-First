import React from 'react';
import { notFound } from 'next/navigation';
import type { ReportCategoryId } from '@velacore/components/ReportFilterBar.tsx';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { ReportsHubView } from '../../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const VALID_REPORT_CATEGORIES = new Set<ReportCategoryId>([
  'sales',
  'returns',
  'refunds',
  'profit-loss',
  'inventory',
  'inventory-movements',
  'expiry',
  'products',
  'categories',
  'sellers',
  'customers',
  'suppliers',
  'purchases',
  'expenses',
  'payments',
  'receivables',
  'payables',
  'tax',
]);

export default async function OwnerReportCategoryRoute({
  params,
}: {
  params: Promise<{ category: string }>;
}) {
  const { category } = await params;
  if (!VALID_REPORT_CATEGORIES.has(category as ReportCategoryId)) {
    notFound();
  }

  return (
    <OwnerPageGuard pageTitle="Reports & Data Export Center">
      <ReportsHubView initialCategory={category as ReportCategoryId} />
    </OwnerPageGuard>
  );
}
