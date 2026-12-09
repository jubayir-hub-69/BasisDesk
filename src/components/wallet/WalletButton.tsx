'use client';

import {
  ArrowLeftRight,
  Check,
  Copy,
  ExternalLink,
  Loader2,
  LogOut,
  RefreshCw,
  Wallet,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { formatTimestampUtc, formatUsd } from '@/components/shell/formatters';
import { useBasisWallet, useIsClient } from './SolanaWalletProvider';
import {
  DISPLAY_TOKENS,
  formatTokenAmount,
  shortAddress,
  solscanAccountUrl,
  type WalletBalances,
} from './wallet-format';
import styles from './wallet.module.css';

function WalletGlyph({ icon, size = 16 }: { icon: string | null; size?: number }) {
  if (!icon) return <Wallet size={size} aria-hidden="true" className="shrink-0 text-ink-2" />;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- wallet icons are data: URIs supplied by the extension
    <img src={icon} alt="" width={size} height={size} className="shrink-0 rounded-[4px]" />
  );
}

/**
 * TopNav wallet control matching the reference header button verbatim.
 * Disconnected: "Connect wallet". Connected: "Wallet <shortAddress>" toggling
 * a native `<dialog popover="auto">` account panel.
 */
export function WalletButton() {
  const isClient = useIsClient();
  const wallet = useBasisWallet();

  if (!isClient) {
    return (
      <button type="button" className={styles.headerBtn} disabled aria-hidden="true" tabIndex={-1}>
        Connect wallet
      </button>
    );
  }

  if (!wallet.connected || !wallet.address) {
    return (
      <button
        type="button"
        className={styles.headerBtn}
        onClick={wallet.openConnectModal}
        aria-haspopup="dialog"
        disabled={wallet.connecting}
      >
        {wallet.connecting ? (
          <Loader2 size={15} className="bd-spin text-ink-2" aria-hidden="true" />
        ) : null}
        <span>{wallet.connecting ? 'Connecting…' : 'Connect wallet'}</span>
      </button>
    );
  }

  return <ConnectedWallet />;
}

function ConnectedWallet() {
  const {
    address,
    walletName,
    walletIcon,
    balances,
    balanceStatus,
    balanceError,
    refreshingBalances,
    refreshBalances,
    openSwap,
    disconnect,
  } = useBasisWallet();
  const panelId = useId();
  const titleId = useId();
  const panelRef = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(id);
  }, [copied]);

  const hidePanel = useCallback(() => {
    const el = panelRef.current;
    if (!el || typeof el.hidePopover !== 'function') return;
    try {
      if (el.matches(':popover-open')) el.hidePopover();
    } catch {
      // Ignore if popover pseudo-class is unsupported.
    }
  }, []);

  const handleCopy = useCallback(async () => {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }, [address]);

  if (!address) return null;

  const usdc = balances?.usdcBalance ?? null;
  const short = shortAddress(address);
  const usdcLabel =
    balanceStatus === 'loading' ? '…' : usdc !== null ? formatTokenAmount(usdc, 'USDC') : '—';

  return (
    <>
      <button
        type="button"
        popoverTarget={panelId}
        className={styles.headerBtn}
        aria-label={`Wallet ${short}${usdc !== null ? `, ${usdcLabel} USDC` : ''}. Open wallet panel`}
      >
        Wallet {short}
      </button>

      <dialog
        ref={panelRef}
        id={panelId}
        popover="auto"
        className={styles.panel}
        aria-labelledby={titleId}
      >
        {/* Identity */}
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 pb-4 pt-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <WalletGlyph icon={walletIcon} size={18} />
              <h2 id={titleId} className="text-[15px] font-semibold text-ink">
                {walletName ?? 'Solana wallet'}
              </h2>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-good-bg px-2.5 py-0.5 text-[12px] font-semibold text-good">
                <span className={styles.liveDot} aria-hidden="true" />
                Mainnet
              </span>
            </div>
            <p className="mt-1.5 truncate text-[13px] tabular-nums text-ink-2" title={address}>
              {shortAddress(address, 8, 8)}
            </p>
          </div>
          <button
            type="button"
            popoverTarget={panelId}
            popoverTargetAction="hide"
            className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-[10px] border border-line-strong bg-transparent text-ink-2 transition-colors duration-150 hover:border-accent hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            aria-label="Close wallet panel"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {/* Balances */}
        <BalanceList balances={balances} status={balanceStatus} />

        {balanceError ? (
          <p
            role="status"
            className="mx-5 mb-3 rounded-[10px] bg-warn-bg px-3.5 py-2.5 text-[13px] text-warn-ink"
          >
            {balanceError}
          </p>
        ) : null}

        {/* Actions */}
        <div className="grid grid-cols-2 gap-2.5 border-t border-line px-5 py-4">
          <button
            type="button"
            className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-line-strong bg-transparent px-3 text-[14px] font-semibold text-ink transition-colors duration-150 hover:border-accent hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            onClick={() => void handleCopy()}
          >
            {copied ? (
              <Check size={14} aria-hidden="true" className="shrink-0 text-good" />
            ) : (
              <Copy size={14} aria-hidden="true" className="shrink-0 text-ink-2" />
            )}
            <span aria-live="polite">{copied ? 'Copied' : 'Copy address'}</span>
          </button>
          <button
            type="button"
            className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-line-strong bg-transparent px-3 text-[14px] font-semibold text-ink transition-colors duration-150 hover:border-accent hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50"
            onClick={() => refreshBalances(true)}
            disabled={refreshingBalances}
          >
            <RefreshCw
              size={14}
              aria-hidden="true"
              className={refreshingBalances ? 'bd-spin shrink-0 text-accent' : 'shrink-0 text-ink-2'}
            />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            className="col-span-2 inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-accent bg-accent px-4 text-[15px] font-semibold text-accent-ink transition-opacity duration-150 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            onClick={() => {
              hidePanel();
              openSwap({ asset: 'SOL', side: 'buy', amountUsd: 25 });
            }}
          >
            <ArrowLeftRight size={15} aria-hidden="true" />
            <span>Execute spot swap</span>
          </button>
          <a
            href={solscanAccountUrl(address)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[10px] border border-line-strong bg-transparent px-3 text-[14px] font-medium text-ink transition-colors duration-150 hover:border-accent hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <ExternalLink size={14} aria-hidden="true" className="shrink-0 text-ink-2" />
            <span>Solscan</span>
          </a>
          <button
            type="button"
            className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-line-strong bg-transparent px-3 text-[14px] font-medium text-ink-2 transition-colors duration-150 hover:border-warn hover:bg-warn-bg hover:text-warn-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            onClick={() => {
              hidePanel();
              void disconnect();
            }}
          >
            <LogOut size={14} aria-hidden="true" className="shrink-0" />
            <span>Disconnect</span>
          </button>
        </div>

        <p className="border-t border-line px-5 py-3 text-[12px] leading-relaxed text-ink-2">
          Read-only balances via BasisDesk&rsquo;s server RPC proxy
          {balances?.updatedAt ? ` · ${formatTimestampUtc(balances.updatedAt)}` : ''}
          {balances?.cached ? ' · cached' : ''}. BasisDesk never holds a key — every swap is signed
          in your wallet.
        </p>
      </dialog>
    </>
  );
}

function BalanceList({
  balances,
  status,
}: {
  balances: WalletBalances | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
}) {
  if (!balances) {
    if (status === 'loading') {
      return (
        <div className="space-y-2.5 px-5 py-4" aria-busy="true">
          {DISPLAY_TOKENS.map((sym) => (
            <div key={sym} className="h-6 w-full rounded-[7px] bg-raised" />
          ))}
          <span className="sr-only">Loading wallet balances…</span>
        </div>
      );
    }
    return <p className="px-5 py-4 text-[13px] text-ink-2">Balances unavailable.</p>;
  }

  const wsol = balances.tokens.WSOL.amount ?? 0;

  return (
    <div className="px-5 py-3">
      <dl className="divide-y divide-line">
        {DISPLAY_TOKENS.map((sym) => {
          const token = balances.tokens[sym];
          return (
            <div key={sym} className="flex items-baseline justify-between gap-3 py-2">
              <dt className="text-[13px] font-medium text-ink-2">{sym}</dt>
              <dd className="flex items-baseline gap-3 text-right tabular-nums">
                <span className="text-[14px] font-semibold text-ink">
                  {formatTokenAmount(token.amount, sym)}
                </span>
                <span className="w-[78px] text-[13px] text-ink-2">
                  {token.usdValue !== null ? formatUsd(token.usdValue) : sym === 'USDC' ? '' : '—'}
                </span>
              </dd>
            </div>
          );
        })}
      </dl>
      {wsol > 0 ? (
        <p className="mt-1.5 text-[12px] tabular-nums text-ink-2">
          + {formatTokenAmount(wsol, 'SOL')} wrapped SOL
        </p>
      ) : null}
      <div className="mt-2.5 flex items-baseline justify-between border-t border-line pt-3">
        <span className="text-[13px] font-medium text-ink-2">Tracked value</span>
        <span className="text-[15px] font-bold tabular-nums text-ink">
          {formatUsd(balances.totalTrackedUsd)}
        </span>
      </div>
    </div>
  );
}
