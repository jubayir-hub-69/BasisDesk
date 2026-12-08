'use client';

import { ShieldAlert, ShieldCheck, TrendingDown, TrendingUp, Users } from 'lucide-react';
import type { AssetSymbol, SpotSafetySnapshot } from '@/lib/types';
import { SPOT_SAFETY_MAX_TOP10_EX_LP_PCT, SPOT_SAFETY_MIN_GT_SCORE } from '@/lib/math';
import { DASH, fmtPct, fmtUsdCompact, fmtUtcMinute } from './format';

export interface SpotSafetyCardProps {
  symbol: AssetSymbol;
  safety: SpotSafetySnapshot | null;
}

function authorityLabel(
  active: boolean | null,
  symbol: AssetSymbol,
): { text: string; tone: string } {
  if (symbol === 'SOL') {
    return { text: 'Native wSOL wrapper', tone: 'text-[#34d399]' };
  }
  if (active === false) {
    return { text: 'Revoked (safe)', tone: 'text-[#34d399]' };
  }
  if (active === true) {
    return { text: 'Active (risk)', tone: 'text-[#fbbf24]' };
  }
  return { text: DASH, tone: 'text-[#9aa7b6]' };
}

function smartMoneyStyle(signal: SpotSafetySnapshot['smartMoney']['signal']): {
  label: string;
  pillClass: string;
} {
  switch (signal) {
    case 'accumulating':
      return { label: 'Accumulating', pillClass: 'bg-[#0f2a22] text-[#34d399]' };
    case 'holding':
      return { label: 'Holding', pillClass: 'bg-[#1b2a3d] text-[#3ea6ff]' };
    case 'exiting':
      return { label: 'Exiting', pillClass: 'bg-[#241d0c] text-[#fcd679]' };
    default:
      return { label: 'Insufficient data', pillClass: 'bg-[#0b0f14] text-[#9aa7b6]' };
  }
}

export function SpotSafetyCard({ symbol, safety }: SpotSafetyCardProps) {
  if (!safety) {
    return (
      <section
        aria-label="On-chain spot safety gate"
        className="overflow-hidden rounded-[14px] border border-[#1f2733] bg-[#121821] p-6"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="m-0 text-[18px] font-bold text-[#e8edf3]">
              Spot-leg safety gate &amp; smart money
            </h2>
            <p className="mt-1 text-[13px] text-[#9aa7b6]">
              CoinGecko on-chain contract security, holder concentration, and top-20 wallet flow are
              not cached for {symbol} yet. Nothing is estimated in their place.
            </p>
          </div>
          <span className="text-[12px] text-[#9aa7b6]">Computed by BasisDesk · not CoinGecko</span>
        </div>
      </section>
    );
  }

  const mintStatus = authorityLabel(safety.mintAuthorityActive, symbol);
  const freezeStatus = authorityLabel(safety.freezeAuthorityActive, symbol);
  const gtScore = safety.gtScore;
  const gtPass = gtScore === null || gtScore >= SPOT_SAFETY_MIN_GT_SCORE;
  const top10ExLp = safety.top10ExLpHolderPct;
  const concPass = top10ExLp === null || top10ExLp <= SPOT_SAFETY_MAX_TOP10_EX_LP_PCT;
  const sm = smartMoneyStyle(safety.smartMoney.signal);

  return (
    <section
      aria-label="On-chain spot safety gate and smart money flow"
      className="overflow-hidden rounded-[14px] border border-[#1f2733] bg-[#121821]"
    >
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-[#1f2733] px-6 py-5">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="m-0 text-[18px] font-bold text-[#e8edf3]">
              Spot-leg safety gate &amp; smart money
            </h2>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-0.5 text-[12px] font-semibold ${
                safety.passed
                  ? 'bg-[#0f2a22] text-[#34d399]'
                  : 'bg-[#241d0c] text-[#fcd679]'
              }`}
            >
              {safety.passed ? (
                <ShieldCheck size={13} aria-hidden="true" />
              ) : (
                <ShieldAlert size={13} aria-hidden="true" />
              )}
              {safety.passed ? 'SAFETY GATE PASSED' : 'SPOT RISK GATE'}
            </span>
          </div>
          <p className="mt-1 text-[13px] text-[#9aa7b6]">
            Live CoinGecko Solana on-chain token security, top-20 holders ex-LP, and top-20
            realized-PnL wallet flow · Computed by BasisDesk · not CoinGecko.
          </p>
        </div>
        <span className="text-[12px] tabular-nums text-[#9aa7b6]">
          Checked {fmtUtcMinute(safety.fetchedAt)} (6h cache)
        </span>
      </header>

      {!safety.passed && safety.riskReasons.length > 0 ? (
        <div className="border-b border-[#1f2733] bg-[#241d0c] px-6 py-3.5 text-[13px] text-[#fcd679]">
          <strong className="font-semibold">Hard risk gate triggered:</strong>{' '}
          {safety.riskReasons.join(' · ')}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-px bg-[#1f2733] lg:grid-cols-3">
        {/* Column 1: GT Score & Contract Authorities */}
        <div className="bg-[#121821] p-5">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[13px] font-medium text-[#9aa7b6]">GeckoTerminal GT Score</span>
            <span
              className={`text-[22px] font-bold tabular-nums ${
                gtScore === null ? 'text-[#9aa7b6]' : gtPass ? 'text-[#34d399]' : 'text-[#fbbf24]'
              }`}
            >
              {gtScore !== null ? `${gtScore.toFixed(1)} / 100` : DASH}
            </span>
          </div>

          <div
            className="relative mt-2.5 h-2 rounded-full bg-[#0b0f14]"
            role="meter"
            aria-label="GeckoTerminal GT Score"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={gtScore ?? undefined}
          >
            {gtScore !== null ? (
              <div
                className={`absolute inset-y-0 left-0 rounded-full ${gtPass ? 'bg-[#34d399]' : 'bg-[#fbbf24]'}`}
                style={{ width: `${Math.min(100, Math.max(0, gtScore))}%` }}
              />
            ) : null}
            <div
              className="absolute -top-1 -bottom-1 w-0.5 bg-[#fbbf24]"
              style={{ left: `${SPOT_SAFETY_MIN_GT_SCORE}%` }}
              aria-hidden="true"
            />
          </div>
          <div className="mt-1 flex justify-between text-[11px] tabular-nums text-[#9aa7b6]">
            <span>0</span>
            <span className="text-[#fbbf24]">min {SPOT_SAFETY_MIN_GT_SCORE}</span>
            <span>100</span>
          </div>

          <dl className="mt-4 space-y-1.5 text-[13px]">
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-[#9aa7b6]">Mint authority</dt>
              <dd className={`font-semibold ${mintStatus.tone}`}>{mintStatus.text}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-[#9aa7b6]">Freeze authority</dt>
              <dd className={`font-semibold ${freezeStatus.tone}`}>{freezeStatus.text}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-[#9aa7b6]">Honeypot scan</dt>
              <dd
                className={`font-semibold ${
                  safety.isHoneypot === true
                    ? 'text-[#fbbf24]'
                    : safety.isHoneypot === false
                      ? 'text-[#34d399]'
                      : 'text-[#9aa7b6]'
                }`}
              >
                {safety.isHoneypot === true
                  ? 'Flagged'
                  : safety.isHoneypot === false
                    ? 'Clean'
                    : DASH}
              </dd>
            </div>
          </dl>
        </div>

        {/* Column 2: Holder Concentration (Top-10 ex-LP) */}
        <div className="bg-[#121821] p-5">
          <div className="flex items-baseline justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#9aa7b6]">
              <Users size={13} aria-hidden="true" />
              Top-10 ex-LP concentration
            </span>
            <span
              className={`text-[22px] font-bold tabular-nums ${
                top10ExLp === null
                  ? 'text-[#9aa7b6]'
                  : concPass
                    ? 'text-[#34d399]'
                    : 'text-[#fbbf24]'
              }`}
            >
              {top10ExLp !== null ? fmtPct(top10ExLp, 1) : DASH}
            </span>
          </div>

          <div
            className="relative mt-2.5 h-2 rounded-full bg-[#0b0f14]"
            role="meter"
            aria-label="Top 10 ex-LP holder concentration"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={top10ExLp ?? undefined}
          >
            {top10ExLp !== null ? (
              <div
                className={`absolute inset-y-0 left-0 rounded-full ${concPass ? 'bg-[#3ea6ff]' : 'bg-[#fbbf24]'}`}
                style={{ width: `${Math.min(100, Math.max(0, top10ExLp))}%` }}
              />
            ) : null}
            <div
              className="absolute -top-1 -bottom-1 w-0.5 bg-[#fbbf24]"
              style={{ left: `${SPOT_SAFETY_MAX_TOP10_EX_LP_PCT}%` }}
              aria-hidden="true"
            />
          </div>
          <div className="mt-1 flex justify-between text-[11px] tabular-nums text-[#9aa7b6]">
            <span>0%</span>
            <span className="text-[#fbbf24]">max {SPOT_SAFETY_MAX_TOP10_EX_LP_PCT}%</span>
            <span>100%</span>
          </div>

          <dl className="mt-4 space-y-1.5 text-[13px]">
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-[#9aa7b6]">Total SPL holders</dt>
              <dd className="font-semibold tabular-nums text-[#e8edf3]">
                {safety.holderCount !== null
                  ? Math.round(safety.holderCount).toLocaleString('en-US')
                  : DASH}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-[#9aa7b6]">Raw top-10 (incl. LP)</dt>
              <dd className="font-medium tabular-nums text-[#e8edf3]">
                {safety.top10HolderPct !== null ? fmtPct(safety.top10HolderPct, 1) : DASH}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-[#9aa7b6]">Developer holding</dt>
              <dd className="font-medium tabular-nums text-[#e8edf3]">
                {safety.developerHoldingPct !== null ? fmtPct(safety.developerHoldingPct, 2) : DASH}
              </dd>
            </div>
          </dl>
        </div>

        {/* Column 3: Smart-Money Flow (Top 20 Profitable Solana Wallets) */}
        <div className="bg-[#121821] p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-[#9aa7b6]">Smart-money flow (top 20)</span>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${sm.pillClass}`}
            >
              {safety.smartMoney.signal === 'exiting' ? (
                <TrendingDown size={12} aria-hidden="true" />
              ) : (
                <TrendingUp size={12} aria-hidden="true" />
              )}
              {sm.label}
            </span>
          </div>

          <p className="mt-2.5 text-[13px] leading-snug text-[#e8edf3]">
            {safety.smartMoney.summary}
          </p>

          <dl className="mt-3.5 space-y-1.5 text-[13px]">
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-[#9aa7b6]">Top-20 realized PnL</dt>
              <dd className="font-semibold tabular-nums text-[#34d399]">
                {fmtUsdCompact(safety.smartMoney.totalRealizedPnlUsd)}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-[#9aa7b6]">Top-20 unrealized PnL</dt>
              <dd className="font-medium tabular-nums text-[#e8edf3]">
                {fmtUsdCompact(safety.smartMoney.totalUnrealizedPnlUsd)}
              </dd>
            </div>
            {safety.smartMoney.topWalletVerifiedPnlUsd !== null ? (
              <div className="flex items-baseline justify-between gap-2">
                <dt className="text-[#9aa7b6]">#1 wallet total PnL</dt>
                <dd className="font-semibold tabular-nums text-[#3ea6ff]">
                  {fmtUsdCompact(safety.smartMoney.topWalletVerifiedPnlUsd)}
                </dd>
              </div>
            ) : null}
          </dl>
        </div>
      </div>

      <footer className="border-t border-[#1f2733] bg-[#0b0f14] px-6 py-2.5 text-[11.5px] text-[#9aa7b6]">
        {safety.disclaimer}
      </footer>
    </section>
  );
}
