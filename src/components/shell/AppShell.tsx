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
  /** Optional override for the header wallet control (defaults to `<WalletButton />`). */
  walletSlot?: ReactNode;
}

function ShellFrame({ children, walletSlot }: AppShellProps) {
  const { feed, ledgerCount, refreshing, triggerRefresh, refreshLedgerCount } = useFeedStatus();
  const [ledgerOpen, setLedgerOpen] = useState(false);

  const openLedger = useCallback(() => setLedgerOpen(true), []);
  const closeLedger = useCallback(() => {
    setLedgerOpen(false);
    refreshLedgerCount();
  }, [refreshLedgerCount]);

  const isStale = feed.stale || feed.state === 'stale';

  return (
    <div className="flex min-h-screen flex-col bg-[#0b0f14] text-[#e8edf3]">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-50 focus:rounded-[10px] focus:border focus:border-[#3ea6ff] focus:bg-[#121821] focus:px-4 focus:py-2 focus:text-[14px] focus:font-semibold focus:text-[#e8edf3]"
      >
        Skip to content
      </a>
      <TopNav
        feed={feed}
        ledgerCount={ledgerCount}
        onOpenLedger={openLedger}
        walletSlot={walletSlot ?? <WalletButton />}
      />
      {isStale ? (
        <StaleBanner
          updatedAt={feed.updatedAt}
          dataSource={feed.dataSource}
          refreshing={refreshing}
          onRefresh={triggerRefresh}
        />
      ) : null}
      <div id="main" className="flex-1">
        {children}
      </div>
      <ComplianceFooter
        feed={feed}
        ledgerCount={ledgerCount}
        refreshing={refreshing}
        onRefresh={triggerRefresh}
        onOpenLedger={openLedger}
      />
      <ApiLedgerDrawer open={ledgerOpen} onClose={closeLedger} />
      <WalletConnectModal />
      <SpotSwapModal />
    </div>
  );
}

/**
 * Global application shell: 72px header, content region, footer with Refresh & API Ledger,
 * global API Ledger drawer, and Solana wallet/swap overlays.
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
