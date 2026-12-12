import React from 'react';
import { notFound } from 'next/navigation';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { InvoicePreviewView } from '../../../../components/pages/SharedBusinessViews.tsx';
import { parseNumericRouteId } from '../../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerInvoicePreviewRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const invoiceId = parseNumericRouteId(id);
  if (invoiceId === null) notFound();

  return (
    <SellerPageGuard pageTitle="Invoice Preview & PDF">
      <InvoicePreviewView invoiceId={invoiceId} />
    </SellerPageGuard>
  );
}
