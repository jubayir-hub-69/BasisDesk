import type { ReactNode } from 'react';
import { HYPERLIQUID_TAKER_FEE } from '@/lib/math';
import {
  DASH,
  fmtBps,
  fmtDays,
  fmtPct,
  fmtPctFromFraction,
  fmtPrice,
  fmtQty,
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
      <div className="px-5 py-4">
        <div className="text-sm font-medium text-ink">{label}</div>
        <p className="mt-1 text-xs text-amber-300/90">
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
    <div className="px-5 py-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-ink">{title}</span>
            {badge && (
              <span className="rounded border border-white/[0.09] bg-white/[0.03] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-ink-3">
                {badge}
              </span>
            )}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="font-mono text-sm font-semibold tabular-nums text-ink">{fmtUsd(usd)}</div>
          <div className="font-mono text-[10px] tabular-nums text-ink-3">{fmtPct(share * 100, 1)} of friction</div>
        </div>
      </div>
      <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-white/[0.05]">
        <div
          className={`h-full rounded-full transition-[width] duration-200 ease-out ${barTone}`}
          style={{ width: `${Math.min(100, Math.max(0, share * 100))}%` }}
        />
      </div>
      <div className="mt-3 text-xs text-ink-2">{children}</div>
    </div>
  );
}

function KV({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <span className="text-ink-3">{k}</span>
      <span className="font-mono tabular-nums text-ink-2">{children}</span>
    </div>
  );
}

function SpotLegBody({ leg }: { leg: SpotLegDetail }) {
  return (
    <div className="space-y-0.5">
      <KV k="Quote">
        {fmtQty(leg.inQty)} {leg.inUnit} → {fmtQty(leg.outQty)} {leg.outUnit}
      </KV>
      <KV k="Router">{leg.router ?? DASH}</KV>
      <KV k="CoinGecko mid">{fmtPrice(leg.midPrice)}</KV>
      <KV k="Cost vs mid">{fmtBps(leg.costBps)}</KV>
      <KV k="Jupiter feeBps">
        {isNum(leg.feeBps) ? fmtBps(leg.feeBps, 1) : DASH}
      </KV>
      <p className="pt-1 text-[11px] text-ink-3">
        feeBps is already inside the quote — not double-counted.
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
        { key: 'buy', label: 'Jupiter buy', usd: buyLeg?.costUsd ?? 0, tone: 'bg-sky-400/80' },
        { key: 'sell', label: 'Jupiter sell', usd: sellLeg?.costUsd ?? 0, tone: 'bg-sky-300/50' },
        { key: 'perp', label: 'Hyperliquid perp', usd: friction.perpTotalUsd, tone: 'bg-violet-400/70' },
        { key: 'fixed', label: 'Fixed / bridging', usd: friction.fixedCostUsd, tone: 'bg-slate-400/60' },
      ]
    : [];

  const primary = carry?.trailing7d ?? null;
  const current = carry?.current ?? null;
  const beDays = primary?.breakevenDays ?? null;
  const timelineMax = Math.max(horizonDays, 14, beDays !== null ? beDays * 1.08 : 0);
  const bePos = beDays !== null ? Math.min(100, (beDays / timelineMax) * 100) : null;
  const horizonPos = (horizonDays / timelineMax) * 100;
  const thresholdPos = (14 / timelineMax) * 100;
  const beWithinHorizon = beDays !== null && beDays <= horizonDays;

  return (
    <section
      aria-labelledby="waterfall-title"
      className="bd-card overflow-hidden"
    >
      <header className="flex items-start justify-between gap-4 border-b border-white/[0.07] px-5 py-4">
        <div className="min-w-0 flex-1">
          <h2 id="waterfall-title" className="text-sm font-semibold tracking-wide text-ink">
            Net-Cost Waterfall
          </h2>
          <p className="mt-0.5 text-xs text-ink-3">
            Round-trip friction for {fmtUsd(sizeUsd, 0)} notional, from stored Jupiter quotes and Hyperliquid fees.
          </p>
        </div>
        <div className="shrink-0 text-right">
          <div className="bd-eyebrow whitespace-nowrap">Total friction F</div>
          <div className="mt-1 whitespace-nowrap font-mono text-lg font-semibold leading-none tabular-nums text-ink">
            {friction ? fmtUsd(friction.totalFrictionUsd) : DASH}
            {friction && (
              <span className="ml-2 text-xs font-normal text-ink-3">{fmtBps(friction.totalFrictionBps, 1)}</span>
            )}
          </div>
        </div>
      </header>

      {/* Proportional friction bar */}
      <div className="border-b border-white/[0.07] px-5 py-4">
        {friction && total > 0 ? (
          <>
            <div
              className="flex h-2.5 w-full gap-px overflow-hidden rounded-full bg-white/[0.04]"
              role="img"
              aria-label="Proportional friction by component"
            >
              {segments.map((s) => (
                <div
                  key={s.key}
                  className={`h-full transition-[flex-grow] duration-200 ease-out ${s.tone}`}
                  style={{ flexGrow: Math.max(0, s.usd) / denom, flexBasis: 0 }}
                  title={`${s.label}: ${fmtUsd(s.usd)}`}
                />
              ))}
            </div>
            <div className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-ink-2">
              {segments.map((s) => (
                <span key={s.key} className="inline-flex items-center gap-1.5">
                  <span className={`h-2 w-2 rounded-sm ${s.tone}`} aria-hidden="true" />
                  {s.label}
                  <span className="font-mono tabular-nums text-ink-3">{fmtUsd(s.usd)}</span>
                </span>
              ))}
            </div>
          </>
        ) : (
          <p className="text-xs text-amber-300/90">
            Friction cannot be computed: a Jupiter buy and sell quote are both required for this size. Nothing is
            estimated in their place.
          </p>
        )}
      </div>

      <div className="divide-y divide-white/[0.06]">
        {buyLeg ? (
          <CostLine
            title="Jupiter Spot Buy Leg"
            badge="USDC → token"
            usd={buyLeg.costUsd}
            share={Math.max(0, buyLeg.costUsd) / denom}
            barTone="bg-sky-400/80"
          >
            <SpotLegBody leg={buyLeg} />
          </CostLine>
        ) : (
          <LegDetailRow leg={null} label="Jupiter Spot Buy Leg" />
        )}

        {sellLeg ? (
          <CostLine
            title="Jupiter Spot Sell Leg"
            badge="token → USDC"
            usd={sellLeg.costUsd}
            share={Math.max(0, sellLeg.costUsd) / denom}
            barTone="bg-sky-300/50"
          >
            <SpotLegBody leg={sellLeg} />
          </CostLine>
        ) : (
          <LegDetailRow leg={null} label="Jupiter Spot Sell Leg" />
        )}

        {friction && (
          <CostLine
            title="Hyperliquid Perp Leg"
            badge="entry + exit"
            usd={friction.perpTotalUsd}
            share={Math.max(0, friction.perpTotalUsd) / denom}
            barTone="bg-violet-400/70"
          >
            <div className="space-y-0.5">
              <KV k={`Taker fee ${fmtPctFromFraction(friction.perpFeeRate ?? HYPERLIQUID_TAKER_FEE, 3)} × 2`}>
                {fmtUsd(friction.perpFeeUsd)}
              </KV>
              <KV k={`Slippage ${scenario.perpSlippageBps !== null ? fmtBps(scenario.perpSlippageBps) : ''} × 2`}>
                {fmtUsd(friction.perpSlippageUsd)}
              </KV>
              <div className="flex items-center justify-between pt-1 text-[11px]">
                <span className="text-ink-3">Slippage source</span>
                <span
                  className={`rounded border px-1.5 py-0.5 font-medium ${
                    scenario.perpSlippageSource === 'orderbook'
                      ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-300'
                      : 'border-amber-400/30 bg-amber-400/10 text-amber-300'
                  }`}
                >
                  {scenario.perpSlippageSource === 'orderbook' ? 'L2 Orderbook' : '2 bps assumption'}
                </span>
              </div>
            </div>
          </CostLine>
        )}

        {friction && (
          <CostLine
            title="Fixed / Bridging Cost"
            badge="user input"
            usd={friction.fixedCostUsd}
            share={Math.max(0, friction.fixedCostUsd) / denom}
            barTone="bg-slate-400/60"
          >
            <p className="text-ink-3">
              Entered in the desk controls above (network fees, bridging). Defaults to {fmtUsd(0)}.
            </p>
          </CostLine>
        )}
      </div>

      {/* Breakeven & carry summary */}
      <div className="border-t border-white/[0.07] px-5 py-5">
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="bd-eyebrow">
            Carry Summary · {horizonDays}d horizon
          </h3>
          <span className="text-[11px] text-ink-3">
            Primary metrics use Hyperliquid 7d trailing average funding
          </span>
        </div>

        {primary ? (
          <>
            <div className="mb-5">
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 text-xs">
                <span className="text-ink-2">
                  Friction <span className="font-mono tabular-nums text-ink">{fmtUsd(total)}</span> ÷ daily funding{' '}
                  <span className="font-mono tabular-nums text-ink">{fmtUsd(primary.dailyFundingUsd)}</span>
                </span>
                <span className="font-mono tabular-nums text-ink">
                  t<sub>BE</sub> = {beDays !== null ? fmtDays(beDays) : 'never (D ≤ 0)'}
                </span>
              </div>
              <div className="relative h-2 rounded-full bg-white/[0.05]" aria-hidden="true">
                {bePos !== null && (
                  <div
                    className={`absolute inset-y-0 left-0 rounded-full transition-[width] duration-200 ease-out ${
                      beWithinHorizon ? 'bg-emerald-400/70' : 'bg-amber-400/60'
                    }`}
                    style={{ width: `${bePos}%` }}
                  />
                )}
                <div
                  className="absolute -top-1 -bottom-1 w-px bg-rose-400/60"
                  style={{ left: `${thresholdPos}%` }}
                />
                <div
                  className="absolute -top-1 -bottom-1 w-px bg-slate-300/70"
                  style={{ left: `${Math.min(100, horizonPos)}%` }}
                />
              </div>
              <div className="relative mt-1.5 h-3 font-mono text-[10px] tabular-nums text-ink-3">
                <span className="absolute left-0">0d</span>
                <span className="absolute -translate-x-1/2 text-rose-400/80" style={{ left: `${thresholdPos}%` }}>
                  14d limit
                </span>
                <span
                  className="absolute -translate-x-full text-ink-2"
                  style={{ left: `${Math.min(100, horizonPos)}%` }}
                >
                  H={horizonDays}d
                </span>
              </div>
            </div>

            <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-white/[0.07] bg-white/[0.07] lg:grid-cols-4">
              <Metric label="Daily funding D" value={fmtSignedUsd(primary.dailyFundingUsd)} tone={signTone(primary.dailyFundingUsd)} />
              <Metric label={`Net(${horizonDays}d) = D·H − F`} value={fmtSignedUsd(primary.netCarryUsd)} tone={signTone(primary.netCarryUsd)} />
              <Metric label="Capital K = N + N/L" value={fmtUsd(primary.capitalRequiredUsd)} sub={`${fmtUsd(sizeUsd, 0)} + ${fmtUsd(sizeUsd / leverage, 0)} @ ${leverage}x`} />
              <Metric label={`Return(${horizonDays}d)`} value={`${(primary.returnOnCapital * 100).toFixed(2)}%`} tone={signTone(primary.returnOnCapital)} />
              <Metric label="Annualized ROC" value={`${(primary.annualizedRoc * 100).toFixed(2)}%`} tone={signTone(primary.annualizedRoc)} sub="Return × 365/H" />
              <Metric label="7d avg funding APR" value={`${(primary.fundingApr * 100).toFixed(2)}%`} tone={signTone(primary.fundingApr)} />
              <Metric label="Gross funding D·H" value={fmtSignedUsd(primary.grossCarryUsd)} tone={signTone(primary.grossCarryUsd)} />
              <Metric
                label="At current rate"
                value={current ? fmtSignedUsd(current.netCarryUsd) : DASH}
                tone={current ? signTone(current.netCarryUsd) : undefined}
                sub={current ? `t_BE ${current.breakevenDays !== null ? fmtDays(current.breakevenDays) : 'never'} · net(H)` : undefined}
              />
            </dl>
          </>
        ) : (
          <p className="text-xs text-ink-2">
            {friction
              ? 'No 7-day trailing funding average is available (insufficient stored Hyperliquid prints), so breakeven and carry are not computed.'
              : 'Carry cannot be computed without a complete spot friction estimate.'}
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
    <div className="bg-[#0E1118] p-3.5">
      <dt className="text-[10px] font-medium uppercase tracking-wider text-ink-3">{label}</dt>
      <dd className={`mt-1.5 font-mono text-base font-semibold tabular-nums ${tone ?? 'text-ink'}`}>{value}</dd>
      {sub && <div className="mt-0.5 font-mono text-[10px] tabular-nums text-ink-3">{sub}</div>}
    </div>
  );
}
