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
      <section className="rounded-[14px] border border-line bg-surface p-4 sm:p-6" aria-labelledby="stress-title">
        <h2 id="stress-title" className="text-[18px] font-bold text-ink">
          Liquidation stress
        </h2>
        <p className="mt-2 text-[13px] text-ink-2">
          Hyperliquid margin tiers for {symbol} are not available in the latest snapshot, so the maintenance margin
          rate cannot be resolved. No value is assumed.
        </p>
      </section>
    );
  }

  const { tier, m, rows } = model;
  const shockFraction = shockPct / 100;

  return (
    <section aria-labelledby="stress-title" className="overflow-hidden rounded-[14px] border border-line bg-surface">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-line px-4 py-4 sm:flex-nowrap sm:px-6 sm:py-5">
        <div className="min-w-0 flex-1">
          <h2 id="stress-title" className="text-[18px] font-bold text-ink">
            Liquidation stress
          </h2>
          <p className="mt-1 text-[13px] text-ink-2">
            Isolated Hyperliquid short on {fmtUsd(sizeUsd, 0)}. Only the short perp leg can be liquidated.
          </p>
        </div>
        <div className="shrink-0 text-left sm:text-right">
          <div className="whitespace-nowrap text-[13px] font-medium text-ink-2">Maintenance margin</div>
          <div className="mt-0.5 text-[22px] font-bold leading-tight tabular-nums text-ink">
            {fmtPctFromFraction(m, 2)}
          </div>
          <div className="whitespace-nowrap text-[12px] tabular-nums text-ink-2">
            tier ≥ {fmtUsd(tier.lowerBoundUsd, 0)} · max {tier.maxLeverage}x
          </div>
        </div>
      </header>

      {/* Mobile stacked leverage cards (0px horizontal scroll) */}
      <div className="divide-y divide-line sm:hidden">
        {rows.map((row) => {
          const isSelected = row.leverage === selectedLeverage;
          const liqPrice =
            entryPerp !== null ? entryPerp * (1 + row.liquidationPriceRiseFraction) : null;
          const t20 = row.shocks.find((s) => Math.abs(s.shockFraction - 0.2) < 1e-9);
          const t40 = row.shocks.find((s) => Math.abs(s.shockFraction - 0.4) < 1e-9);
          return (
            <div
              key={row.leverage}
              className={`px-4 py-3.5 tabular-nums ${isSelected ? 'bg-raised/70' : ''}`}
            >
              <div className="flex items-baseline justify-between gap-2">
                <div className="flex items-center gap-2">
                  {isSelected && (
                    <span
                      className="h-2 w-2 rounded-full bg-accent"
                      title="Selected leverage"
                      aria-label="selected"
                    />
                  )}
                  <span className="text-[16px] font-bold text-ink">{row.leverage}x short</span>
                  {isSelected && (
                    <span className="rounded-full bg-canvas px-2 py-0.5 text-[11px] font-semibold text-accent ring-1 ring-accent/50">
                      Selected
                    </span>
                  )}
                </div>
                <div className="text-right">
                  <span className="text-[14px] font-bold text-warn">
                    Liq +{fmtPct(row.liquidationPriceRisePct, 1)}
                  </span>
                  <div className="text-[11.5px] text-ink-2">{fmtPrice(liqPrice)}</div>
                </div>
              </div>

              <dl className="mt-2.5 grid grid-cols-2 gap-2 rounded-[9px] border border-line bg-canvas p-2.5 text-[12px]">
                <div>
                  <dt className="text-[11px] text-ink-2">Initial margin</dt>
                  <dd className="mt-0.5 font-semibold text-ink">{fmtUsd(row.initialMarginUsd)}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-ink-2">Total capital</dt>
                  <dd className="mt-0.5 font-semibold text-ink">{fmtUsd(row.capitalRequiredUsd)}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-ink-2">+20% rally top-up</dt>
                  <dd className="mt-0.5 font-semibold text-ink">
                    {t20 ? fmtUsd(t20.marginTopUpUsd) : DASH}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-ink-2">+40% rally top-up</dt>
                  <dd className="mt-0.5 font-semibold text-ink">
                    {t40 ? fmtUsd(t40.marginTopUpUsd) : DASH}
                  </dd>
                </div>
              </dl>
            </div>
          );
        })}
      </div>

      {/* Desktop 7-column stress table */}
      <div className="hidden overflow-x-auto sm:block">
        <table className="w-full min-w-[520px] text-left text-[13px]">
          <thead>
            <tr className="border-b border-line text-[12px] font-medium text-ink-2">
              <th scope="col" className="whitespace-nowrap py-3 pl-6 pr-2 font-medium">
                Lev
              </th>
              <th scope="col" className="whitespace-nowrap px-2 py-3 text-right font-medium" title="Isolated perp initial margin (N / L)">
                Margin
              </th>
              <th scope="col" className="whitespace-nowrap px-2 py-3 text-right font-medium" title="Total capital tied up (N + N / L)">
                Capital
              </th>
              <th scope="col" className="whitespace-nowrap px-2 py-3 text-right font-medium" title="Upward price rise that triggers short liquidation">
                Liq rise
              </th>
              <th scope="col" className="whitespace-nowrap px-2 py-3 text-right font-medium" title="Estimated liquidation price (entryPerp * (1 + x_liq))">
                Liq price
              </th>
              <th scope="col" className="whitespace-nowrap px-2 py-3 text-right font-medium" title="Margin top-up required to survive +20% rally">
                +20%
              </th>
              <th scope="col" className="whitespace-nowrap py-3 pl-2 pr-6 text-right font-medium" title="Margin top-up required to survive +40% rally">
                +40%
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line tabular-nums">
            {rows.map((row) => {
              const isSelected = row.leverage === selectedLeverage;
              const liqPrice = entryPerp !== null ? entryPerp * (1 + row.liquidationPriceRiseFraction) : null;
              const t20 = row.shocks.find((s) => Math.abs(s.shockFraction - 0.2) < 1e-9);
              const t40 = row.shocks.find((s) => Math.abs(s.shockFraction - 0.4) < 1e-9);
              return (
                <tr
                  key={row.leverage}
                  className={`transition-colors ${
                    isSelected ? 'bg-raised' : 'hover:bg-canvas/60'
                  }`}
                >
                  <th
                    scope="row"
                    className="whitespace-nowrap py-3.5 pl-6 pr-2 font-bold text-ink"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      {isSelected && (
                        <span
                          className="h-2 w-2 rounded-full bg-accent"
                          title="Selected leverage"
                          aria-label="selected"
                        />
                      )}
                      {row.leverage}x
                    </span>
                  </th>
                  <td className="whitespace-nowrap px-2 py-3.5 text-right text-ink-2">
                    {fmtUsd(row.initialMarginUsd)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-3.5 text-right text-ink-2">
                    {fmtUsd(row.capitalRequiredUsd)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-3.5 text-right font-semibold text-warn">
                    +{fmtPct(row.liquidationPriceRisePct, 1)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-3.5 text-right text-ink-2">
                    {fmtPrice(liqPrice)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-3.5 text-right font-medium text-ink">
                    {t20 ? fmtUsd(t20.marginTopUpUsd) : DASH}
                  </td>
                  <td className="whitespace-nowrap py-3.5 pl-2 pr-6 text-right font-medium text-ink">
                    {t40 ? fmtUsd(t40.marginTopUpUsd) : DASH}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Price-shock simulator */}
      <div className="border-t border-line px-4 py-4 sm:px-6 sm:py-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <label htmlFor={sliderId} className="text-[14px] font-semibold text-ink">
            Price-shock simulator
          </label>
          <div className="text-[14px] font-semibold tabular-nums text-ink">
            {symbol} rallies <span className="text-warn">{fmtSignedPct(shockPct, 0)}</span>
            {entryPerp !== null && (
              <span className="ml-2 font-normal text-ink-2">→ {fmtPrice(entryPerp * (1 + shockFraction))}</span>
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
          className="mt-3 h-2 w-full cursor-pointer appearance-none rounded-full bg-canvas accent-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
        />
        <div className="mt-1.5 flex justify-between text-[12px] tabular-nums text-ink-2">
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
                className={`rounded-[10px] border p-4 transition-colors ${
                  liquidated
                    ? 'border-warn bg-warn-bg'
                    : isSelected
                      ? 'border-accent bg-raised'
                      : 'border-line bg-canvas'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[15px] font-bold tabular-nums text-ink">{row.leverage}x</span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      liquidated
                        ? 'bg-canvas/60 text-warn-ink'
                        : 'bg-good-bg text-good'
                    }`}
                  >
                    {liquidated ? 'Liquidated' : 'Survives'}
                  </span>
                </div>
                <div className="mt-3 text-[12px] font-medium text-ink-2">Top-up needed</div>
                <div
                  className={`text-[20px] font-bold tabular-nums ${
                    topUp > 0 ? 'text-warn' : 'text-ink'
                  }`}
                >
                  {fmtUsd(topUp)}
                </div>
                <div className="mt-1 text-[12px] tabular-nums text-ink-2">
                  liq at +{fmtPct(row.liquidationPriceRisePct, 1)}
                </div>
              </div>
            );
          })}
        </div>

        <p className="mt-4 text-[12px] leading-relaxed text-ink-2">
          Funding received is ignored in stress estimates (conservative). Only the perp short can be liquidated.
          x<sub>liq</sub> = (1 + 1/L) ÷ (1 + m) − 1 and T(x) = max(0, N·x + m·N·(1 + x) − N/L).
        </p>
      </div>
    </section>
  );
}
