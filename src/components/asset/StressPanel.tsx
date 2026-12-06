'use client';

import { useId, useMemo, useState } from 'react';
import {
  computeMarginTopUpUsd,
  computeShortLiquidationPriceRiseFraction,
  computeStressTable,
  resolveMarginTier,
} from '@/lib/math';
import { STANDARD_LEVERAGES, type MarginTier, type StandardSizeUsd } from '@/lib/types';
import { DASH, fmtPct, fmtPctFromFraction, fmtPrice, fmtSignedPct, fmtUsd } from './format';

interface StressPanelProps {
  symbol: string;
  sizeUsd: StandardSizeUsd;
  marginTiers: readonly MarginTier[];
  entryPerp: number | null;
  selectedLeverage: number;
}

export function StressPanel({ symbol, sizeUsd, marginTiers, entryPerp, selectedLeverage }: StressPanelProps) {
  const sliderId = useId();
  const [shockPct, setShockPct] = useState(20);

  const model = useMemo(() => {
    if (marginTiers.length === 0) return null;
    try {
      const tier = resolveMarginTier(sizeUsd, marginTiers);
      const m = tier.maintenanceMarginRate;
      const rows = computeStressTable({
        notionalUsd: sizeUsd,
        maintenanceMarginRate: m,
        leverages: STANDARD_LEVERAGES,
        shocks: [0.2, 0.4],
      });
      return { tier, m, rows };
    } catch {
      return null;
    }
  }, [marginTiers, sizeUsd]);

  if (!model) {
    return (
      <section className="bd-card p-5" aria-labelledby="stress-title">
        <h2 id="stress-title" className="text-sm font-semibold tracking-wide text-ink">
          Liquidation Stress
        </h2>
        <p className="mt-2 text-xs text-ink-2">
          Hyperliquid margin tiers for {symbol} are not available in the latest snapshot, so the maintenance margin rate{' '}
          <span className="font-mono">m</span> cannot be resolved. No value is assumed.
        </p>
      </section>
    );
  }

  const { tier, m, rows } = model;
  const shockFraction = shockPct / 100;

  return (
    <section aria-labelledby="stress-title" className="bd-card overflow-hidden">
      <header className="flex items-start justify-between gap-4 border-b border-white/[0.07] px-5 py-4">
        <div className="min-w-0 flex-1">
          <h2 id="stress-title" className="text-sm font-semibold tracking-wide text-ink">
            Liquidation Stress
          </h2>
          <p className="mt-0.5 text-xs text-ink-3">
            Isolated Hyperliquid short on {fmtUsd(sizeUsd, 0)} notional. Only the perp leg can be liquidated.
          </p>
        </div>
        <div className="shrink-0 text-right">
          <div className="bd-eyebrow whitespace-nowrap">Maintenance margin m</div>
          <div className="mt-1 font-mono text-lg font-semibold leading-none tabular-nums text-ink">
            {fmtPctFromFraction(m, 2)}
          </div>
          <div className="mt-1 whitespace-nowrap font-mono text-[10px] tabular-nums text-ink-3">
            tier ≥ {fmtUsd(tier.lowerBoundUsd, 0)} · max {tier.maxLeverage}x · live HL
          </div>
        </div>
      </header>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[540px] text-left text-xs">
          <thead>
            <tr className="border-b border-white/[0.07] text-[10.5px] uppercase tracking-wider text-ink-3">
              <th scope="col" className="whitespace-nowrap py-3 pl-5 pr-2 font-medium">
                Lev
              </th>
              <th scope="col" className="whitespace-nowrap px-2 py-3 text-right font-medium" title="Isolated perp initial margin (N / L)">
                Margin
              </th>
              <th scope="col" className="whitespace-nowrap px-2 py-3 text-right font-medium" title="Total capital tied up (N + N / L)">
                Capital
              </th>
              <th scope="col" className="whitespace-nowrap px-2 py-3 text-right font-medium" title="Upward price rise that triggers short liquidation">
                Liq Rise
              </th>
              <th scope="col" className="whitespace-nowrap px-2 py-3 text-right font-medium" title="Estimated liquidation price (entryPerp * (1 + x_liq))">
                Liq Price
              </th>
              <th scope="col" className="whitespace-nowrap px-2 py-3 text-right font-medium" title="Margin top-up required to survive +20% rally">
                +20%
              </th>
              <th scope="col" className="whitespace-nowrap py-3 pl-2 pr-5 text-right font-medium" title="Margin top-up required to survive +40% rally">
                +40%
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.05]">
            {rows.map((row) => {
              const isSelected = row.leverage === selectedLeverage;
              const liqPrice = entryPerp !== null ? entryPerp * (1 + row.liquidationPriceRiseFraction) : null;
              const t20 = row.shocks.find((s) => Math.abs(s.shockFraction - 0.2) < 1e-9);
              const t40 = row.shocks.find((s) => Math.abs(s.shockFraction - 0.4) < 1e-9);
              return (
                <tr
                  key={row.leverage}
                  className={`transition-colors duration-150 ${
                    isSelected ? 'bg-[rgba(56,189,248,0.06)]' : 'hover:bg-white/[0.02]'
                  }`}
                >
                  <th
                    scope="row"
                    className="whitespace-nowrap py-3 pl-5 pr-2 font-mono font-semibold tabular-nums text-ink"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      {isSelected && (
                        <span
                          className="h-1.5 w-1.5 rounded-full bg-accent"
                          title="Selected leverage"
                          aria-label="selected"
                        />
                      )}
                      {row.leverage}x
                    </span>
                  </th>
                  <td className="whitespace-nowrap px-2 py-3 text-right font-mono tabular-nums text-ink-2">
                    {fmtUsd(row.initialMarginUsd)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-3 text-right font-mono tabular-nums text-ink-2">
                    {fmtUsd(row.capitalRequiredUsd)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-3 text-right font-mono font-semibold tabular-nums text-amber-300">
                    +{fmtPct(row.liquidationPriceRisePct, 2)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-3 text-right font-mono tabular-nums text-ink-2">
                    {fmtPrice(liqPrice)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-3 text-right font-mono tabular-nums text-ink">
                    {t20 ? fmtUsd(t20.marginTopUpUsd) : DASH}
                  </td>
                  <td className="whitespace-nowrap py-3 pl-2 pr-5 text-right font-mono tabular-nums text-ink">
                    {t40 ? fmtUsd(t40.marginTopUpUsd) : DASH}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Price-shock simulator */}
      <div className="border-t border-white/[0.07] px-5 py-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <label htmlFor={sliderId} className="bd-eyebrow">
            Price-shock simulator
          </label>
          <div className="font-mono text-sm tabular-nums text-ink">
            {symbol} rallies <span className="text-amber-300">{fmtSignedPct(shockPct, 0)}</span>
            {entryPerp !== null && (
              <span className="ml-2 text-ink-3">→ {fmtPrice(entryPerp * (1 + shockFraction))}</span>
            )}
          </div>
        </div>

        <input
          id={sliderId}
          type="range"
          min={0}
          max={60}
          step={1}
          value={shockPct}
          onChange={(e) => setShockPct(Number(e.target.value))}
          aria-valuetext={`Plus ${shockPct} percent price rally`}
          className="mt-3 h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/[0.08] accent-amber-300 transition-colors duration-150 focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-4 focus-visible:outline-white/40"
        />
        <div className="mt-1 flex justify-between font-mono text-[10px] tabular-nums text-ink-3">
          <span>0%</span>
          <span>+20%</span>
          <span>+40%</span>
          <span>+60%</span>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {rows.map((row) => {
            const topUp = computeMarginTopUpUsd(sizeUsd, row.leverage, m, shockFraction);
            const liquidated = shockFraction >= computeShortLiquidationPriceRiseFraction(row.leverage, m);
            const isSelected = row.leverage === selectedLeverage;
            return (
              <div
                key={row.leverage}
                className={`rounded-lg border p-3.5 transition-colors duration-200 ${
                  liquidated ? 'border-rose-400/25 bg-rose-400/[0.05]' : 'border-white/[0.07] bg-white/[0.02]'
                } ${isSelected ? 'ring-1 ring-white/10' : ''}`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-sm font-semibold tabular-nums text-ink">{row.leverage}x</span>
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider ${
                      liquidated
                        ? 'border-rose-400/30 bg-rose-400/10 text-rose-300'
                        : 'border-emerald-400/30 bg-emerald-400/10 text-emerald-300'
                    }`}
                  >
                    {liquidated ? 'Liquidated w/o top-up' : 'Survives'}
                  </span>
                </div>
                <div className="mt-3 text-[11px] uppercase tracking-wider text-ink-3">Top-up needed T(x)</div>
                <div
                  className={`font-mono text-xl font-semibold tabular-nums ${
                    topUp > 0 ? 'text-neg' : 'text-ink'
                  }`}
                >
                  {fmtUsd(topUp)}
                </div>
                <div className="mt-1 font-mono text-[10px] tabular-nums text-ink-3">
                  liquidates at +{fmtPct(row.liquidationPriceRisePct, 2)}
                </div>
              </div>
            );
          })}
        </div>

        <p className="mt-4 text-[11px] leading-relaxed text-ink-3">
          Funding received is ignored in stress estimates (conservative). Only the perp short can be liquidated.
          x<sub>liq</sub> = (1 + 1/L) ÷ (1 + m) − 1 and T(x) = max(0, N·x + m·N·(1 + x) − N/L).
        </p>
      </div>
    </section>
  );
}
