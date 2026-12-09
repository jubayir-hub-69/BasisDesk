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

/**
 * Computes 1-decimal percentage shares (in `[0..100]`) that always sum to `100.0%`
 * when total > 0 while preserving symmetry when two legs (e.g. buy & sell) have identical USD costs.
 */
export function computeBalancedPercentageShares(values: readonly number[]): number[] {
  const sanitized = values.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const total = sanitized.reduce((acc, v) => acc + v, 0);
  if (total <= 0) {
    return sanitized.map(() => 0);
  }

  const exactTenths = sanitized.map((v) => (v / total) * 1000);
  const tenths = exactTenths.map((x) => Math.floor(x));
  let deficit = 1000 - tenths.reduce((acc, t) => acc + t, 0);

  if (deficit > 0) {
    const candidates = exactTenths
      .map((x, idx) => ({ idx, value: sanitized[idx]!, rem: x - tenths[idx]! }))
      .filter((c) => c.value > 0)
      .sort((a, b) => b.rem - a.rem || b.value - a.value || a.idx - b.idx);

    // If a single remaining tenth would split two equal-cost legs asymmetrically (e.g. equal buy/sell),
    // assign it to the largest distinct positive segment so identical USD costs display identical %.
    if (deficit > 0 && deficit < candidates.length) {
      const lastIncluded = candidates[deficit - 1]!;
      const firstExcluded = candidates[deficit]!;
      if (Math.abs(lastIncluded.value - firstExcluded.value) <= 1e-9) {
        const tieValue = lastIncluded.value;
        const tiedBefore = candidates
          .slice(0, deficit)
          .filter((c) => Math.abs(c.value - tieValue) <= 1e-9);
        const nonTiedBefore = candidates
          .slice(0, deficit)
          .filter((c) => Math.abs(c.value - tieValue) > 1e-9);

        for (const c of nonTiedBefore) {
          tenths[c.idx] += 1;
          deficit -= 1;
        }

        const largestOther = candidates
          .filter(
            (c) =>
              Math.abs(c.value - tieValue) > 1e-9 &&
              !nonTiedBefore.some((n) => n.idx === c.idx),
          )
          .sort((a, b) => b.value - a.value)[0];

        if (largestOther && deficit > 0) {
          tenths[largestOther.idx] += deficit;
          deficit = 0;
        } else {
          for (const c of tiedBefore) {
            if (deficit <= 0) break;
            tenths[c.idx] += 1;
            deficit -= 1;
          }
        }
      }
    }

    for (let i = 0; i < candidates.length && deficit > 0; i += 1) {
      tenths[candidates[i]!.idx] += 1;
      deficit -= 1;
    }
  }

  return tenths.map((t) => t / 10);
}

function LegDetailRow({ leg, label }: { leg: SpotLegDetail | null; label: string }) {
  if (!leg) {
    return (
      <div className="px-4 py-4 sm:px-6">
        <div className="text-[15px] font-semibold text-ink">{label}</div>
        <p className="mt-1 text-[13px] text-warn-ink">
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
  sharePct,
  barTone,
  children,
}: {
  title: string;
  badge?: string;
  usd: number;
  sharePct: number;
  barTone: string;
  children: ReactNode;
}) {
  return (
    <div className="px-4 py-4 sm:px-6">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[15px] font-semibold text-ink">{title}</span>
            {badge && (
              <span className="rounded-[7px] border border-line bg-canvas px-2 py-0.5 text-[12px] font-medium text-ink-2">
                {badge}
              </span>
            )}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-[15px] font-bold tabular-nums text-ink">{fmtUsd(usd)}</div>
          <div className="text-[12px] tabular-nums text-ink-2">{fmtPct(sharePct, 1)} of costs</div>
        </div>
      </div>
      <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-line">
        <div
          className={`h-full rounded-full transition-[width] duration-200 ${barTone}`}
          style={{ width: `${Math.min(100, Math.max(0, sharePct))}%` }}
        />
      </div>
      <div className="mt-3 text-[13px] text-ink-2">{children}</div>
    </div>
  );
}

function KV({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <span className="text-ink-2">{k}</span>
      <span className="font-medium tabular-nums text-ink">{children}</span>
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
      <p className="pt-1 text-[12px] text-ink-2">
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
        { key: 'buy', label: 'Jupiter buy', usd: buyLeg?.costUsd ?? 0, tone: 'bg-accent' },
        { key: 'sell', label: 'Jupiter sell', usd: sellLeg?.costUsd ?? 0, tone: 'bg-good' },
        { key: 'perp', label: 'Hyperliquid perp', usd: friction.perpTotalUsd, tone: 'bg-warn' },
        { key: 'fixed', label: 'Fixed / bridge', usd: friction.fixedCostUsd, tone: 'bg-ink-2' },
      ]
    : [];
  const [buySharePct, sellSharePct, perpSharePct, fixedSharePct] =
    computeBalancedPercentageShares([
      buyLeg?.costUsd ?? 0,
      sellLeg?.costUsd ?? 0,
      friction?.perpTotalUsd ?? 0,
      friction?.fixedCostUsd ?? 0,
    ]);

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
      className="overflow-hidden rounded-[14px] border border-line bg-surface"
    >
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-line px-4 py-4 sm:flex-nowrap sm:px-6 sm:py-5">
        <div className="min-w-0 flex-1">
          <h2 id="waterfall-title" className="text-[18px] font-bold text-ink">
            Trading costs breakdown
          </h2>
          <p className="mt-1 text-[13px] text-ink-2">
            Round-trip costs for {fmtUsd(sizeUsd, 0)} from live Jupiter quotes and Hyperliquid fees.
          </p>
        </div>
        <div className="shrink-0 text-left sm:text-right">
          <div className="whitespace-nowrap text-[13px] font-medium text-ink-2">Total cost</div>
          <div className="mt-0.5 whitespace-nowrap text-[22px] font-bold leading-tight tabular-nums text-ink">
            {friction ? fmtUsd(friction.totalFrictionUsd) : DASH}
          </div>
          {friction && (
            <div className="text-[12px] tabular-nums text-ink-2">
              {fmtBps(friction.totalFrictionBps, 1)}
            </div>
          )}
        </div>
      </header>

      {/* Proportional cost bar */}
      <div className="border-b border-line px-4 py-4 sm:px-6">
        {friction && total > 0 ? (
          <>
            <div
              className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-canvas"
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
            <div className="mt-3 flex flex-wrap items-center justify-between gap-x-5 gap-y-2 text-[13px] text-ink-2">
              <div className="flex flex-wrap gap-x-5 gap-y-1.5">
                {segments.map((s) => (
                  <span key={s.key} className="inline-flex items-center gap-1.5">
                    <span className={`h-2 w-2 rounded-full ${s.tone}`} aria-hidden="true" />
                    <span>{s.label}</span>
                    <span className="font-medium tabular-nums text-ink">{fmtUsd(s.usd)}</span>
                  </span>
                ))}
              </div>
              {scenario.oracleDivergenceBps !== null ? (
                <span
                  className="inline-flex items-center gap-1.5 rounded-full border border-line bg-canvas px-2.5 py-0.5 text-[12px] tabular-nums text-ink-2"
                  title="Informational difference between Jupiter's implied mid price and CoinGecko's on-chain spot mid price. Kept separate so it never distorts execution spread legs."
                >
                  <span>Spot Oracle Divergence</span>
                  <strong className="font-semibold text-ink">
                    {fmtSignedBps(scenario.oracleDivergenceBps)}
                  </strong>
                </span>
              ) : null}
            </div>
          </>
        ) : (
          <p className="rounded-[10px] bg-warn-bg px-4 py-3 text-[13px] text-warn-ink">
            Trading costs cannot be computed: both a Jupiter buy and sell quote are required for this size. Nothing is
            estimated in their place.
          </p>
        )}
      </div>

      <div className="divide-y divide-line">
        {buyLeg ? (
          <CostLine
            title="Jupiter spot buy leg"
            badge="USDC → token"
            usd={buyLeg.costUsd}
            sharePct={buySharePct ?? 0}
            barTone="bg-accent"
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
            sharePct={sellSharePct ?? 0}
            barTone="bg-good"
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
            sharePct={perpSharePct ?? 0}
            barTone="bg-warn"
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
                <span className="text-ink-2">Slippage source</span>
                <span
                  className={`rounded-full px-2.5 py-0.5 font-semibold ${
                    scenario.perpSlippageSource === 'orderbook'
                      ? 'bg-good-bg text-good'
                      : 'bg-warn-bg text-warn-ink'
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
            sharePct={fixedSharePct ?? 0}
            barTone="bg-ink-2"
          >
            <p className="text-ink-2">
              Optional fixed network or bridging cost from the controls above. Defaults to {fmtUsd(0)}.
            </p>
          </CostLine>
        )}
      </div>

      {/* Breakeven & carry summary */}
      <div className="border-t border-line px-4 py-4 sm:px-6 sm:py-5">
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-[15px] font-semibold text-ink">
            Carry summary · {horizonDays} days
          </h3>
          <span className="text-[12px] text-ink-2">
            Based on Hyperliquid 7-day average funding
          </span>
        </div>

        {primary ? (
          <>
            <div className="mb-5">
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 text-[13px]">
                <span className="text-ink-2">
                  Costs <span className="font-semibold tabular-nums text-ink">{fmtUsd(total)}</span> ÷ daily funding{' '}
                  <span className="font-semibold tabular-nums text-ink">{fmtUsd(primary.dailyFundingUsd)}</span>
                </span>
                <span className="font-semibold tabular-nums text-ink">
                  Breaks even: {beDays !== null ? fmtDays(beDays) : 'never (D ≤ 0)'}
                </span>
              </div>
              <div className="relative h-2 rounded-full bg-canvas" aria-hidden="true">
                {bePos !== null && (
                  <div
                    className={`absolute inset-y-0 left-0 rounded-full transition-[width] duration-200 ${
                      beWithinHorizon ? 'bg-good' : 'bg-warn'
                    }`}
                    style={{ width: `${bePos}%` }}
                  />
                )}
                <div
                  className="absolute -top-1 -bottom-1 w-0.5 bg-warn"
                  style={{ left: `${thresholdPos}%` }}
                />
                <div
                  className="absolute -top-1 -bottom-1 w-0.5 bg-accent"
                  style={{ left: `${Math.min(100, horizonPos)}%` }}
                />
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[12px] tabular-nums text-ink-2">
                <span>0d</span>
                <span className="text-warn">{effectiveMaxBeDays}d limit</span>
                <span className="text-accent">{horizonDays}d hold</span>
              </div>
            </div>

            <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-[10px] border border-line bg-line lg:grid-cols-4">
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
          <p className="text-[13px] text-ink-2">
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
    <div className="bg-surface p-3.5">
      <dt className="text-[12px] font-medium text-ink-2">{label}</dt>
      <dd className={`mt-1 text-[16px] font-bold tabular-nums ${tone ?? 'text-ink'}`}>{value}</dd>
      {sub && <div className="mt-0.5 text-[11px] tabular-nums text-ink-2">{sub}</div>}
    </div>
  );
}
