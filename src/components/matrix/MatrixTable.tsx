import Link from 'next/link';
import { useId } from 'react';
import { ASSET_REGISTRY } from '@/lib/assets';
import type { PerpSlippageSource } from '@/lib/math';
import type {
  AssetSymbol,
  LeverageTier,
  MatrixAssetSnapshot,
  MatrixVenueSnapshot,
  StandardSizeUsd,
  VenueId,
  VerdictLabel,
} from '@/lib/types';
import {
  EM_DASH,
  VerdictBadge,
  formatApr,
  formatBps,
  formatPct,
  formatPctPoints,
  formatPrice,
  formatUsd,
} from '@/components/shell';
import type { HorizonDays } from './MatrixControls';
import { VenueFundingStrip } from './VenueFundingStrip';

export interface ComputedMatrixRow {
  symbol: AssetSymbol;
  asset: MatrixAssetSnapshot | null;
  venues: Partial<Record<VenueId, MatrixVenueSnapshot>> | undefined;
  trailing7dFundingApr: number | null;
  trailing7dSampleCount: number;
  currentFundingApr: number | null;
  dailyFundingUsd: number | null;
  totalFrictionUsd: number | null;
  totalFrictionBps: number | null;
  spotCostUsd: number | null;
  perpTotalUsd: number | null;
  perpSlippageSource: PerpSlippageSource | null;
  fixedCostUsd: number;
  breakevenDays: number | null;
  netCarryUsd: number | null;
  returnOnCapital: number | null;
  annualizedRoc: number | null;
  capitalRequiredUsd: number;
  liquidationRisePct: number | null;
  maintenanceMarginRate: number | null;
  verdictLabel: VerdictLabel;
  ruleFired: string;
}

export interface MatrixTableProps {
  rows: ReadonlyArray<ComputedMatrixRow>;
  sizeUsd: StandardSizeUsd;
  leverage: LeverageTier;
  horizonDays: HorizonDays;
  featuredSymbol?: AssetSymbol | null;
  onSelectAsset?: (symbol: AssetSymbol) => void;
  onSwapSpot?: (symbol: AssetSymbol) => void;
}

function signedColor(value: number | null): string {
  if (value === null || !Number.isFinite(value) || Math.abs(value) < 1e-12) {
    return 'text-[#9aa7b6]';
  }
  return value > 0 ? 'text-[#34d399]' : 'text-[#fbbf24]';
}

/**
 * Full table of all tracked Solana assets rendered inside the expanded `Under the hood` section.
 * Strictly uses the 8-color reference palette, `Inter` `tabular-nums`, and 44px touch targets.
 */
export function MatrixTable({
  rows,
  sizeUsd,
  leverage,
  horizonDays,
  featuredSymbol,
  onSelectAsset,
  onSwapSpot,
}: MatrixTableProps) {
  const captionId = useId();

  return (
    <div
      tabIndex={0}
      role="region"
      aria-labelledby={captionId}
      className="bd-table-wrap -mx-2 px-2"
    >
      <table className="bd-table">
        <caption id={captionId} className="sr-only">
          All tracked Solana carry assets for {formatUsd(sizeUsd, { digits: 0 })} notional at{' '}
          {leverage}x leverage over {horizonDays} days
        </caption>
        <thead>
          <tr>
            <th scope="col">Asset</th>
            <th scope="col">Funding (7d / now)</th>
            <th scope="col">Costs</th>
            <th scope="col">Breakeven</th>
            <th scope="col">Profit ({horizonDays}d)</th>
            <th scope="col">Liq.</th>
            <th scope="col">Verdict</th>
            <th scope="col" className="text-right">
              Actions
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const cfg = ASSET_REGISTRY[row.symbol];
            const priceScale = row.asset?.hyperliquidPriceScale ?? cfg.hyperliquidPriceScale;
            const hlCoin = row.asset?.hyperliquidCoin ?? cfg.hyperliquidCoin;
            const isScaledContract = priceScale !== 1;
            const isFeatured = featuredSymbol === row.symbol;
            const detailHref = `/asset/${row.symbol}?size=${sizeUsd}&leverage=${leverage}`;
            const blotterHref = `/blotter?asset=${row.symbol}&size=${sizeUsd}&leverage=${leverage}`;

            return (
              <tr key={row.symbol} className={isFeatured ? 'bg-[#1b2a3d]/40' : undefined}>
                {/* Asset */}
                <th scope="row" className="whitespace-nowrap">
                  <div className="flex flex-col gap-0.5">
                    <div className="flex items-center gap-1.5">
                      {onSelectAsset ? (
                        <button
                          type="button"
                          onClick={() => onSelectAsset(row.symbol)}
                          className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 text-left text-[14px] font-bold text-[#e8edf3] hover:text-[#3ea6ff]"
                          title={`Show ${row.symbol} in Your result above`}
                        >
                          <span>{row.symbol}</span>
                          <span className="font-normal text-[#9aa7b6]">{cfg.name}</span>
                        </button>
                      ) : (
                        <span className="text-[14px] font-bold text-[#e8edf3]">
                          {row.symbol}{' '}
                          <span className="font-normal text-[#9aa7b6]">{cfg.name}</span>
                        </span>
                      )}
                      {isScaledContract ? (
                        <span
                          title={`Hyperliquid trades as ${hlCoin} (${priceScale}× contract). Normalized per 1 ${row.symbol} spot token.`}
                          className="bd-num rounded-[6px] border border-[#1f2733] bg-[#0b0f14] px-1.5 py-0.5 text-[10px] font-medium text-[#9aa7b6]"
                        >
                          {hlCoin} {priceScale}×
                        </span>
                      ) : null}
                    </div>
                    <div className="bd-num text-[11px] text-[#9aa7b6]">
                      {formatPrice(row.asset?.spotMidPrice)} / {formatPrice(row.asset?.perpMarkPrice)}{' '}
                      ·{' '}
                      <span className={signedColor(row.asset?.basisBps ?? null)}>
                        {formatBps(row.asset?.basisBps, { signed: true })}
                      </span>
                    </div>
                  </div>
                </th>

                {/* Funding */}
                <td className="whitespace-nowrap">
                  <div className="bd-num flex items-baseline gap-2">
                    <span className={`text-[14px] font-semibold ${signedColor(row.trailing7dFundingApr)}`}>
                      {formatApr(row.trailing7dFundingApr)}
                    </span>
                    <span className="text-[12px] text-[#9aa7b6]">
                      now{' '}
                      <span className={signedColor(row.currentFundingApr)}>
                        {formatApr(row.currentFundingApr)}
                      </span>
                    </span>
                  </div>
                  <VenueFundingStrip venues={row.venues} />
                </td>

                {/* Costs */}
                <td>
                  <div className="bd-num whitespace-nowrap text-[14px] font-semibold text-[#e8edf3]">
                    {formatUsd(row.totalFrictionUsd)}
                    {row.totalFrictionBps !== null ? (
                      <span className="ml-1.5 text-[11px] font-normal text-[#9aa7b6]">
                        ({formatBps(row.totalFrictionBps)})
                      </span>
                    ) : null}
                  </div>
                  <div className="bd-num text-[11px] leading-snug text-[#9aa7b6]">
                    {row.totalFrictionUsd !== null
                      ? `spot ${formatUsd(row.spotCostUsd)} · perp ${formatUsd(row.perpTotalUsd)}${row.fixedCostUsd > 0 ? ` · fix ${formatUsd(row.fixedCostUsd)}` : ''}`
                      : 'Spot quote unavailable'}
                  </div>
                  {row.perpSlippageSource ? (
                    <div className="mt-1">
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10.5px] font-medium whitespace-nowrap ${
                          row.perpSlippageSource === 'orderbook'
                            ? 'bg-[#0f2a22] text-[#34d399]'
                            : 'bg-[#241d0c] text-[#fcd679]'
                        }`}
                      >
                        {row.perpSlippageSource === 'orderbook'
                          ? 'L2 Orderbook'
                          : row.perpSlippageSource === 'insufficient_depth'
                            ? 'Insufficient L2 depth'
                            : '2 bps assumption'}
                      </span>
                    </div>
                  ) : null}
                </td>

                {/* Breakeven */}
                <td className="whitespace-nowrap">
                  <div className="bd-num text-[14px] font-semibold text-[#e8edf3]">
                    {row.breakevenDays !== null ? `${row.breakevenDays.toFixed(1)}d` : EM_DASH}
                  </div>
                  <div className="bd-num text-[11px] text-[#9aa7b6]">
                    {row.dailyFundingUsd !== null
                      ? `${formatUsd(row.dailyFundingUsd, { signed: true })}/d`
                      : EM_DASH}
                  </div>
                </td>

                {/* Net profit */}
                <td className="whitespace-nowrap">
                  <div className={`bd-num text-[14px] font-semibold ${signedColor(row.netCarryUsd)}`}>
                    {formatUsd(row.netCarryUsd, { signed: true })}
                  </div>
                  <div className="bd-num text-[11px] text-[#9aa7b6]">
                    {formatPct(row.returnOnCapital, { signed: true })} ·{' '}
                    {formatApr(row.annualizedRoc)}/yr
                  </div>
                </td>

                {/* Liquidation */}
                <td className="whitespace-nowrap">
                  <div className="bd-num text-[14px] font-semibold text-[#e8edf3]">
                    {formatPctPoints(row.liquidationRisePct, { digits: 1, signed: true })}
                  </div>
                  <div className="bd-num text-[11px] text-[#9aa7b6]">at {leverage}x</div>
                </td>

                {/* Verdict */}
                <td className="max-w-[210px]">
                  <VerdictBadge
                    label={row.verdictLabel}
                    ruleFired={row.ruleFired}
                    showRule
                    showComputedInline={false}
                  />
                </td>

                {/* Actions */}
                <td className="whitespace-nowrap text-right">
                  <div className="flex flex-col items-end gap-1">
                    <Link
                      href={detailHref}
                      className="inline-flex min-h-[38px] items-center rounded-[8px] border border-[#2a3647] px-2.5 text-[12.5px] font-semibold text-[#e8edf3] transition-colors hover:border-[#3ea6ff] hover:bg-[#1b2a3d]"
                    >
                      Breakdown
                    </Link>
                    <div className="flex items-center gap-2 text-[12px]">
                      <Link
                        href={blotterHref}
                        className="font-medium text-[#3ea6ff] hover:underline"
                      >
                        Paper
                      </Link>
                      {onSwapSpot ? (
                        <>
                          <span className="text-[#2a3647]" aria-hidden="true">
                            ·
                          </span>
                          <button
                            type="button"
                            onClick={() => onSwapSpot(row.symbol)}
                            className="cursor-pointer font-medium text-[#9aa7b6] transition-colors hover:text-[#e8edf3]"
                          >
                            Swap
                          </button>
                        </>
                      ) : null}
                    </div>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
