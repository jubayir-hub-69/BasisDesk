import type { Metadata, Viewport } from 'next';
import { Inter } from 'next/font/google';
import type { ReactNode } from 'react';
import { AppShell } from '@/components/shell';
import './globals.css';

const inter = Inter({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-inter',
  display: 'swap',
});

export const metadata: Metadata = {
  metadataBase: new URL('https://basisdesk-theta.vercel.app'),
  title: {
    default: 'BasisDesk — Solana Spot-Perp Carry Desk',
    template: '%s · BasisDesk',
  },
  description:
    'Institutional Solana cash-and-carry workbench screening 27 Solana-ecosystem perpetuals after live Jupiter Swap V2 quotes, Hyperliquid L2 depth, CoinGecko on-chain safety gates, and 30-day backtests.',
  openGraph: {
    title: 'BasisDesk — Solana Spot-Perp Carry Desk',
    description:
      'Live Solana spot-perp funding carry after real execution costs, L2 depth, on-chain spot safety gates, and 30-day historical backtests.',
    images: [
      {
        url: '/brand/basisdesk-logo.png',
        width: 512,
        height: 512,
        alt: 'BasisDesk Brand Logo',
      },
    ],
  },
  twitter: {
    card: 'summary',
    title: 'BasisDesk — Solana Spot-Perp Carry Desk',
    description:
      'Live Solana spot-perp funding carry after real Jupiter V2 quotes, Hyperliquid L2 depth, and CoinGecko on-chain safety gates.',
    images: ['/brand/basisdesk-logo.png'],
  },
};

export const viewport: Viewport = {
  themeColor: '#0b0f14',
  colorScheme: 'dark',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  return (
    <html lang="en" className={inter.variable}>
      <body className="font-sans antialiased">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
