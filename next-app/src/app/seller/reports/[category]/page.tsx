import React from 'react';
import { notFound } from 'next/navigation';
import type { ReportCategoryId } from '@velacore/components/ReportFilterBar.tsx';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { ReportsHubView } from '../../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const VALID_SELLER_REPORT_CATEGORIES = new Set<ReportCategoryId>([
  'sales',
  'returns',
  'refunds',
  'products',
  'customers',
]);

export default async function SellerReportCategoryRoute({
  params,
}: {
  params: Promise<{ category: string }>;
}) {
  const { category } = await params;
  if (!VALID_SELLER_REPORT_CATEGORIES.has(category as ReportCategoryId)) {
    notFound();
  }

  return (
    <SellerPageGuard pageTitle="Branch Reports Center">
      <ReportsHubView initialCategory={category as ReportCategoryId} />
    </SellerPageGuard>
  );
}
