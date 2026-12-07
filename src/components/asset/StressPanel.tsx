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
      <section className="rounded-[14px] border border-[#1f2733] bg-[#121821] p-6" aria-labelledby="stress-title">
        <h2 id="stress-title" className="text-[18px] font-bold text-[#e8edf3]">
          Liquidation stress
        </h2>
        <p className="mt-2 text-[13px] text-[#9aa7b6]">
          Hyperliquid margin tiers for {symbol} are not available in the latest snapshot, so the maintenance margin
          rate cannot be resolved. No value is assumed.
        </p>
      </section>
    );
  }

  const { tier, m, rows } = model;
  const shockFraction = shockPct / 100;

  return (
    <section aria-labelledby="stress-title" className="overflow-hidden rounded-[14px] border border-[#1f2733] bg-[#121821]">
      <header className="flex items-start justify-between gap-4 border-b border-[#1f2733] px-6 py-5">
        <div className="min-w-0 flex-1">
          <h2 id="stress-title" className="text-[18px] font-bold text-[#e8edf3]">
            Liquidation stress
          </h2>
          <p className="mt-1 text-[13px] text-[#9aa7b6]">
            Isolated Hyperliquid short on {fmtUsd(sizeUsd, 0)}. Only the short perp leg can be liquidated.
          </p>
        </div>
        <div className="shrink-0 text-right">
          <div className="whitespace-nowrap text-[13px] font-medium text-[#9aa7b6]">Maintenance margin</div>
          <div className="mt-0.5 text-[22px] font-bold leading-tight tabular-nums text-[#e8edf3]">
            {fmtPctFromFraction(m, 2)}
          </div>
          <div className="whitespace-nowrap text-[12px] tabular-nums text-[#9aa7b6]">
            tier ≥ {fmtUsd(tier.lowerBoundUsd, 0)} · max {tier.maxLeverage}x
          </div>
        </div>
      </header>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-left text-[13px]">
          <thead>
            <tr className="border-b border-[#1f2733] text-[12px] font-medium text-[#9aa7b6]">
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
          <tbody className="divide-y divide-[#1f2733] tabular-nums">
            {rows.map((row) => {
              const isSelected = row.leverage === selectedLeverage;
              const liqPrice = entryPerp !== null ? entryPerp * (1 + row.liquidationPriceRiseFraction) : null;
              const t20 = row.shocks.find((s) => Math.abs(s.shockFraction - 0.2) < 1e-9);
              const t40 = row.shocks.find((s) => Math.abs(s.shockFraction - 0.4) < 1e-9);
              return (
                <tr
                  key={row.leverage}
                  className={`transition-colors ${
                    isSelected ? 'bg-[#1b2a3d]' : 'hover:bg-[#0b0f14]/60'
                  }`}
                >
                  <th
                    scope="row"
                    className="whitespace-nowrap py-3.5 pl-6 pr-2 font-bold text-[#e8edf3]"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      {isSelected && (
                        <span
                          className="h-2 w-2 rounded-full bg-[#3ea6ff]"
                          title="Selected leverage"
                          aria-label="selected"
                        />
                      )}
                      {row.leverage}x
                    </span>
                  </th>
                  <td className="whitespace-nowrap px-2 py-3.5 text-right text-[#9aa7b6]">
                    {fmtUsd(row.initialMarginUsd)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-3.5 text-right text-[#9aa7b6]">
                    {fmtUsd(row.capitalRequiredUsd)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-3.5 text-right font-semibold text-[#fbbf24]">
                    +{fmtPct(row.liquidationPriceRisePct, 1)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-3.5 text-right text-[#9aa7b6]">
                    {fmtPrice(liqPrice)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-3.5 text-right font-medium text-[#e8edf3]">
                    {t20 ? fmtUsd(t20.marginTopUpUsd) : DASH}
                  </td>
                  <td className="whitespace-nowrap py-3.5 pl-2 pr-6 text-right font-medium text-[#e8edf3]">
                    {t40 ? fmtUsd(t40.marginTopUpUsd) : DASH}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Price-shock simulator */}
      <div className="border-t border-[#1f2733] px-6 py-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <label htmlFor={sliderId} className="text-[14px] font-semibold text-[#e8edf3]">
            Price-shock simulator
          </label>
          <div className="text-[14px] font-semibold tabular-nums text-[#e8edf3]">
            {symbol} rallies <span className="text-[#fbbf24]">{fmtSignedPct(shockPct, 0)}</span>
            {entryPerp !== null && (
              <span className="ml-2 font-normal text-[#9aa7b6]">→ {fmtPrice(entryPerp * (1 + shockFraction))}</span>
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
          className="mt-3 h-2 w-full cursor-pointer appearance-none rounded-full bg-[#0b0f14] accent-[#3ea6ff] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#3ea6ff]"
        />
        <div className="mt-1.5 flex justify-between text-[12px] tabular-nums text-[#9aa7b6]">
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
                    ? 'border-[#fbbf24] bg-[#241d0c]'
                    : isSelected
                      ? 'border-[#3ea6ff] bg-[#1b2a3d]'
                      : 'border-[#1f2733] bg-[#0b0f14]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[15px] font-bold tabular-nums text-[#e8edf3]">{row.leverage}x</span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      liquidated
                        ? 'bg-[#0b0f14]/60 text-[#fcd679]'
                        : 'bg-[#0f2a22] text-[#34d399]'
                    }`}
                  >
                    {liquidated ? 'Liquidated' : 'Survives'}
                  </span>
                </div>
                <div className="mt-3 text-[12px] font-medium text-[#9aa7b6]">Top-up needed</div>
                <div
                  className={`text-[20px] font-bold tabular-nums ${
                    topUp > 0 ? 'text-[#fbbf24]' : 'text-[#e8edf3]'
                  }`}
                >
                  {fmtUsd(topUp)}
                </div>
                <div className="mt-1 text-[12px] tabular-nums text-[#9aa7b6]">
                  liq at +{fmtPct(row.liquidationPriceRisePct, 1)}
                </div>
              </div>
            );
          })}
        </div>

        <p className="mt-4 text-[12px] leading-relaxed text-[#9aa7b6]">
          Funding received is ignored in stress estimates (conservative). Only the perp short can be liquidated.
          x<sub>liq</sub> = (1 + 1/L) ÷ (1 + m) − 1 and T(x) = max(0, N·x + m·N·(1 + x) − N/L).
        </p>
      </div>
    </section>
  );
}
