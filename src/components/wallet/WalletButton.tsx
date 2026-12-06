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

function WalletGlyph({ icon, size = 14 }: { icon: string | null; size?: number }) {
  if (!icon) return <Wallet size={size} aria-hidden="true" className="text-ink-2" />;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- wallet icons are data: URIs supplied by the extension
    <img src={icon} alt="" width={size} height={size} className="shrink-0 rounded-[4px]" />
  );
}

/**
 * TopNav wallet control.
 * Disconnected: primary "Connect Wallet". Connected: emerald status pill
 * (icon · `Ab12…9xYz` · live USDC) that toggles a native popover account panel.
 */
export function WalletButton() {
  const isClient = useIsClient();
  const wallet = useBasisWallet();

  if (!isClient) {
    return (
      <button type="button" className="bd-btn bd-btn-primary" disabled aria-hidden="true" tabIndex={-1}>
        <Wallet size={14} aria-hidden="true" />
        <span className="hidden sm:inline">Connect Wallet</span>
      </button>
    );
  }

  if (!wallet.connected || !wallet.address) {
    return (
      <button
        type="button"
        className="bd-btn bd-btn-primary"
        onClick={wallet.openConnectModal}
        aria-haspopup="dialog"
        disabled={wallet.connecting}
      >
        {wallet.connecting ? (
          <Loader2 size={14} className="bd-spin" aria-hidden="true" />
        ) : (
          <Wallet size={14} aria-hidden="true" />
        )}
        <span className="hidden sm:inline">{wallet.connecting ? 'Connecting…' : 'Connect Wallet'}</span>
        <span className="sm:hidden">{wallet.connecting ? '…' : 'Connect'}</span>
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
        className="bd-btn gap-2 pl-2.5 pr-3"
        aria-label={`Wallet ${short}${usdc !== null ? `, ${usdcLabel} USDC` : ''}. Open wallet panel`}
      >
        <span className={styles.liveDot} aria-hidden="true" />
        <WalletGlyph icon={walletIcon} />
        <span className="font-mono text-[12px] text-ink">{short}</span>
        <span className="hidden items-baseline gap-1 border-l border-white/[0.08] pl-2 font-mono text-[12px] tabular-nums text-ink-2 md:inline-flex">
          {usdcLabel}
          <span className="text-[10.5px] text-ink-3">USDC</span>
        </span>
      </button>

      <dialog
        ref={panelRef}
        id={panelId}
        popover="auto"
        className={styles.panel}
        aria-labelledby={titleId}
      >
        {/* Identity */}
        <div className="flex items-start justify-between gap-3 border-b border-white/[0.07] px-4 pb-3 pt-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <WalletGlyph icon={walletIcon} size={16} />
              <h2 id={titleId} className="text-[13px] font-semibold text-ink">
                {walletName ?? 'Solana wallet'}
              </h2>
              <span className="bd-pill tone-viable">
                <span className="bd-dot" aria-hidden="true" />
                Mainnet
              </span>
            </div>
            <p className="mt-1.5 truncate font-mono text-[11.5px] text-ink-2" title={address}>
              {shortAddress(address, 8, 8)}
            </p>
          </div>
          <button
            type="button"
            popoverTarget={panelId}
            popoverTargetAction="hide"
            className="bd-btn bd-btn-icon h-7 w-7 shrink-0"
            aria-label="Close wallet panel"
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>

        {/* Balances */}
        <BalanceList balances={balances} status={balanceStatus} />

        {balanceError ? (
          <p role="status" className="border-t border-white/[0.07] px-4 py-2 text-[11.5px] text-amber-300">
            {balanceError}
          </p>
        ) : null}

        {/* Actions */}
        <div className="grid grid-cols-2 gap-2 border-t border-white/[0.07] px-4 py-3">
          <button type="button" className="bd-btn justify-start" onClick={() => void handleCopy()}>
            {copied ? (
              <Check size={13} aria-hidden="true" className="text-pos" />
            ) : (
              <Copy size={13} aria-hidden="true" className="text-ink-2" />
            )}
            <span aria-live="polite">{copied ? 'Copied' : 'Copy Address'}</span>
          </button>
          <button
            type="button"
            className="bd-btn justify-start"
            onClick={() => refreshBalances(true)}
            disabled={refreshingBalances}
          >
            <RefreshCw size={13} aria-hidden="true" className={refreshingBalances ? 'bd-spin' : 'text-ink-2'} />
            Refresh Balances
          </button>
          <button
            type="button"
            className="bd-btn bd-btn-primary col-span-2"
            onClick={() => {
              hidePanel();
              openSwap({ asset: 'SOL', side: 'buy', amountUsd: 25 });
            }}
          >
            <ArrowLeftRight size={13} aria-hidden="true" />
            Execute Spot Swap
          </button>
          <a
            href={solscanAccountUrl(address)}
            target="_blank"
            rel="noopener noreferrer"
            className="bd-btn justify-start text-ink-2"
          >
            <ExternalLink size={13} aria-hidden="true" />
            Solscan
          </a>
          <button
            type="button"
            className="bd-btn justify-start text-ink-2 hover:!border-[rgba(244,63,94,0.4)] hover:!text-rose-200"
            onClick={() => {
              hidePanel();
              void disconnect();
            }}
          >
            <LogOut size={13} aria-hidden="true" />
            Disconnect
          </button>
        </div>

        <p className="border-t border-white/[0.07] px-4 py-2.5 text-[11px] leading-relaxed text-ink-3">
          Read-only balances via BasisDesk&rsquo;s server RPC proxy
          {balances?.updatedAt ? ` · ${formatTimestampUtc(balances.updatedAt)}` : ''}
          {balances?.cached ? ' · cached' : ''}. BasisDesk never holds a key — every swap is signed in your wallet.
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
        <div className="space-y-2 px-4 py-3" aria-busy="true">
          {DISPLAY_TOKENS.map((sym) => (
            <div key={sym} className="bd-skeleton h-5 w-full" />
          ))}
          <span className="sr-only">Loading wallet balances…</span>
        </div>
      );
    }
    return <p className="px-4 py-3 text-[12px] text-ink-3">Balances unavailable.</p>;
  }

  const wsol = balances.tokens.WSOL.amount ?? 0;

  return (
    <div className="px-4 py-2.5">
      <dl className="divide-y divide-white/[0.05]">
        {DISPLAY_TOKENS.map((sym) => {
          const token = balances.tokens[sym];
          return (
            <div key={sym} className="flex items-baseline justify-between gap-3 py-1.5">
              <dt className="font-mono text-[12px] font-medium text-ink-2">{sym}</dt>
              <dd className="flex items-baseline gap-2 text-right font-mono tabular-nums">
                <span className="text-[12.5px] text-ink">{formatTokenAmount(token.amount, sym)}</span>
                <span className="w-[76px] text-[11px] text-ink-3">
                  {token.usdValue !== null ? formatUsd(token.usdValue) : sym === 'USDC' ? '' : '—'}
                </span>
              </dd>
            </div>
          );
        })}
      </dl>
      {wsol > 0 ? (
        <p className="mt-1 font-mono text-[10.5px] tabular-nums text-ink-3">
          + {formatTokenAmount(wsol, 'SOL')} wrapped SOL
        </p>
      ) : null}
      <div className="mt-2 flex items-baseline justify-between border-t border-white/[0.07] pt-2">
        <span className="bd-eyebrow">Tracked value</span>
        <span className="font-mono text-[13px] font-semibold tabular-nums text-ink">
          {formatUsd(balances.totalTrackedUsd)}
        </span>
      </div>
    </div>
  );
}
