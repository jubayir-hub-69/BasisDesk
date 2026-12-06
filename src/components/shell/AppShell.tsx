'use client';

import { useCallback, useState, type ReactNode } from 'react';
import {
  SolanaWalletProvider,
  SpotSwapModal,
  WalletButton,
  WalletConnectModal,
} from '@/components/wallet';
import { ApiLedgerDrawer } from './ApiLedgerDrawer';
import { ComplianceFooter } from './ComplianceFooter';
import { FeedStatusProvider, useFeedStatus } from './FeedStatus';
import { StaleBanner } from './StaleBanner';
import { TopNav } from './TopNav';

export interface AppShellProps {
  children: ReactNode;
  /** Phase 4 slot: Solana wallet-connect button rendered at the right edge of the header. */
  walletSlot?: ReactNode;
}

function ShellFrame({ children, walletSlot }: AppShellProps) {
  const { feed, ledgerCount, refreshLedgerCount } = useFeedStatus();
  const [ledgerOpen, setLedgerOpen] = useState(false);

  const openLedger = useCallback(() => setLedgerOpen(true), []);
  const closeLedger = useCallback(() => {
    setLedgerOpen(false);
    refreshLedgerCount();
  }, [refreshLedgerCount]);

  return (
    <div className="flex min-h-screen flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-50 focus:rounded-md focus:bg-raised focus:px-3 focus:py-2 focus:text-[13px] focus:text-ink"
      >
        Skip to content
      </a>
      <TopNav
        feed={feed}
        ledgerCount={ledgerCount}
        onOpenLedger={openLedger}
        walletSlot={walletSlot ?? <WalletButton />}
      />
      {feed.stale && feed.state === 'stale' ? (
        <StaleBanner updatedAt={feed.updatedAt} dataSource={feed.dataSource} />
      ) : null}
      <div id="main" className="flex-1">
        {children}
      </div>
      <ComplianceFooter />
      <ApiLedgerDrawer open={ledgerOpen} onClose={closeLedger} />
      <WalletConnectModal />
      <SpotSwapModal />
    </div>
  );
}

/**
 * Global application shell: sticky glass header, stale banner, content region,
 * compliance footer, global API Ledger drawer, and Solana wallet/swap overlays.
 */
export function AppShell({ children, walletSlot }: AppShellProps) {
  return (
    <FeedStatusProvider>
      <SolanaWalletProvider>
        <ShellFrame walletSlot={walletSlot}>{children}</ShellFrame>
      </SolanaWalletProvider>
    </FeedStatusProvider>
  );
}
