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

  const suggestedTier = balances?.suggestedCarryTierUsd ?? null;
  const tierMatched = suggestedTier !== null && currentSizeUsd === suggestedTier;
  const wsolAmount = balances?.tokens.WSOL.amount ?? 0;

  return (
    <section
      aria-label="Connected Solana wallet balances"
      className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3 rounded-[14px] border border-[#1f2733] bg-[#121821] px-5 py-3.5"
    >
      {/* Left: Wallet identity + live token readouts */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2">
          <span className={styles.liveDot} aria-hidden="true" />
          <span className="text-[14px] font-semibold tabular-nums text-[#e8edf3]" title={address}>
            Wallet {shortAddress(address)}
          </span>
          <span className="hidden rounded-full bg-[#0f2a22] px-2.5 py-0.5 text-[12px] font-semibold text-[#34d399] sm:inline-flex">
            Read-only
          </span>
        </div>

        <span className="hidden h-4 w-px bg-[#1f2733] md:inline-block" aria-hidden="true" />

        {balanceStatus === 'loading' && !balances ? (
          <div className="flex items-center gap-2.5" aria-busy="true">
            <div className="h-4 w-20 rounded-[6px] bg-[#1b2a3d]" />
            <div className="h-4 w-16 rounded-[6px] bg-[#1b2a3d]" />
            <div className="h-4 w-24 rounded-[6px] bg-[#1b2a3d]" />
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
                  <dt className="text-[13px] font-medium text-[#9aa7b6]">{sym}</dt>
                  <dd className={sym === 'USDC' ? 'font-semibold text-[#e8edf3]' : 'font-medium text-[#e8edf3]'}>
                    {formatTokenAmount(token.amount, sym)}
                  </dd>
                </div>
              );
            })}
            {wsolAmount > 0 ? (
              <div className="inline-flex items-baseline gap-1.5">
                <dt className="text-[13px] font-medium text-[#9aa7b6]">WSOL</dt>
                <dd className="font-medium text-[#e8edf3]">{formatTokenAmount(wsolAmount, 'SOL')}</dd>
              </div>
            ) : null}
            {balances.totalTrackedUsd !== null ? (
              <div className="inline-flex items-baseline gap-1.5 border-l border-[#1f2733] pl-3.5">
                <dt className="text-[13px] font-medium text-[#9aa7b6]">Tracked</dt>
                <dd className="font-semibold text-[#34d399]">{formatUsd(balances.totalTrackedUsd)}</dd>
              </div>
            ) : null}
          </dl>
        ) : (
          <span className="text-[13px] text-[#fcd679]">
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
            className={`inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-[10px] border px-4 text-[14px] font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff] ${
              tierMatched
                ? 'border-[#34d399] bg-[#0f2a22] text-[#34d399]'
                : 'border-[#3ea6ff] bg-[#1b2a3d] text-[#e8edf3] hover:bg-[#3ea6ff] hover:text-[#06121f]'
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
          className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-[#2a3647] bg-transparent px-4 text-[14px] font-semibold text-[#e8edf3] transition-colors duration-150 hover:border-[#3ea6ff] hover:bg-[#1b2a3d] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff]"
          onClick={() => openSwap({ asset: defaultSwapAsset, side: 'buy', amountUsd: 25 })}
        >
          <ArrowLeftRight size={14} aria-hidden="true" className="shrink-0 text-[#3ea6ff]" />
          <span>Swap spot</span>
        </button>

        <button
          type="button"
          className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-[10px] border border-[#2a3647] bg-transparent text-[#9aa7b6] transition-colors duration-150 hover:border-[#3ea6ff] hover:text-[#e8edf3] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff] disabled:cursor-not-allowed disabled:opacity-50"
          onClick={() => refreshBalances(true)}
          disabled={refreshingBalances}
          aria-label="Refresh wallet balances"
          title={
            balances?.updatedAt
              ? `Refresh balances (last synced ${formatTimestampUtc(balances.updatedAt)})`
              : 'Refresh balances'
          }
        >
          <RefreshCw size={15} aria-hidden="true" className={refreshingBalances ? 'bd-spin text-[#3ea6ff]' : ''} />
        </button>
      </div>
    </section>
  );
}
