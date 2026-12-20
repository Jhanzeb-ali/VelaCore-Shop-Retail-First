import type { Metadata, Viewport } from 'next';
import React from 'react';
import { VelaCoreProviders } from '../components/VelaCoreProviders.tsx';
import './globals.css';

export const metadata: Metadata = {
  title: 'VelaCore — Multi-Shop Retail POS & Management',
  description:
    'VelaCore owner-controlled multi-shop retail POS, branch inventory, stock purchases, shopkeeper returns, and consolidated financial management.',
  openGraph: {
    title: 'VelaCore — Multi-Shop Retail POS & Management',
    description:
      'Owner-controlled multi-shop retail POS, branch inventory, sales, returns, and consolidated financial ledger.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
  },
  icons: {
    icon: '/icon.svg',
    apple: '/apple-touch-icon.png',
  },
  appleWebApp: {
    capable: true,
    title: 'VelaCore',
    statusBarStyle: 'default',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#1D4ED8',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,400..700;1,9..40,400..700&family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="bg-slate-50 text-slate-900 antialiased selection:bg-blue-100 selection:text-blue-900">
        <VelaCoreProviders>{children}</VelaCoreProviders>
      </body>
    </html>
  );
}
