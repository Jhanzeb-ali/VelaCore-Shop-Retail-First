'use client';

import React from 'react';
import { useShellNavigate } from '../AppShell.tsx';
import { OwnerDashboardPage } from '@velacore/pages/OwnerDashboardPage.tsx';
import { SellerDashboardPage } from '@velacore/pages/SellerDashboardPage.tsx';

function useNav() {
  return useShellNavigate();
}

export function OwnerDashboardView() {
  const onNavigate = useNav();
  return <OwnerDashboardPage onNavigate={onNavigate} />;
}

export function SellerDashboardView() {
  const onNavigate = useNav();
  return <SellerDashboardPage onNavigate={onNavigate} />;
}
