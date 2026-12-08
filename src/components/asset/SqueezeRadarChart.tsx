'use client';

import { useCallback, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import {
  computeFundingApr,
  computeTrailingAverageHourlyRate,
  DEFAULT_FUNDING_PERCENTILE_THRESHOLD,
  DEFAULT_OI_CHANGE_24H_THRESHOLD_PCT,
} from '@/lib/math';
import type { FundingSnapshotRow } from '@/lib/types';
import {
  DASH,
  fmtHourlyRate,
  fmtPct,
  fmtSignedPct,
  fmtUsdCompact,
  fmtUtcDay,
  fmtUtcMinute,
  isNum,
} from './format';

interface SqueezeRadarChartProps {
  symbol: string;
  history: readonly FundingSnapshotRow[];
  fundingPercentile30d: number | null;
  oiChange24hPct: number | null;
  oiChange1hPct: number | null;
  openInterestUsd: number | null;
  /** Identifies whether `openInterestUsd` came from Hyperliquid single-venue OI or CoinGecko aggregate fallback. */
  openInterestSource?: 'hyperliquid' | 'coingecko';
  /** Canonical 7-day trailing APR (decimal fraction) from matrix snapshot for exact header/table parity. */
  trailing7dApr?: number | null;
  /** Canonical 7-day trailing sample count (e.g. 168 hourly prints) from matrix snapshot. */
  trailing7dSampleCount?: number | null;
}

const VB_W = 920;
const VB_H = 320;
const M = { top: 18, right: 20, bottom: 32, left: 62 };
const PLOT_W = VB_W - M.left - M.right;
const PLOT_H = VB_H - M.top - M.bottom;

interface ChartPoint {
  ts: number;
  hourlyRate: number;
  aprPct: number;
}

/** Linear-interpolated empirical percentile of an ascending-sorted array. */
function percentileOf(sortedAsc: readonly number[], p: number): number | null {
  if (sortedAsc.length === 0) return null;
  const idx = (p / 100) * (sortedAsc.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (idx - lo);
}

function niceStep(range: number, targetTicks: number): number {
  const raw = range / targetTicks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const nice = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return nice * mag;
}

function fmtTick(value: number): string {
  const abs = Math.abs(value);
  const digits = abs >= 10 ? 0 : abs >= 1 ? 1 : 2;
  return `${value.toFixed(digits)}%`;
}

export function SqueezeRadarChart({
  symbol,
  history,
  fundingPercentile30d,
  oiChange24hPct,
  oiChange1hPct,
  openInterestUsd,
  openInterestSource = 'hyperliquid',
  trailing7dApr = null,
  trailing7dSampleCount = null,
}: SqueezeRadarChartProps) {
  const uid = useId().replace(/:/g, '');
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const points = useMemo<ChartPoint[]>(() => {
    return [...history]
      .filter((row) => isNum(row.ts) && isNum(row.hourlyRate))
      .sort((a, b) => a.ts - b.ts)
      .map((row) => ({
        ts: row.ts,
        hourlyRate: row.hourlyRate,
        aprPct: computeFundingApr(row.hourlyRate) * 100,
      }));
  }, [history]);

  const model = useMemo(() => {
    if (points.length < 2) return null;

    const t0 = points[0].ts;
    const t1 = points[points.length - 1].ts;
    const aprs = points.map((p) => p.aprPct);
    const sorted = [...aprs].sort((a, b) => a - b);
    const p95 = percentileOf(sorted, DEFAULT_FUNDING_PERCENTILE_THRESHOLD);

    // Strict 168-print 7d window (ts > t1 - 168h) avoids off-by-one 169th boundary print,
    // and prefers canonical matrix 7d average when passed so header, table, and chart match identically.
    const strict7dPoints = points.filter((p) => p.ts > t1 - 168 * 3_600_000 && p.ts <= t1);
    const localTrailing = computeTrailingAverageHourlyRate(strict7dPoints, 168, t1);
    const trailingAprPct = isNum(trailing7dApr)
      ? trailing7dApr * 100
      : localTrailing.averageApr !== null
        ? localTrailing.averageApr * 100
        : null;
    const trailingCount =
      isNum(trailing7dSampleCount) && trailing7dSampleCount > 0
        ? trailing7dSampleCount
        : localTrailing.count;

    let lo = Math.min(0, ...aprs);
    let hi = Math.max(0, ...aprs);
    if (hi - lo < 1e-9) {
      hi = lo + 1;
    }
    const step = niceStep(hi - lo, 5);
    lo = Math.floor(lo / step) * step;
    hi = Math.ceil(hi / step) * step;

    const ticks: number[] = [];
    for (let v = lo; v <= hi + step / 2; v += step) {
      ticks.push(Number(v.toFixed(10)));
    }

    const x = (ts: number) => M.left + ((ts - t0) / Math.max(1, t1 - t0)) * PLOT_W;
    const y = (v: number) => M.top + (1 - (v - lo) / (hi - lo)) * PLOT_H;

    const zeroY = y(0);
    const linePath = points
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.ts).toFixed(2)},${y(p.aprPct).toFixed(2)}`)
      .join(' ');
    const areaPath = `${linePath} L${x(t1).toFixed(2)},${zeroY.toFixed(2)} L${x(t0).toFixed(2)},${zeroY.toFixed(2)} Z`;

    const dayMs = 86_400_000;
    const firstMidnight = Math.ceil(t0 / dayMs) * dayMs;
    const midnights: number[] = [];
    for (let t = firstMidnight; t <= t1; t += dayMs) midnights.push(t);
    const every = Math.max(1, Math.ceil(midnights.length / 7));
    const xTicks = midnights.filter((_, i) => i % every === 0);

    return {
      t0,
      t1,
      p95,
      trailingAprPct,
      trailingCount,
      ticks,
      x,
      y,
      zeroY,
      linePath,
      areaPath,
      xTicks,
      lo,
      hi,
      p95Y: p95 !== null ? y(p95) : null,
      trailingY: trailingAprPct !== null ? y(trailingAprPct) : null,
    };
  }, [points, trailing7dApr, trailing7dSampleCount]);

  const indexFromClientX = useCallback(
    (clientX: number): number | null => {
      const svg = svgRef.current;
      if (!svg || !model || points.length === 0) return null;
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0) return null;
      const vbX = ((clientX - rect.left) / rect.width) * VB_W;
      const frac = Math.min(1, Math.max(0, (vbX - M.left) / PLOT_W));
      const targetTs = model.t0 + frac * (model.t1 - model.t0);
      let lo = 0;
      let hi = points.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (points[mid].ts < targetTs) lo = mid + 1;
        else hi = mid;
      }
      if (lo > 0 && Math.abs(points[lo - 1].ts - targetTs) <= Math.abs(points[lo].ts - targetTs)) {
        return lo - 1;
      }
      return lo;
    },
    [model, points],
  );

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    setActiveIdx(indexFromClientX(event.clientX));
  };

  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (points.length === 0) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const delta = event.key === 'ArrowLeft' ? -1 : 1;
      setActiveIdx((cur) => {
        const base = cur ?? points.length - 1;
        return Math.min(points.length - 1, Math.max(0, base + delta));
      });
    } else if (event.key === 'Escape') {
      setActiveIdx(null);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveIdx(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveIdx(points.length - 1);
    }
  };

  const active = model && activeIdx !== null ? points[activeIdx] : null;
  const activeX = model && active ? model.x(active.ts) : 0;
  const activeY = model && active ? model.y(active.aprPct) : 0;
  const tooltipLeftPct = (activeX / VB_W) * 100;
  const tooltipFlip = tooltipLeftPct > 62;

  const pctValue = isNum(fundingPercentile30d)
    ? Math.min(100, Math.max(0, fundingPercentile30d))
    : null;
  const pctDanger = pctValue !== null && pctValue > DEFAULT_FUNDING_PERCENTILE_THRESHOLD;
  const oi24Danger = isNum(oiChange24hPct) && oiChange24hPct > DEFAULT_OI_CHANGE_24H_THRESHOLD_PCT;

  const oiTone = (v: number | null, danger: boolean) =>
    !isNum(v)
      ? 'text-[#9aa7b6]'
      : danger || v > 0
        ? 'text-[#fbbf24]'
        : v < 0
          ? 'text-[#34d399]'
          : 'text-[#e8edf3]';

  return (
    <section
      aria-labelledby={`${uid}-title`}
      className="overflow-hidden rounded-[14px] border border-[#1f2733] bg-[#121821]"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[#1f2733] px-6 py-5">
        <div>
          <h2 id={`${uid}-title`} className="text-[18px] font-bold text-[#e8edf3]">
            Squeeze radar &amp; 30-day funding history
          </h2>
          <p className="mt-1 text-[13px] text-[#9aa7b6]">
            Hyperliquid {symbol} funding over the last 30 days — every hourly print stored in Turso.
          </p>
        </div>
        <span className="text-[13px] font-medium tabular-nums text-[#9aa7b6]">
          {points.length.toLocaleString('en-US')} hourly prints
        </span>
      </header>

      {/* KPI strip */}
      <dl className="grid grid-cols-1 gap-px bg-[#1f2733] sm:grid-cols-2 lg:grid-cols-4">
        <div className="bg-[#121821] p-5 lg:col-span-1">
          <dt className="text-[13px] font-medium text-[#9aa7b6]">
            30-day funding percentile
          </dt>
          <dd className="mt-2">
            <div className="flex items-baseline gap-2">
              <span
                className={`text-[22px] font-bold tabular-nums ${
                  pctValue === null
                    ? 'text-[#9aa7b6]'
                    : pctDanger
                      ? 'text-[#fbbf24]'
                      : 'text-[#e8edf3]'
                }`}
              >
                {pctValue === null ? DASH : `${pctValue.toFixed(1)}th`}
              </span>
              {pctDanger && (
                <span className="rounded-full bg-[#241d0c] px-2 py-0.5 text-[11px] font-semibold text-[#fcd679]">
                  &gt; 95th
                </span>
              )}
            </div>
            <div
              className="relative mt-3 h-2 rounded-full bg-[#0b0f14]"
              role="meter"
              aria-label="30-day funding percentile"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pctValue ?? undefined}
            >
              {pctValue !== null && (
                <div
                  className={`absolute inset-y-0 left-0 rounded-full transition-[width] duration-200 ${
                    pctDanger || pctValue > 80 ? 'bg-[#fbbf24]' : 'bg-[#34d399]'
                  }`}
                  style={{ width: `${pctValue}%` }}
                />
              )}
              <div
                className="absolute -top-1 bottom-[-4px] w-0.5 bg-[#fbbf24]"
                style={{ left: `${DEFAULT_FUNDING_PERCENTILE_THRESHOLD}%` }}
                aria-hidden="true"
              />
            </div>
            <div className="mt-1.5 flex justify-between text-[11px] tabular-nums text-[#9aa7b6]">
              <span>0</span>
              <span className="text-[#fbbf24]">p95 limit</span>
              <span>100</span>
            </div>
          </dd>
        </div>

        <div className="bg-[#121821] p-5">
          <dt className="text-[13px] font-medium text-[#9aa7b6]">
            24h open interest change (cross-exchange)
          </dt>
          <dd className={`mt-2 text-[22px] font-bold tabular-nums ${oiTone(oiChange24hPct, oi24Danger)}`}>
            {fmtSignedPct(oiChange24hPct, 2)}
          </dd>
          <p className="mt-1 text-[12px] text-[#9aa7b6]">
            CoinGecko /derivatives/underlyings · squeeze flag &gt; +{DEFAULT_OI_CHANGE_24H_THRESHOLD_PCT}%
          </p>
        </div>

        <div className="bg-[#121821] p-5">
          <dt className="text-[13px] font-medium text-[#9aa7b6]">
            1h open interest change (cross-exchange)
          </dt>
          <dd className={`mt-2 text-[22px] font-bold tabular-nums ${oiTone(oiChange1hPct, false)}`}>
            {fmtSignedPct(oiChange1hPct, 2)}
          </dd>
          <p className="mt-1 text-[12px] text-[#9aa7b6]">
            Aggregate CoinGecko /derivatives/underlyings
          </p>
        </div>

        <div className="bg-[#121821] p-5">
          <dt className="text-[13px] font-medium text-[#9aa7b6]">
            {openInterestSource === 'hyperliquid'
              ? 'Hyperliquid open interest'
              : 'Aggregate open interest'}
          </dt>
          <dd className="mt-2 text-[22px] font-bold tabular-nums text-[#e8edf3]">
            {fmtUsdCompact(openInterestUsd)}
          </dd>
          <p className="mt-1 text-[12px] text-[#9aa7b6]">
            {openInterestSource === 'hyperliquid'
              ? 'Single-venue Hyperliquid perp OI (not cross-exchange)'
              : 'Cross-exchange CoinGecko OI (HL feed unavailable)'}
          </p>
        </div>
      </dl>

      {/* Chart */}
      <div className="p-6">
        <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[13px] text-[#9aa7b6]">
          <span className="inline-flex items-center gap-2">
            <span className="h-0.5 w-4 rounded bg-[#34d399]" aria-hidden="true" /> Annualized APR
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="h-0 w-4 border-t-2 border-dashed border-[#3ea6ff]" aria-hidden="true" /> 7d average
            {model?.trailingAprPct != null && (
              <span className="font-semibold tabular-nums text-[#3ea6ff]">{fmtPct(model.trailingAprPct, 2)}</span>
            )}
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="h-2.5 w-4 rounded-sm bg-[#241d0c] ring-1 ring-[#fbbf24]" aria-hidden="true" /> Above empirical p95
            {model?.p95 != null && (
              <span className="font-semibold tabular-nums text-[#fbbf24]">{fmtPct(model.p95, 2)}</span>
            )}
          </span>
        </div>

        <div className="relative w-full" style={{ aspectRatio: `${VB_W} / ${VB_H}` }}>
          {!model ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center rounded-[10px] border border-dashed border-[#1f2733] bg-[#0b0f14] text-center">
              <p className="text-[15px] font-semibold text-[#e8edf3]">No funding history stored for {symbol} yet</p>
              <p className="mt-1 max-w-sm text-[13px] text-[#9aa7b6]">
                {points.length === 1
                  ? 'Only one hourly print is available — at least two are needed to draw a chart.'
                  : 'The collector has not written Hyperliquid hourly prints to Turso yet. Nothing is estimated or back-filled.'}
              </p>
            </div>
          ) : (
            <>
              <svg
                ref={svgRef}
                viewBox={`0 0 ${VB_W} ${VB_H}`}
                className="absolute inset-0 h-full w-full touch-pan-y select-none outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#3ea6ff]"
                role="img"
                aria-label={`${symbol} Hyperliquid annualized funding APR, ${points.length} hourly prints over 30 days. Use arrow keys to inspect prints.`}
                tabIndex={0}
                onPointerMove={onPointerMove}
                onPointerDown={onPointerMove}
                onPointerLeave={() => setActiveIdx(null)}
                onBlur={() => setActiveIdx(null)}
                onKeyDown={onKeyDown}
              >
                <defs>
                  <clipPath id={`${uid}-pos`}>
                    <rect x={M.left} y={M.top} width={PLOT_W} height={Math.max(0, model.zeroY - M.top)} />
                  </clipPath>
                  <clipPath id={`${uid}-neg`}>
                    <rect x={M.left} y={model.zeroY} width={PLOT_W} height={Math.max(0, M.top + PLOT_H - model.zeroY)} />
                  </clipPath>
                  {model.p95Y !== null && (
                    <clipPath id={`${uid}-hot`}>
                      <rect
                        x={M.left}
                        y={M.top}
                        width={PLOT_W}
                        height={Math.max(0, model.p95Y - M.top)}
                      />
                    </clipPath>
                  )}
                </defs>

                {/* Flat warn p95 band */}
                {model.p95Y !== null && (
                  <rect
                    x={M.left}
                    y={M.top}
                    width={PLOT_W}
                    height={Math.max(0, model.p95Y - M.top)}
                    fill="#fbbf24"
                    fillOpacity="0.08"
                  />
                )}

                {/* Horizontal grid + Y labels */}
                {model.ticks.map((tick) => {
                  const ty = model.y(tick);
                  const isZero = Math.abs(tick) < 1e-9;
                  return (
                    <g key={tick}>
                      <line
                        x1={M.left}
                        x2={M.left + PLOT_W}
                        y1={ty}
                        y2={ty}
                        stroke="#1f2733"
                        strokeOpacity={isZero ? 0 : 1}
                      />
                      <text
                        x={M.left - 10}
                        y={ty + 3.5}
                        textAnchor="end"
                        fill="#9aa7b6"
                        fontSize="11"
                      >
                        {fmtTick(tick)}
                      </text>
                    </g>
                  );
                })}

                {/* X ticks */}
                {model.xTicks.map((t) => (
                  <g key={t}>
                    <line
                      x1={model.x(t)}
                      x2={model.x(t)}
                      y1={M.top + PLOT_H}
                      y2={M.top + PLOT_H + 5}
                      stroke="#2a3647"
                    />
                    <text
                      x={model.x(t)}
                      y={M.top + PLOT_H + 20}
                      textAnchor="middle"
                      fill="#9aa7b6"
                      fontSize="11"
                    >
                      {fmtUtcDay(t)}
                    </text>
                  </g>
                ))}

                {/* Flat area fills (split cleanly at zero baseline, no gradients) */}
                <path d={model.areaPath} fill="#34d399" fillOpacity="0.12" clipPath={`url(#${uid}-pos)`} />
                <path d={model.areaPath} fill="#fbbf24" fillOpacity="0.12" clipPath={`url(#${uid}-neg)`} />

                {/* p95 threshold */}
                {model.p95Y !== null && (
                  <g>
                    <line
                      x1={M.left}
                      x2={M.left + PLOT_W}
                      y1={model.p95Y}
                      y2={model.p95Y}
                      stroke="#fbbf24"
                      strokeOpacity="0.7"
                      strokeWidth="1"
                      strokeDasharray="2 4"
                    />
                    <text
                      x={M.left + PLOT_W - 4}
                      y={model.p95Y - 5}
                      textAnchor="end"
                      fill="#fcd679"
                      fontSize="11"
                    >
                      p95
                    </text>
                  </g>
                )}

                {/* Zero baseline */}
                <line
                  x1={M.left}
                  x2={M.left + PLOT_W}
                  y1={model.zeroY}
                  y2={model.zeroY}
                  stroke="#2a3647"
                  strokeWidth="1.2"
                />

                {/* 7d trailing average */}
                {model.trailingY !== null && (
                  <line
                    x1={M.left}
                    x2={M.left + PLOT_W}
                    y1={model.trailingY}
                    y2={model.trailingY}
                    stroke="#3ea6ff"
                    strokeOpacity="0.9"
                    strokeWidth="1.25"
                    strokeDasharray="5 4"
                  />
                )}

                {/* Funding line */}
                <path
                  d={model.linePath}
                  fill="none"
                  stroke="#34d399"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
                {model.p95Y !== null && (
                  <path
                    d={model.linePath}
                    fill="none"
                    stroke="#fbbf24"
                    strokeWidth="1.75"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    clipPath={`url(#${uid}-hot)`}
                    vectorEffect="non-scaling-stroke"
                  />
                )}

                {/* Crosshair */}
                {active && (
                  <g pointerEvents="none">
                    <line
                      x1={activeX}
                      x2={activeX}
                      y1={M.top}
                      y2={M.top + PLOT_H}
                      stroke="#3ea6ff"
                      strokeOpacity="0.55"
                      strokeWidth="1"
                    />
                    <circle cx={activeX} cy={activeY} r="4" fill="#0b0f14" stroke="#3ea6ff" strokeWidth="2" />
                  </g>
                )}
              </svg>

              {active && (
                <div
                  className="pointer-events-none absolute top-2 z-10 w-60 rounded-[10px] border border-[#2a3647] bg-[#0b0f14] p-3.5 text-[13px]"
                  style={{
                    left: `${tooltipLeftPct}%`,
                    transform: `translateX(${tooltipFlip ? 'calc(-100% - 12px)' : '12px'})`,
                  }}
                  role="status"
                >
                  <div className="font-semibold tabular-nums text-[#e8edf3]">{fmtUtcMinute(active.ts)}</div>
                  <div className="mt-2 flex items-baseline justify-between gap-3">
                    <span className="text-[#9aa7b6]">Hourly rate</span>
                    <span className="font-medium tabular-nums text-[#e8edf3]">{fmtHourlyRate(active.hourlyRate)}</span>
                  </div>
                  <div className="mt-1 flex items-baseline justify-between gap-3">
                    <span className="text-[#9aa7b6]">Annualized APR</span>
                    <span
                      className={`font-semibold tabular-nums ${
                        active.aprPct > 0
                          ? 'text-[#34d399]'
                          : active.aprPct < 0
                            ? 'text-[#fbbf24]'
                            : 'text-[#e8edf3]'
                      }`}
                    >
                      {fmtSignedPct(active.aprPct, 2)}
                    </span>
                  </div>
                  {model.p95 !== null && active.aprPct > model.p95 && (
                    <div className="mt-2 rounded bg-[#241d0c] px-2 py-0.5 text-[11px] font-semibold text-[#fcd679]">
                      Above empirical p95
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <p className="mt-3 text-[12px] leading-relaxed text-[#9aa7b6]">
          APR = hourly rate × 24 × 365. Positive funding is received by the short. Dashed blue is the mean of the
          last {model ? model.trailingCount : 0} hourly prints (7d window). The amber band marks prints above the
          empirical 95th percentile of this 30-day window.
        </p>
      </div>
    </section>
  );
}
