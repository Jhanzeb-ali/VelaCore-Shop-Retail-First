'use client';

import React from 'react';
import { AuthProvider } from '@velacore/context/AuthContext.tsx';

export function VelaCoreProviders({ children }: { children: React.ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>;
}
