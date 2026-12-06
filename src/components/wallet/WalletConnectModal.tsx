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
    <ModalDialog open={connectModalOpen} onClose={closeConnectModal} labelledBy={titleId} maxWidth="440px">
      <header className="flex items-start justify-between gap-4 border-b border-white/[0.07] px-5 pb-4 pt-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="bd-eyebrow">Solana mainnet</span>
            <span className="bd-pill tone-neutral">Non-custodial</span>
          </div>
          <h1 id={titleId} className="mt-2 text-[17px] font-semibold tracking-tight text-ink">
            Connect Wallet
          </h1>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-3">
            {pendingSwap
              ? 'Connect a wallet to review a live Jupiter spot quote. Nothing is signed without your approval.'
              : 'Read balances, prefill carry size, and bind your paper blotter to your public address.'}
          </p>
        </div>
        <button
          type="button"
          className="bd-btn bd-btn-icon shrink-0"
          onClick={closeConnectModal}
          aria-label="Close connect wallet dialog"
        >
          <X size={15} aria-hidden="true" />
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {walletError ? (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-[10px] border border-[rgba(244,63,94,0.3)] bg-[rgba(244,63,94,0.08)] px-3.5 py-2.5 text-[12.5px] text-rose-200"
          >
            <AlertCircle size={15} className="mt-0.5 shrink-0 text-rose-400" aria-hidden="true" />
            <span>{walletError}</span>
          </div>
        ) : null}

        {!isClient ? (
          <div className="space-y-2" aria-busy="true">
            <div className="bd-skeleton h-[52px] w-full" />
            <div className="bd-skeleton h-[52px] w-full" />
          </div>
        ) : (
          <>
            {available.length > 0 ? (
              <section aria-label="Detected wallets">
                <div className="bd-eyebrow mb-2">Detected in this browser</div>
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
              <p className="rounded-[10px] border border-white/[0.07] bg-white/[0.02] px-3.5 py-3 text-[12.5px] leading-relaxed text-ink-2">
                No Solana wallet extension detected. Install one below, then reload this page.
              </p>
            )}

            {installLinks.length > 0 ? (
              <section aria-label="Install a wallet">
                <div className="bd-eyebrow mb-2">{available.length > 0 ? 'Other wallets' : 'Get a wallet'}</div>
                <ul className="divide-y divide-white/[0.05] overflow-hidden rounded-[10px] border border-white/[0.07]">
                  {installLinks.map((link) => (
                    <li key={link.name}>
                      <a
                        href={link.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-[12.5px] transition-colors duration-150 hover:bg-white/[0.03]"
                      >
                        <span className="flex flex-col">
                          <span className="font-medium text-ink">{link.name}</span>
                          <span className="text-[11px] text-ink-3">{link.blurb}</span>
                        </span>
                        <span className="inline-flex items-center gap-1 text-[11.5px] text-accent">
                          Install
                          <ArrowUpRight size={12} aria-hidden="true" />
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

      <footer className="flex items-start gap-2.5 border-t border-white/[0.07] px-5 py-3.5 text-[11.5px] leading-relaxed text-ink-3">
        <ShieldCheck size={14} className="mt-0.5 shrink-0 text-emerald-400" aria-hidden="true" />
        <span>
          Connecting shares only your public address. BasisDesk never asks for a seed phrase or private
          key, and every mainnet swap requires your explicit signature in the wallet.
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
      className="group flex w-full items-center gap-3 rounded-[10px] border border-white/[0.07] bg-white/[0.02] px-3.5 py-2.5 text-left transition-colors duration-150 hover:border-[rgba(56,189,248,0.38)] hover:bg-[rgba(56,189,248,0.06)] disabled:cursor-not-allowed disabled:opacity-60"
    >
      {adapter.icon ? (
        // eslint-disable-next-line @next/next/no-img-element -- wallet icons are data: URIs supplied by the extension
        <img src={adapter.icon} alt="" width={28} height={28} className="shrink-0 rounded-[7px]" />
      ) : (
        <span className="h-7 w-7 shrink-0 rounded-[7px] bg-white/[0.06]" aria-hidden="true" />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] font-medium text-ink">{adapter.name}</span>
        <span className="block text-[11px] text-ink-3">{installed ? 'Installed' : 'Available'}</span>
      </span>
      {busy ? (
        <span className="inline-flex items-center gap-1.5 text-[11.5px] text-ink-2">
          <Loader2 size={13} className="bd-spin" aria-hidden="true" />
          Approve in wallet…
        </span>
      ) : (
        <span className="inline-flex items-center gap-2">
          {installed ? (
            <span className="bd-pill tone-viable">
              <span className="bd-dot" aria-hidden="true" />
              Detected
            </span>
          ) : null}
          <ChevronRight
            size={15}
            aria-hidden="true"
            className="text-ink-3 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-accent"
          />
        </span>
      )}
    </button>
  );
}
