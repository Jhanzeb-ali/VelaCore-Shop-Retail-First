'use client';

import React, { useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { OwnerDashboardPage } from '@velacore/pages/OwnerDashboardPage.tsx';
import { SellerDashboardPage } from '@velacore/pages/SellerDashboardPage.tsx';

function useNav() {
  const router = useRouter();
  return useCallback(
    (nextPath: string) => {
      router.push(nextPath.startsWith('/') ? nextPath : `/${nextPath}`);
    },
    [router]
  );
}

export function OwnerDashboardView() {
  const onNavigate = useNav();
  return <OwnerDashboardPage onNavigate={onNavigate} />;
}

export function SellerDashboardView() {
  const onNavigate = useNav();
  return <SellerDashboardPage onNavigate={onNavigate} />;
}
