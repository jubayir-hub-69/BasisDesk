'use client';

import { useCallback, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { runHistoricalCarryBacktest } from '@/lib/math';
import type { FundingSnapshotRow } from '@/lib/types';
import {
  DASH,
  fmtPct,
  fmtSignedPct,
  fmtSignedUsd,
  fmtUsd,
  fmtUtcDay,
  fmtUtcMinute,
  signTone,
} from './format';
import type { Scenario } from './model';

export interface BacktestPanelProps {
  symbol: string;
  scenario: Scenario;
  history: readonly FundingSnapshotRow[];
}

const VB_W = 920;
const VB_H = 260;
const M = { top: 18, right: 20, bottom: 32, left: 68 };
const PLOT_W = VB_W - M.left - M.right;
const PLOT_H = VB_H - M.top - M.bottom;

function niceStep(range: number, targetTicks: number): number {
  const raw = range / targetTicks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const nice = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return nice * mag;
}

export function BacktestPanel({ symbol, scenario, history }: BacktestPanelProps) {
  const uid = useId().replace(/:/g, '');
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const totalFrictionUsd = scenario.friction?.totalFrictionUsd ?? null;

  const backtest = useMemo(() => {
    if (totalFrictionUsd === null || history.length < 2) return null;
    return runHistoricalCarryBacktest({
      notionalUsd: scenario.sizeUsd,
      leverage: scenario.leverage,
      totalFrictionUsd,
      history,
    });
  }, [history, scenario.leverage, scenario.sizeUsd, totalFrictionUsd]);

  const chart = useMemo(() => {
    if (!backtest || backtest.points.length < 2) return null;
    const pts = backtest.points;
    const t0 = pts[0]!.ts;
    const t1 = pts[pts.length - 1]!.ts;
    const vals = pts.map((p) => p.equityUsd);

    let lo = Math.min(0, ...vals);
    let hi = Math.max(0, ...vals);
    if (hi - lo < 1e-6) {
      hi = lo + 10;
    }
    const step = niceStep(hi - lo, 4);
    lo = Math.floor(lo / step) * step;
    hi = Math.ceil(hi / step) * step;

    const ticks: number[] = [];
    for (let v = lo; v <= hi + step / 2; v += step) {
      ticks.push(Number(v.toFixed(6)));
    }

    const x = (ts: number) => M.left + ((ts - t0) / Math.max(1, t1 - t0)) * PLOT_W;
    const y = (v: number) => M.top + (1 - (v - lo) / (hi - lo)) * PLOT_H;
    const zeroY = y(0);

    const linePath = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.ts).toFixed(2)},${y(p.equityUsd).toFixed(2)}`)
      .join(' ');
    const areaPath = `${linePath} L${x(t1).toFixed(2)},${zeroY.toFixed(2)} L${x(t0).toFixed(2)},${zeroY.toFixed(2)} Z`;

    const dayMs = 86_400_000;
    const firstMidnight = Math.ceil(t0 / dayMs) * dayMs;
    const midnights: number[] = [];
    for (let t = firstMidnight; t <= t1; t += dayMs) midnights.push(t);
    const every = Math.max(1, Math.ceil(midnights.length / 7));
    const xTicks = midnights.filter((_, i) => i % every === 0);

    return { t0, t1, ticks, x, y, zeroY, linePath, areaPath, xTicks };
  }, [backtest]);

  const indexFromClientX = useCallback(
    (clientX: number): number | null => {
      const svg = svgRef.current;
      if (!svg || !chart || !backtest || backtest.points.length === 0) return null;
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0) return null;
      const vbX = ((clientX - rect.left) / rect.width) * VB_W;
      const frac = Math.min(1, Math.max(0, (vbX - M.left) / PLOT_W));
      const targetTs = chart.t0 + frac * (chart.t1 - chart.t0);
      const pts = backtest.points;
      let lo = 0;
      let hi = pts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (pts[mid]!.ts < targetTs) lo = mid + 1;
        else hi = mid;
      }
      if (lo > 0 && Math.abs(pts[lo - 1]!.ts - targetTs) <= Math.abs(pts[lo]!.ts - targetTs)) {
        return lo - 1;
      }
      return lo;
    },
    [backtest, chart],
  );

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    setActiveIdx(indexFromClientX(event.clientX));
  };

  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    const len = backtest?.points.length ?? 0;
    if (len === 0) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const delta = event.key === 'ArrowLeft' ? -1 : 1;
      setActiveIdx((cur) => Math.min(len - 1, Math.max(0, (cur ?? len - 1) + delta)));
    } else if (event.key === 'Escape') {
      setActiveIdx(null);
    }
  };

  const active =
    chart && backtest && activeIdx !== null ? (backtest.points[activeIdx] ?? null) : null;
  const activeX = chart && active ? chart.x(active.ts) : 0;
  const activeY = chart && active ? chart.y(active.equityUsd) : 0;
  const tooltipLeftPct = (activeX / VB_W) * 100;
  const tooltipFlip = tooltipLeftPct > 62;

  return (
    <section
      aria-labelledby={`${uid}-title`}
      className="overflow-hidden rounded-[14px] border border-line bg-surface"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-4 sm:px-6 sm:py-5">
        <div>
          <h2 id={`${uid}-title`} className="text-[18px] font-bold text-ink">
            30-day historical carry backtest
          </h2>
          <p className="mt-1 text-[13px] text-ink-2">
            Hour-by-hour simulation of entering {fmtUsd(scenario.sizeUsd, 0)} {symbol} spot +{' '}
            {scenario.leverage}x short perp 30 days ago using real settled Hyperliquid prints minus
            live round-trip trading costs.
          </p>
        </div>
        <span className="text-[12px] font-medium text-ink-2">
          Computed by BasisDesk · not CoinGecko
        </span>
      </header>

      {!backtest || !chart ? (
        <div className="p-4 sm:p-6">
          <p className="m-0 rounded-[10px] border border-dashed border-line bg-canvas px-4 py-5 text-center text-[13px] text-ink-2">
            {totalFrictionUsd === null
              ? 'Live Jupiter buy and sell quotes are required to simulate net carry backtest after trading friction.'
              : `Insufficient historical Hyperliquid funding prints stored for ${symbol} yet.`}
          </p>
        </div>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-px border-b border-line bg-line sm:grid-cols-3 lg:grid-cols-5">
            <Kpi
              label={`Net ${backtest.daysSimulated.toFixed(0)}d PnL`}
              value={fmtSignedUsd(backtest.netPnlUsd)}
              tone={signTone(backtest.netPnlUsd)}
              sub={`Gross ${fmtSignedUsd(backtest.grossFundingUsd)} − ${fmtUsd(backtest.totalFrictionUsd)}`}
            />
            <Kpi
              label="Realized RoC"
              value={fmtSignedPct(backtest.returnOnCapital * 100, 2)}
              tone={signTone(backtest.returnOnCapital)}
              sub={`${fmtSignedPct(backtest.annualizedRoc * 100, 1)} ann.`}
            />
            <Kpi
              label="Max drawdown"
              value={fmtSignedUsd(backtest.maxDrawdownUsd)}
              tone={backtest.maxDrawdownUsd < -1 ? 'text-warn' : 'text-ink'}
              sub={`${backtest.maxDrawdownPct.toFixed(2)}% of capital`}
            />
            <Kpi
              label="Positive funding hrs"
              value={fmtPct(backtest.positiveHourWinRatePct, 1)}
              tone={backtest.positiveHourWinRatePct >= 50 ? 'text-good' : 'text-warn'}
              sub={`${backtest.positiveHours} / ${backtest.hoursSimulated} hrs`}
            />
            <Kpi
              label="Breakeven / squeeze hrs"
              value={
                backtest.historicalBreakevenHours !== null
                  ? `${(backtest.historicalBreakevenHours / 24).toFixed(1)}d`
                  : 'Never'
              }
              sub={`${backtest.squeezeHoursCount} hrs > p95`}
              className="col-span-2 sm:col-span-1"
            />
          </dl>

          <div className="p-4 sm:p-6">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-ink-2">
              <div className="flex flex-wrap items-center gap-4">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-4 rounded bg-good" aria-hidden="true" /> Net PnL
                  above $0
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-4 rounded bg-warn" aria-hidden="true" /> Below $0
                  (unrecovered friction / negative funding)
                </span>
              </div>
              <span className="tabular-nums">
                {backtest.hoursSimulated} settled hourly prints · Capital{' '}
                {fmtUsd(backtest.capitalRequiredUsd, 0)}
              </span>
            </div>

            <div className="relative w-full" style={{ aspectRatio: `${VB_W} / ${VB_H}` }}>
              <svg
                ref={svgRef}
                viewBox={`0 0 ${VB_W} ${VB_H}`}
                className="absolute inset-0 h-full w-full touch-pan-y select-none outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                role="img"
                aria-label={`${symbol} 30-day historical carry equity curve over ${backtest.hoursSimulated} hourly prints`}
                tabIndex={0}
                onPointerMove={onPointerMove}
                onPointerDown={onPointerMove}
                onPointerLeave={() => setActiveIdx(null)}
                onBlur={() => setActiveIdx(null)}
                onKeyDown={onKeyDown}
              >
                <defs>
                  <clipPath id={`${uid}-eq-pos`}>
                    <rect
                      x={M.left}
                      y={M.top}
                      width={PLOT_W}
                      height={Math.max(0, chart.zeroY - M.top)}
                    />
                  </clipPath>
                  <clipPath id={`${uid}-eq-neg`}>
                    <rect
                      x={M.left}
                      y={chart.zeroY}
                      width={PLOT_W}
                      height={Math.max(0, M.top + PLOT_H - chart.zeroY)}
                    />
                  </clipPath>
                </defs>

                {chart.ticks.map((tick) => {
                  const ty = chart.y(tick);
                  const isZero = Math.abs(tick) < 1e-6;
                  return (
                    <g key={tick}>
                      <line
                        x1={M.left}
                        x2={M.left + PLOT_W}
                        y1={ty}
                        y2={ty}
                        stroke={isZero ? 'var(--border-btn)' : 'var(--border)'}
                        strokeWidth={isZero ? 1.25 : 1}
                      />
                      <text
                        x={M.left - 10}
                        y={ty + 3.5}
                        textAnchor="end"
                        fill="var(--muted)"
                        fontSize="11"
                      >
                        {tick >= 0 ? `$${tick.toFixed(0)}` : `-$${Math.abs(tick).toFixed(0)}`}
                      </text>
                    </g>
                  );
                })}

                {chart.xTicks.map((t) => (
                  <g key={t}>
                    <line
                      x1={chart.x(t)}
                      x2={chart.x(t)}
                      y1={M.top + PLOT_H}
                      y2={M.top + PLOT_H + 5}
                      stroke="var(--border-btn)"
                    />
                    <text
                      x={chart.x(t)}
                      y={M.top + PLOT_H + 20}
                      textAnchor="middle"
                      fill="var(--muted)"
                      fontSize="11"
                    >
                      {fmtUtcDay(t)}
                    </text>
                  </g>
                ))}

                <path
                  d={chart.areaPath}
                  fill="var(--good)"
                  fillOpacity="0.14"
                  clipPath={`url(#${uid}-eq-pos)`}
                />
                <path
                  d={chart.areaPath}
                  fill="var(--warn)"
                  fillOpacity="0.14"
                  clipPath={`url(#${uid}-eq-neg)`}
                />
                <path
                  d={chart.linePath}
                  fill="none"
                  stroke="var(--good)"
                  strokeWidth="1.75"
                  clipPath={`url(#${uid}-eq-pos)`}
                  vectorEffect="non-scaling-stroke"
                />
                <path
                  d={chart.linePath}
                  fill="none"
                  stroke="var(--warn)"
                  strokeWidth="1.75"
                  clipPath={`url(#${uid}-eq-neg)`}
                  vectorEffect="non-scaling-stroke"
                />

                {active ? (
                  <g pointerEvents="none">
                    <line
                      x1={activeX}
                      x2={activeX}
                      y1={M.top}
                      y2={M.top + PLOT_H}
                      stroke="var(--accent)"
                      strokeOpacity="0.55"
                      strokeWidth="1"
                    />
                    <circle
                      cx={activeX}
                      cy={activeY}
                      r="4"
                      fill="var(--bg)"
                      stroke="var(--accent)"
                      strokeWidth="2"
                    />
                  </g>
                ) : null}
              </svg>

              {active ? (
                <div
                  className="pointer-events-none absolute top-2 z-10 w-60 rounded-[10px] border border-line-strong bg-canvas p-3 text-[12.5px]"
                  style={{
                    left: `${tooltipLeftPct}%`,
                    transform: `translateX(${tooltipFlip ? 'calc(-100% - 12px)' : '12px'})`,
                  }}
                  role="status"
                >
                  <div className="font-semibold tabular-nums text-ink">
                    {fmtUtcMinute(active.ts)}
                  </div>
                  <div className="mt-1.5 flex justify-between gap-2">
                    <span className="text-ink-2">Net PnL if closed</span>
                    <span className={`font-semibold tabular-nums ${signTone(active.equityUsd)}`}>
                      {fmtSignedUsd(active.equityUsd)}
                    </span>
                  </div>
                  <div className="mt-1 flex justify-between gap-2">
                    <span className="text-ink-2">Cum. funding</span>
                    <span className="tabular-nums text-ink">
                      {fmtSignedUsd(active.cumulativeFundingUsd)}
                    </span>
                  </div>
                  <div className="mt-1 flex justify-between gap-2">
                    <span className="text-ink-2">Drawdown</span>
                    <span className="tabular-nums text-warn">
                      {fmtSignedUsd(active.drawdownUsd)}
                    </span>
                  </div>
                </div>
              ) : null}
            </div>

            <p className="mt-3 text-[12px] leading-relaxed text-ink-2">{backtest.disclaimer}</p>
          </div>
        </>
      )}
    </section>
  );
}

function Kpi({
  label,
  value,
  sub,
  tone,
  className = '',
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: string;
  className?: string;
}) {
  return (
    <div className={`bg-surface px-4 py-3.5 sm:py-4 ${className}`}>
      <dt className="text-[12px] font-medium text-ink-2">{label}</dt>
      <dd className={`mt-1 text-[19px] font-bold tabular-nums ${tone ?? 'text-ink'}`}>
        {value || DASH}
      </dd>
      {sub ? <div className="mt-0.5 text-[11.5px] tabular-nums text-ink-2">{sub}</div> : null}
    </div>
  );
}
