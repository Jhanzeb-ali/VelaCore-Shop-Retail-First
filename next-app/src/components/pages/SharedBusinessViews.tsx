'use client';

import React, { useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { POSPage } from '@velacore/pages/POSPage.tsx';
import { OrdersPage } from '@velacore/pages/OrdersPage.tsx';
import { OrderDetailPage } from '@velacore/pages/OrderDetailPage.tsx';
import { InvoicesPage } from '@velacore/pages/InvoicesPage.tsx';
import { InvoicePreviewPage } from '@velacore/pages/InvoicePreviewPage.tsx';
import { PaymentReceiptsPage } from '@velacore/pages/PaymentReceiptsPage.tsx';
import { ReturnsPage } from '@velacore/pages/ReturnsPage.tsx';
import { ReturnReceiptPage } from '@velacore/pages/ReturnReceiptPage.tsx';
import { ProductsPage } from '@velacore/pages/ProductsPage.tsx';
import { ProductDetailPage } from '@velacore/pages/ProductDetailPage.tsx';
import { NotificationsPage } from '@velacore/pages/NotificationsPage.tsx';
import { NotificationSettingsPage } from '@velacore/pages/NotificationSettingsPage.tsx';
import { BranchInvoiceSettingsPage } from '@velacore/pages/BranchInvoiceSettingsPage.tsx';
import { ChangePasswordPage } from '@velacore/pages/ChangePasswordPage.tsx';

function useNav() {
  const router = useRouter();
  return useCallback(
    (nextPath: string) => {
      router.push(nextPath.startsWith('/') ? nextPath : `/${nextPath}`);
    },
    [router]
  );
}

export function POSView({ initialQuery = '' }: { initialQuery?: string }) {
  const onNavigate = useNav();
  return <POSPage key={initialQuery} initialQuery={initialQuery} onNavigate={onNavigate} />;
}

export function OrdersView({ initialQuery = '' }: { initialQuery?: string }) {
  const onNavigate = useNav();
  return <OrdersPage key={initialQuery} initialQuery={initialQuery} onNavigate={onNavigate} />;
}

export function OrderDetailView({ orderId }: { orderId: number }) {
  const onNavigate = useNav();
  return <OrderDetailPage orderId={orderId} onNavigate={onNavigate} />;
}

export function InvoicesView({ initialQuery = '' }: { initialQuery?: string }) {
  const onNavigate = useNav();
  return <InvoicesPage key={initialQuery} initialQuery={initialQuery} onNavigate={onNavigate} />;
}

export function InvoicePreviewView({ invoiceId }: { invoiceId: number }) {
  const onNavigate = useNav();
  return <InvoicePreviewPage invoiceId={invoiceId} onNavigate={onNavigate} />;
}

export function PaymentReceiptsView({ receiptId }: { receiptId?: number }) {
  const onNavigate = useNav();
  return <PaymentReceiptsPage receiptId={receiptId} onNavigate={onNavigate} />;
}

export function ReturnsView({
  initialQuery = '',
  initialFlaggedOnly = false,
}: {
  initialQuery?: string;
  initialFlaggedOnly?: boolean;
}) {
  const onNavigate = useNav();
  return (
    <ReturnsPage
      key={`${initialQuery}-${initialFlaggedOnly}`}
      initialQuery={initialQuery}
      initialFlaggedOnly={initialFlaggedOnly}
      onNavigate={onNavigate}
    />
  );
}

export function ReturnReceiptView({ returnId }: { returnId: number }) {
  const onNavigate = useNav();
  return <ReturnReceiptPage returnId={returnId} onNavigate={onNavigate} />;
}

export function ProductsView({ initialQuery = '' }: { initialQuery?: string }) {
  const onNavigate = useNav();
  return <ProductsPage key={initialQuery} initialQuery={initialQuery} onNavigate={onNavigate} />;
}

export function ProductDetailView({ productId }: { productId: number }) {
  const onNavigate = useNav();
  return <ProductDetailPage productId={productId} onNavigate={onNavigate} />;
}

export function NotificationsView() {
  const onNavigate = useNav();
  return <NotificationsPage onNavigate={onNavigate} />;
}

export function NotificationSettingsView({ mode }: { mode: 'automation' | 'preferences' }) {
  const onNavigate = useNav();
  return <NotificationSettingsPage mode={mode} onNavigate={onNavigate} />;
}

export function AccountPasswordView() {
  return <ChangePasswordPage />;
}

export function BranchInvoiceSettingsView() {
  return <BranchInvoiceSettingsPage />;
}
