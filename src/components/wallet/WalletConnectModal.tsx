'use client';

import { WalletReadyState, type WalletName } from '@solana/wallet-adapter-base';
import { useWallet, type Wallet } from '@solana/wallet-adapter-react';
import { AlertCircle, ArrowUpRight, ChevronRight, Loader2, ShieldCheck, X } from 'lucide-react';
import { useId, useMemo } from 'react';
import { ModalDialog } from '@/components/blotter/ModalDialog';
import { useBasisWallet, useIsClient } from './SolanaWalletProvider';

/** Official download pages, shown only for wallets not detected in this browser. */
const INSTALL_LINKS: ReadonlyArray<{ name: string; url: string; blurb: string }> = [
  { name: 'Phantom', url: 'https://phantom.com/download', blurb: 'Browser extension & mobile' },
  { name: 'Solflare', url: 'https://solflare.com/download', blurb: 'Browser extension & mobile' },
  { name: 'Backpack', url: 'https://backpack.app/downloads', blurb: 'Browser extension & mobile' },
];

const READY_RANK: Record<WalletReadyState, number> = {
  [WalletReadyState.Installed]: 0,
  [WalletReadyState.Loadable]: 1,
  [WalletReadyState.NotDetected]: 2,
  [WalletReadyState.Unsupported]: 3,
};

/**
 * Global BasisDesk wallet picker (native modal `<dialog>` via the shared ModalDialog).
 * Detected Wallet Standard wallets first, then clean install links.
 */
export function WalletConnectModal() {
  const titleId = useId();
  const isClient = useIsClient();
  const { connectModalOpen, closeConnectModal, walletError, clearWalletError, swapPending } =
    useBasisWallet();
  const { wallets, wallet, select, connect, connecting } = useWallet();
  const pendingSwap = connectModalOpen && swapPending;

  const { available, installLinks } = useMemo(() => {
    const usable = wallets
      .filter(
        (w) =>
          w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable,
      )
      .sort((a, b) => READY_RANK[a.readyState] - READY_RANK[b.readyState]);
    const names = new Set(usable.map((w) => w.adapter.name.toLowerCase()));
    return {
      available: usable,
      installLinks: INSTALL_LINKS.filter((link) => !names.has(link.name.toLowerCase())),
    };
  }, [wallets]);

  const handlePick = (name: WalletName) => {
    clearWalletError();
    if (wallet?.adapter.name === name) {
      // Same wallet already selected (e.g. a previous attempt was rejected) — retry explicitly.
      void connect().catch(() => undefined);
      return;
    }
    // autoConnect is enabled on the provider, so selecting a ready wallet triggers its connect prompt.
    select(name);
  };

  return (
    <ModalDialog open={connectModalOpen} onClose={closeConnectModal} labelledBy={titleId} maxWidth="460px">
      <header className="flex items-start justify-between gap-4 border-b border-line px-6 pb-4 pt-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] font-semibold tracking-[0.08em] uppercase text-accent">
              Solana mainnet
            </span>
            <span className="inline-flex items-center rounded-full bg-raised px-2.5 py-0.5 text-[12px] font-medium text-ink-2">
              Non-custodial
            </span>
          </div>
          <h1 id={titleId} className="mt-2 text-[20px] font-bold tracking-[-0.015em] text-ink">
            Connect wallet
          </h1>
          <p className="mt-1 text-[14px] leading-relaxed text-ink-2">
            {pendingSwap
              ? 'Connect a wallet to review a live Jupiter spot quote. Nothing is signed without your approval.'
              : 'Read balances, prefill carry size, and bind your paper trades to your public address.'}
          </p>
        </div>
        <button
          type="button"
          className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-[10px] border border-line-strong bg-transparent text-ink-2 transition-colors duration-150 hover:border-accent hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          onClick={closeConnectModal}
          aria-label="Close connect wallet dialog"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
        {walletError ? (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-[10px] bg-warn-bg px-4 py-3 text-[14px] text-warn-ink"
          >
            <AlertCircle size={16} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
            <span>{walletError}</span>
          </div>
        ) : null}

        {!isClient ? (
          <div className="space-y-2.5" aria-busy="true">
            <div className="h-[56px] w-full rounded-[10px] bg-raised" />
            <div className="h-[56px] w-full rounded-[10px] bg-raised" />
          </div>
        ) : (
          <>
            {available.length > 0 ? (
              <section aria-label="Detected wallets">
                <div className="mb-2.5 text-[13px] font-medium text-ink-2">
                  Detected in this browser
                </div>
                <ul className="space-y-2">
                  {available.map((w) => (
                    <li key={w.adapter.name}>
                      <WalletRow
                        entry={w}
                        busy={connecting && wallet?.adapter.name === w.adapter.name}
                        disabled={connecting}
                        onPick={handlePick}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ) : (
              <p className="rounded-[10px] border border-line bg-canvas px-4 py-3.5 text-[14px] leading-relaxed text-ink-2">
                No Solana wallet extension detected. Install one below, then reload this page.
              </p>
            )}

            {installLinks.length > 0 ? (
              <section aria-label="Install a wallet">
                <div className="mb-2.5 text-[13px] font-medium text-ink-2">
                  {available.length > 0 ? 'Other wallets' : 'Get a wallet'}
                </div>
                <ul className="divide-y divide-line overflow-hidden rounded-[10px] border border-line bg-canvas">
                  {installLinks.map((link) => (
                    <li key={link.name}>
                      <a
                        href={link.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex min-h-[52px] items-center justify-between gap-3 px-4 py-2.5 text-[14px] transition-colors duration-150 hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
                      >
                        <span className="flex flex-col">
                          <span className="font-semibold text-ink">{link.name}</span>
                          <span className="text-[12px] text-ink-2">{link.blurb}</span>
                        </span>
                        <span className="inline-flex items-center gap-1 text-[13px] font-medium text-accent">
                          Install
                          <ArrowUpRight size={14} aria-hidden="true" />
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        )}
      </div>

      <footer className="flex items-start gap-2.5 border-t border-line px-6 py-4 text-[13px] leading-relaxed text-ink-2">
        <ShieldCheck size={16} className="mt-0.5 shrink-0 text-good" aria-hidden="true" />
        <span>
          Connecting shares only your public address. BasisDesk never asks for a seed phrase or
          private key, and every mainnet swap requires your explicit signature in the wallet.
        </span>
      </footer>
    </ModalDialog>
  );
}

function WalletRow({
  entry,
  busy,
  disabled,
  onPick,
}: {
  entry: Wallet;
  busy: boolean;
  disabled: boolean;
  onPick: (name: WalletName) => void;
}) {
  const { adapter, readyState } = entry;
  const installed = readyState === WalletReadyState.Installed;
  return (
    <button
      type="button"
      onClick={() => onPick(adapter.name)}
      disabled={disabled}
      aria-busy={busy || undefined}
      className="group flex min-h-[56px] w-full cursor-pointer items-center gap-3 rounded-[10px] border border-line bg-canvas px-4 py-2.5 text-left transition-colors duration-150 hover:border-accent hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60"
    >
      {adapter.icon ? (
        // eslint-disable-next-line @next/next/no-img-element -- wallet icons are data: URIs supplied by the extension
        <img src={adapter.icon} alt="" width={28} height={28} className="shrink-0 rounded-[7px]" />
      ) : (
        <span className="h-7 w-7 shrink-0 rounded-[7px] bg-raised" aria-hidden="true" />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-semibold text-ink">{adapter.name}</span>
        <span className="block text-[12px] text-ink-2">{installed ? 'Installed' : 'Available'}</span>
      </span>
      {busy ? (
        <span className="inline-flex items-center gap-2 text-[13px] text-ink-2">
          <Loader2 size={14} className="bd-spin text-accent" aria-hidden="true" />
          Approve in wallet…
        </span>
      ) : (
        <span className="inline-flex items-center gap-2">
          {installed ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-good-bg px-2.5 py-0.5 text-[12px] font-semibold text-good">
              Detected
            </span>
          ) : null}
          <ChevronRight
            size={16}
            aria-hidden="true"
            className="text-ink-2 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-accent"
          />
        </span>
      )}
    </button>
  );
}
