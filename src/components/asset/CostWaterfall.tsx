import type { ReactNode } from 'react';
import { HYPERLIQUID_MAKER_FEE, HYPERLIQUID_TAKER_FEE } from '@/lib/math';
import {
  DASH,
  fmtBps,
  fmtDays,
  fmtPct,
  fmtPctFromFraction,
  fmtPrice,
  fmtQty,
  fmtSignedBps,
  fmtSignedUsd,
  fmtUsd,
  isNum,
  signTone,
} from './format';
import type { Scenario, SpotLegDetail } from './model';

interface CostWaterfallProps {
  scenario: Scenario;
}

function LegDetailRow({ leg, label }: { leg: SpotLegDetail | null; label: string }) {
  if (!leg) {
    return (
      <div className="px-6 py-4">
        <div className="text-[15px] font-semibold text-[#e8edf3]">{label}</div>
        <p className="mt-1 text-[13px] text-[#fcd679]">
          No Jupiter quote stored for this size and side — cost is not estimated.
        </p>
      </div>
    );
  }
  return null;
}

function CostLine({
  title,
  badge,
  usd,
  share,
  barTone,
  children,
}: {
  title: string;
  badge?: string;
  usd: number;
  share: number;
  barTone: string;
  children: ReactNode;
}) {
  return (
    <div className="px-6 py-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[15px] font-semibold text-[#e8edf3]">{title}</span>
            {badge && (
              <span className="rounded-[7px] border border-[#1f2733] bg-[#0b0f14] px-2 py-0.5 text-[12px] font-medium text-[#9aa7b6]">
                {badge}
              </span>
            )}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-[15px] font-bold tabular-nums text-[#e8edf3]">{fmtUsd(usd)}</div>
          <div className="text-[12px] tabular-nums text-[#9aa7b6]">{fmtPct(share * 100, 1)} of costs</div>
        </div>
      </div>
      <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-[#1f2733]">
        <div
          className={`h-full rounded-full transition-[width] duration-200 ${barTone}`}
          style={{ width: `${Math.min(100, Math.max(0, share * 100))}%` }}
        />
      </div>
      <div className="mt-3 text-[13px] text-[#9aa7b6]">{children}</div>
    </div>
  );
}

function KV({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <span className="text-[#9aa7b6]">{k}</span>
      <span className="font-medium tabular-nums text-[#e8edf3]">{children}</span>
    </div>
  );
}

function SpotLegBody({
  leg,
  jupiterImpliedMid,
}: {
  leg: SpotLegDetail;
  jupiterImpliedMid: number | null;
}) {
  return (
    <div className="space-y-0.5">
      <KV k="Quote">
        {fmtQty(leg.inQty)} {leg.inUnit} → {fmtQty(leg.outQty)} {leg.outUnit}
      </KV>
      <KV k="Router">{leg.router ?? DASH}</KV>
      <KV k={jupiterImpliedMid !== null ? 'Jupiter implied mid' : 'Reference mid'}>
        {fmtPrice(jupiterImpliedMid ?? leg.midPrice)}
      </KV>
      <KV k={jupiterImpliedMid !== null ? 'Half-spread vs Jup mid' : 'Cost vs mid'}>
        {fmtBps(leg.costBps)}
      </KV>
      <KV k="Jupiter feeBps">
        {isNum(leg.feeBps) ? fmtBps(leg.feeBps, 1) : DASH}
      </KV>
      <p className="pt-1 text-[12px] text-[#9aa7b6]">
        Measured against Jupiter&apos;s own implied mid so buy + sell sum cleanly to 100%. feeBps is
        already inside the quote — never double-counted.
      </p>
    </div>
  );
}

export function CostWaterfall({ scenario }: CostWaterfallProps) {
  const { friction, buyLeg, sellLeg, carry, sizeUsd, leverage, horizonDays } = scenario;
  const total = friction?.totalFrictionUsd ?? 0;
  const denom = total > 0 ? total : 1;

  const segments = friction
    ? [
        { key: 'buy', label: 'Jupiter buy', usd: buyLeg?.costUsd ?? 0, tone: 'bg-[#3ea6ff]' },
        { key: 'sell', label: 'Jupiter sell', usd: sellLeg?.costUsd ?? 0, tone: 'bg-[#34d399]' },
        { key: 'perp', label: 'Hyperliquid perp', usd: friction.perpTotalUsd, tone: 'bg-[#fbbf24]' },
        { key: 'fixed', label: 'Fixed / bridge', usd: friction.fixedCostUsd, tone: 'bg-[#9aa7b6]' },
      ]
    : [];

  const primary = carry?.trailing7d ?? null;
  const current = carry?.current ?? null;
  const beDays = primary?.breakevenDays ?? null;
  const effectiveMaxBeDays = Math.min(14, horizonDays);
  const timelineMax = Math.max(horizonDays, 14, beDays !== null ? beDays * 1.08 : 0);
  const bePos = beDays !== null ? Math.min(100, (beDays / timelineMax) * 100) : null;
  const horizonPos = (horizonDays / timelineMax) * 100;
  const thresholdPos = (effectiveMaxBeDays / timelineMax) * 100;
  const beWithinHorizon = beDays !== null && beDays <= effectiveMaxBeDays;

  return (
    <section
      aria-labelledby="waterfall-title"
      className="overflow-hidden rounded-[14px] border border-[#1f2733] bg-[#121821]"
    >
      <header className="flex items-start justify-between gap-4 border-b border-[#1f2733] px-6 py-5">
        <div className="min-w-0 flex-1">
          <h2 id="waterfall-title" className="text-[18px] font-bold text-[#e8edf3]">
            Trading costs breakdown
          </h2>
          <p className="mt-1 text-[13px] text-[#9aa7b6]">
            Round-trip costs for {fmtUsd(sizeUsd, 0)} from live Jupiter quotes and Hyperliquid fees.
          </p>
        </div>
        <div className="shrink-0 text-right">
          <div className="whitespace-nowrap text-[13px] font-medium text-[#9aa7b6]">Total cost</div>
          <div className="mt-0.5 whitespace-nowrap text-[22px] font-bold leading-tight tabular-nums text-[#e8edf3]">
            {friction ? fmtUsd(friction.totalFrictionUsd) : DASH}
          </div>
          {friction && (
            <div className="text-[12px] tabular-nums text-[#9aa7b6]">
              {fmtBps(friction.totalFrictionBps, 1)}
            </div>
          )}
        </div>
      </header>

      {/* Proportional cost bar */}
      <div className="border-b border-[#1f2733] px-6 py-4">
        {friction && total > 0 ? (
          <>
            <div
              className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-[#0b0f14]"
              role="img"
              aria-label="Proportional trading costs by component"
            >
              {segments.map((s) => (
                <div
                  key={s.key}
                  className={`h-full transition-[flex-grow] duration-200 ${s.tone}`}
                  style={{ flexGrow: Math.max(0, s.usd) / denom, flexBasis: 0 }}
                  title={`${s.label}: ${fmtUsd(s.usd)}`}
                />
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-x-5 gap-y-2 text-[13px] text-[#9aa7b6]">
              <div className="flex flex-wrap gap-x-5 gap-y-1.5">
                {segments.map((s) => (
                  <span key={s.key} className="inline-flex items-center gap-1.5">
                    <span className={`h-2 w-2 rounded-full ${s.tone}`} aria-hidden="true" />
                    <span>{s.label}</span>
                    <span className="font-medium tabular-nums text-[#e8edf3]">{fmtUsd(s.usd)}</span>
                  </span>
                ))}
              </div>
              {scenario.oracleDivergenceBps !== null ? (
                <span
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#1f2733] bg-[#0b0f14] px-2.5 py-0.5 text-[12px] tabular-nums text-[#9aa7b6]"
                  title="Informational difference between Jupiter's implied mid price and CoinGecko's on-chain spot mid price. Kept separate so it never distorts execution spread legs."
                >
                  <span>Spot Oracle Divergence</span>
                  <strong className="font-semibold text-[#e8edf3]">
                    {fmtSignedBps(scenario.oracleDivergenceBps)}
                  </strong>
                </span>
              ) : null}
            </div>
          </>
        ) : (
          <p className="rounded-[10px] bg-[#241d0c] px-4 py-3 text-[13px] text-[#fcd679]">
            Trading costs cannot be computed: both a Jupiter buy and sell quote are required for this size. Nothing is
            estimated in their place.
          </p>
        )}
      </div>

      <div className="divide-y divide-[#1f2733]">
        {buyLeg ? (
          <CostLine
            title="Jupiter spot buy leg"
            badge="USDC → token"
            usd={buyLeg.costUsd}
            share={Math.max(0, buyLeg.costUsd) / denom}
            barTone="bg-[#3ea6ff]"
          >
            <SpotLegBody leg={buyLeg} jupiterImpliedMid={scenario.jupiterImpliedMid} />
          </CostLine>
        ) : (
          <LegDetailRow leg={null} label="Jupiter spot buy leg" />
        )}

        {sellLeg ? (
          <CostLine
            title="Jupiter spot sell leg"
            badge="token → USDC"
            usd={sellLeg.costUsd}
            share={Math.max(0, sellLeg.costUsd) / denom}
            barTone="bg-[#34d399]"
          >
            <SpotLegBody leg={sellLeg} jupiterImpliedMid={scenario.jupiterImpliedMid} />
          </CostLine>
        ) : (
          <LegDetailRow leg={null} label="Jupiter spot sell leg" />
        )}

        {friction && (
          <CostLine
            title="Hyperliquid perp leg"
            badge="entry + exit"
            usd={friction.perpTotalUsd}
            share={Math.max(0, friction.perpTotalUsd) / denom}
            barTone="bg-[#fbbf24]"
          >
            <div className="space-y-0.5">
              <KV k={`Taker fee ${fmtPctFromFraction(friction.perpFeeRate ?? HYPERLIQUID_TAKER_FEE, 3)} × 2`}>
                {fmtUsd(friction.perpFeeUsd)}
              </KV>
              <KV k={`Maker fee (reference only · ${fmtPctFromFraction(HYPERLIQUID_MAKER_FEE, 3)} × 2)`}>
                {fmtUsd(sizeUsd * HYPERLIQUID_MAKER_FEE * 2)}
              </KV>
              <KV k={`Slippage ${scenario.perpSlippageBps !== null ? fmtBps(scenario.perpSlippageBps) : ''} × 2`}>
                {fmtUsd(friction.perpSlippageUsd)}
              </KV>
              <div className="flex items-center justify-between pt-1.5 text-[12px]">
                <span className="text-[#9aa7b6]">Slippage source</span>
                <span
                  className={`rounded-full px-2.5 py-0.5 font-semibold ${
                    scenario.perpSlippageSource === 'orderbook'
                      ? 'bg-[#0f2a22] text-[#34d399]'
                      : 'bg-[#241d0c] text-[#fcd679]'
                  }`}
                >
                  {scenario.perpSlippageSource === 'orderbook'
                    ? 'L2 Orderbook'
                    : scenario.perpSlippageSource === 'insufficient_depth'
                      ? 'Insufficient L2 depth'
                      : '2 bps assumption'}
                </span>
              </div>
            </div>
          </CostLine>
        )}

        {friction && (
          <CostLine
            title="Fixed / bridge cost"
            badge="user input"
            usd={friction.fixedCostUsd}
            share={Math.max(0, friction.fixedCostUsd) / denom}
            barTone="bg-[#9aa7b6]"
          >
            <p className="text-[#9aa7b6]">
              Optional fixed network or bridging cost from the controls above. Defaults to {fmtUsd(0)}.
            </p>
          </CostLine>
        )}
      </div>

      {/* Breakeven & carry summary */}
      <div className="border-t border-[#1f2733] px-6 py-5">
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-[15px] font-semibold text-[#e8edf3]">
            Carry summary · {horizonDays} days
          </h3>
          <span className="text-[12px] text-[#9aa7b6]">
            Based on Hyperliquid 7-day average funding
          </span>
        </div>

        {primary ? (
          <>
            <div className="mb-5">
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 text-[13px]">
                <span className="text-[#9aa7b6]">
                  Costs <span className="font-semibold tabular-nums text-[#e8edf3]">{fmtUsd(total)}</span> ÷ daily funding{' '}
                  <span className="font-semibold tabular-nums text-[#e8edf3]">{fmtUsd(primary.dailyFundingUsd)}</span>
                </span>
                <span className="font-semibold tabular-nums text-[#e8edf3]">
                  Breaks even: {beDays !== null ? fmtDays(beDays) : 'never (D ≤ 0)'}
                </span>
              </div>
              <div className="relative h-2 rounded-full bg-[#0b0f14]" aria-hidden="true">
                {bePos !== null && (
                  <div
                    className={`absolute inset-y-0 left-0 rounded-full transition-[width] duration-200 ${
                      beWithinHorizon ? 'bg-[#34d399]' : 'bg-[#fbbf24]'
                    }`}
                    style={{ width: `${bePos}%` }}
                  />
                )}
                <div
                  className="absolute -top-1 -bottom-1 w-0.5 bg-[#fbbf24]"
                  style={{ left: `${thresholdPos}%` }}
                />
                <div
                  className="absolute -top-1 -bottom-1 w-0.5 bg-[#3ea6ff]"
                  style={{ left: `${Math.min(100, horizonPos)}%` }}
                />
              </div>
              <div className="relative mt-2 h-4 text-[12px] tabular-nums text-[#9aa7b6]">
                <span className="absolute left-0">0d</span>
                <span className="absolute -translate-x-1/2 text-[#fbbf24]" style={{ left: `${thresholdPos}%` }}>
                  {effectiveMaxBeDays}d limit
                </span>
                <span
                  className="absolute -translate-x-full text-[#3ea6ff]"
                  style={{ left: `${Math.min(100, horizonPos)}%` }}
                >
                  {horizonDays}d hold
                </span>
              </div>
            </div>

            <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-[10px] border border-[#1f2733] bg-[#1f2733] lg:grid-cols-4">
              <Metric label="Daily funding" value={fmtSignedUsd(primary.dailyFundingUsd)} tone={signTone(primary.dailyFundingUsd)} />
              <Metric label={`Net (${horizonDays}d)`} value={fmtSignedUsd(primary.netCarryUsd)} tone={signTone(primary.netCarryUsd)} />
              <Metric label="Capital needed" value={fmtUsd(primary.capitalRequiredUsd, 0)} sub={`${fmtUsd(sizeUsd, 0)} + ${fmtUsd(sizeUsd / leverage, 0)} @ ${leverage}x`} />
              <Metric label={`Return (${horizonDays}d)`} value={`${(primary.returnOnCapital * 100).toFixed(2)}%`} tone={signTone(primary.returnOnCapital)} />
              <Metric label="Annualized ROC" value={`${(primary.annualizedRoc * 100).toFixed(2)}%`} tone={signTone(primary.annualizedRoc)} sub="Return × 365/H" />
              <Metric label="7d avg funding" value={`${(primary.fundingApr * 100).toFixed(2)}%`} tone={signTone(primary.fundingApr)} sub="annualized" />
              <Metric label="Gross funding" value={fmtSignedUsd(primary.grossCarryUsd)} tone={signTone(primary.grossCarryUsd)} />
              <Metric
                label="At current rate"
                value={current ? fmtSignedUsd(current.netCarryUsd) : DASH}
                tone={current ? signTone(current.netCarryUsd) : undefined}
                sub={current ? `BE ${current.breakevenDays !== null ? fmtDays(current.breakevenDays) : 'never'}` : undefined}
              />
            </dl>
          </>
        ) : (
          <p className="text-[13px] text-[#9aa7b6]">
            {friction
              ? 'No 7-day trailing funding average is available yet, so breakeven and profit are not computed.'
              : 'Carry profit cannot be computed without both Jupiter buy and sell quotes.'}
          </p>
        )}
      </div>
    </section>
  );
}

function Metric({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: string;
}) {
  return (
    <div className="bg-[#121821] p-3.5">
      <dt className="text-[12px] font-medium text-[#9aa7b6]">{label}</dt>
      <dd className={`mt-1 text-[16px] font-bold tabular-nums ${tone ?? 'text-[#e8edf3]'}`}>{value}</dd>
      {sub && <div className="mt-0.5 text-[11px] tabular-nums text-[#9aa7b6]">{sub}</div>}
    </div>
  );
}
