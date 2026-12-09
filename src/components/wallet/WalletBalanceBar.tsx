'use client';

import { ArrowLeftRight, Check, RefreshCw, SlidersHorizontal } from 'lucide-react';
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
 * Compact read-only Solana balance strip rendered ONLY when a wallet is connected.
 * Offers 1-click carry tier prefill and Spot Swap entry using exact reference tokens.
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

const MIN_WALLET_PREFILL_USD = 100;

  const suggestedTier =
    balances && (balances.totalTrackedUsd ?? 0) >= MIN_WALLET_PREFILL_USD
      ? balances.suggestedCarryTierUsd
      : null;
  const tierMatched = suggestedTier !== null && currentSizeUsd === suggestedTier;
  const wsolAmount = balances?.tokens.WSOL.amount ?? 0;

  return (
    <section
      aria-label="Connected Solana wallet balances"
      className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3 rounded-[14px] border border-line bg-surface px-5 py-3.5"
    >
      {/* Left: Wallet identity + live token readouts */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2">
          <span className={styles.liveDot} aria-hidden="true" />
          <span className="text-[14px] font-semibold tabular-nums text-ink" title={address}>
            Wallet {shortAddress(address)}
          </span>
          <span className="hidden rounded-full bg-good-bg px-2.5 py-0.5 text-[12px] font-semibold text-good sm:inline-flex">
            Read-only
          </span>
        </div>

        <span className="hidden h-4 w-px bg-line md:inline-block" aria-hidden="true" />

        {balanceStatus === 'loading' && !balances ? (
          <div className="flex items-center gap-2.5" aria-busy="true">
            <div className="h-4 w-20 rounded-[6px] bg-raised" />
            <div className="h-4 w-16 rounded-[6px] bg-raised" />
            <div className="h-4 w-24 rounded-[6px] bg-raised" />
            <span className="sr-only">Loading Solana wallet balances…</span>
          </div>
        ) : balances ? (
          <dl className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[14px] tabular-nums">
            {DISPLAY_TOKENS.map((sym) => {
              const token = balances.tokens[sym];
              const isPrimary = sym === 'USDC' || sym === 'SOL';
              if (!isPrimary && (!token.amount || token.amount <= 0)) return null;
              return (
                <div key={sym} className="inline-flex items-baseline gap-1.5">
                  <dt className="text-[13px] font-medium text-ink-2">{sym}</dt>
                  <dd className={sym === 'USDC' ? 'font-semibold text-ink' : 'font-medium text-ink'}>
                    {formatTokenAmount(token.amount, sym)}
                  </dd>
                </div>
              );
            })}
            {wsolAmount > 0 ? (
              <div className="inline-flex items-baseline gap-1.5">
                <dt className="text-[13px] font-medium text-ink-2">WSOL</dt>
                <dd className="font-medium text-ink">{formatTokenAmount(wsolAmount, 'SOL')}</dd>
              </div>
            ) : null}
            {balances.totalTrackedUsd !== null ? (
              <div className="inline-flex items-baseline gap-1.5 border-l border-line pl-3.5">
                <dt className="text-[13px] font-medium text-ink-2">Tracked</dt>
                <dd className="font-semibold text-good">{formatUsd(balances.totalTrackedUsd)}</dd>
              </div>
            ) : null}
          </dl>
        ) : (
          <span className="text-[13px] text-warn-ink">
            {balanceError ?? 'Wallet balances temporarily unavailable.'}
          </span>
        )}
      </div>

      {/* Right: Prefill tier + Swap spot + Refresh */}
      <div className="flex flex-wrap items-center gap-2.5">
        {suggestedTier !== null ? (
          <button
            type="button"
            onClick={() => onPrefillSize(suggestedTier)}
            className={`inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-[10px] border px-4 text-[14px] font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
              tierMatched
                ? 'border-good bg-good-bg text-good'
                : 'border-accent bg-raised text-ink hover:bg-accent hover:text-accent-ink'
            }`}
            title={`Set investment tier to ${formatSizeLabel(suggestedTier)} based on your tracked wallet balance`}
          >
            {tierMatched ? (
              <Check size={14} aria-hidden="true" className="shrink-0" />
            ) : (
              <SlidersHorizontal size={14} aria-hidden="true" className="shrink-0" />
            )}
            <span>
              {tierMatched
                ? `Prefilled ${formatSizeLabel(suggestedTier)}`
                : `Prefill ${formatSizeLabel(suggestedTier)}`}
            </span>
          </button>
        ) : null}

        <button
          type="button"
          className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-line-strong bg-transparent px-4 text-[14px] font-semibold text-ink transition-colors duration-150 hover:border-accent hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          onClick={() => openSwap({ asset: defaultSwapAsset, side: 'buy', amountUsd: 25 })}
        >
          <ArrowLeftRight size={14} aria-hidden="true" className="shrink-0 text-accent" />
          <span>Swap spot</span>
        </button>

        <button
          type="button"
          className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-[10px] border border-line-strong bg-transparent text-ink-2 transition-colors duration-150 hover:border-accent hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50"
          onClick={() => refreshBalances(true)}
          disabled={refreshingBalances}
          aria-label="Refresh wallet balances"
          title={
            balances?.updatedAt
              ? `Refresh balances (last synced ${formatTimestampUtc(balances.updatedAt)})`
              : 'Refresh balances'
          }
        >
          <RefreshCw size={15} aria-hidden="true" className={refreshingBalances ? 'bd-spin text-accent' : ''} />
        </button>
      </div>
    </section>
  );
}
