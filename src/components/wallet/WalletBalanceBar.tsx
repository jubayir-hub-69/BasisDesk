'use client';

import { ArrowLeftRight, Check, RefreshCw, SlidersHorizontal, Wallet } from 'lucide-react';
import { formatSizeLabel, formatTimestampUtc, formatUsd } from '@/components/shell/formatters';
import type { AssetSymbol, StandardSizeUsd } from '@/lib/types';
import { useBasisWallet, useIsClient } from './SolanaWalletProvider';
import { DISPLAY_TOKENS, formatTokenAmount, shortAddress } from './wallet-format';
import styles from './wallet.module.css';

export interface WalletBalanceBarProps {
  currentSizeUsd: StandardSizeUsd;
  onPrefillSize: (tier: StandardSizeUsd) => void;
  defaultSwapAsset?: AssetSymbol;
}

/**
 * Compact read-only Solana balance strip rendered on the Carry Matrix ONLY when a
 * wallet is connected. Offers 1-click carry tier prefill and Spot Swap entry.
 */
export function WalletBalanceBar({
  currentSizeUsd,
  onPrefillSize,
  defaultSwapAsset = 'SOL',
}: WalletBalanceBarProps) {
  const isClient = useIsClient();
  const {
    connected,
    address,
    balances,
    balanceStatus,
    balanceError,
    refreshingBalances,
    refreshBalances,
    openSwap,
  } = useBasisWallet();

  if (!isClient || !connected || !address) return null;

  const suggestedTier = balances?.suggestedCarryTierUsd ?? null;
  const tierMatched = suggestedTier !== null && currentSizeUsd === suggestedTier;
  const wsolAmount = balances?.tokens.WSOL.amount ?? 0;

  return (
    <section
      aria-label="Connected Solana wallet balances"
      className="bd-card flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-[rgba(16,185,129,0.22)] bg-[#0c1117] px-4 py-2.5 sm:px-5"
    >
      {/* Left: Wallet badge + live token readouts */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2">
          <span className={styles.liveDot} aria-hidden="true" />
          <Wallet size={13} aria-hidden="true" className="text-emerald-400" />
          <span className="font-mono text-[12px] font-medium text-ink" title={address}>
            {shortAddress(address)}
          </span>
          <span className="hidden rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-px text-[10px] font-medium uppercase tracking-[0.06em] text-ink-3 sm:inline">
            Read-only RPC
          </span>
        </div>

        <span className="hidden h-4 w-px bg-white/[0.08] md:inline-block" aria-hidden="true" />

        {balanceStatus === 'loading' && !balances ? (
          <div className="flex items-center gap-2" aria-busy="true">
            <div className="bd-skeleton h-4 w-20" />
            <div className="bd-skeleton h-4 w-16" />
            <div className="bd-skeleton h-4 w-24" />
            <span className="sr-only">Loading Solana wallet balances…</span>
          </div>
        ) : balances ? (
          <dl className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1 font-mono text-[12px] tabular-nums">
            {DISPLAY_TOKENS.map((sym) => {
              const token = balances.tokens[sym];
              const isPrimary = sym === 'USDC' || sym === 'SOL';
              // Show USDC and SOL always; show JUP/BONK/WIF when non-zero (or keep compact)
              if (!isPrimary && (!token.amount || token.amount <= 0)) return null;
              return (
                <div key={sym} className="inline-flex items-baseline gap-1">
                  <dt className="text-[10.5px] font-medium text-ink-3">{sym}</dt>
                  <dd className={sym === 'USDC' ? 'font-semibold text-ink' : 'text-ink-2'}>
                    {formatTokenAmount(token.amount, sym)}
                  </dd>
                </div>
              );
            })}
            {wsolAmount > 0 ? (
              <div className="inline-flex items-baseline gap-1">
                <dt className="text-[10.5px] font-medium text-ink-3">WSOL</dt>
                <dd className="text-ink-2">{formatTokenAmount(wsolAmount, 'SOL')}</dd>
              </div>
            ) : null}
            {balances.totalTrackedUsd !== null ? (
              <div className="inline-flex items-baseline gap-1 border-l border-white/[0.08] pl-3">
                <dt className="text-[10.5px] font-medium text-ink-3">Tracked</dt>
                <dd className="font-semibold text-pos">{formatUsd(balances.totalTrackedUsd)}</dd>
              </div>
            ) : null}
          </dl>
        ) : (
          <span className="text-[12px] text-amber-300">
            {balanceError ?? 'Wallet balances temporarily unavailable.'}
          </span>
        )}
      </div>

      {/* Right: Prefill tier + Swap Spot + Refresh */}
      <div className="flex flex-wrap items-center gap-2">
        {suggestedTier !== null ? (
          <button
            type="button"
            onClick={() => onPrefillSize(suggestedTier)}
            className={`bd-btn h-7 px-2.5 text-[11.5px] ${
              tierMatched
                ? 'border-[rgba(16,185,129,0.35)] bg-[rgba(16,185,129,0.1)] text-emerald-200'
                : 'border-[rgba(56,189,248,0.32)] bg-[rgba(56,189,248,0.08)] text-[#e8f7ff] hover:border-[rgba(56,189,248,0.5)] hover:bg-[rgba(56,189,248,0.14)]'
            }`}
            title={`Set matrix size tier to ${formatSizeLabel(suggestedTier)} based on your tracked wallet balance`}
          >
            {tierMatched ? (
              <Check size={12} aria-hidden="true" className="text-emerald-400" />
            ) : (
              <SlidersHorizontal size={12} aria-hidden="true" className="text-accent" />
            )}
            <span>
              {tierMatched
                ? `Prefilled ${formatSizeLabel(suggestedTier)}`
                : `Prefill from Wallet (${formatSizeLabel(suggestedTier)})`}
            </span>
          </button>
        ) : null}

        <button
          type="button"
          className="bd-btn h-7 px-2.5 text-[11.5px]"
          onClick={() => openSwap({ asset: defaultSwapAsset, side: 'buy', amountUsd: 25 })}
        >
          <ArrowLeftRight size={12} aria-hidden="true" className="text-accent" />
          <span>Swap Spot</span>
        </button>

        <button
          type="button"
          className="bd-btn bd-btn-icon h-7 w-7"
          onClick={() => refreshBalances(true)}
          disabled={refreshingBalances}
          aria-label="Refresh wallet balances"
          title={
            balances?.updatedAt
              ? `Refresh balances (last synced ${formatTimestampUtc(balances.updatedAt)})`
              : 'Refresh balances'
          }
        >
          <RefreshCw size={12} aria-hidden="true" className={refreshingBalances ? 'bd-spin' : ''} />
        </button>
      </div>
    </section>
  );
}
