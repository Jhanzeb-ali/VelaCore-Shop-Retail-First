'use client';

import React from 'react';
import { AuthProvider } from '@velacore/context/AuthContext.tsx';
import { ShopScopeProvider } from '@velacore/context/ShopScopeContext.tsx';

export function VelaCoreProviders({ children }: { children: React.ReactNode }) {
  return (
    <AuthProvider>
      <ShopScopeProvider>{children}</ShopScopeProvider>
    </AuthProvider>
  );
}
