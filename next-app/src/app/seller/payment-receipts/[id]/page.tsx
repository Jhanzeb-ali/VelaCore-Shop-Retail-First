import React from 'react';
import { notFound } from 'next/navigation';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { PaymentReceiptsView } from '../../../../components/pages/SharedBusinessViews.tsx';
import { parseNumericRouteId } from '../../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerPaymentReceiptDetailRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const receiptId = parseNumericRouteId(id);
  if (receiptId === null) notFound();

  return (
    <SellerPageGuard pageTitle="Payment Receipt">
      <PaymentReceiptsView receiptId={receiptId} />
    </SellerPageGuard>
  );
}
