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
    return 'text-ink-2';
  }
  return value > 0 ? 'text-good' : 'text-warn';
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
    <div>
      {/* Mobile & Tablet Stacked Cards (< lg): 100% visible with zero horizontal clipping */}
      <div className="space-y-3 lg:hidden">
        {rows.map((row) => {
          const cfg = ASSET_REGISTRY[row.symbol];
          const priceScale = row.asset?.hyperliquidPriceScale ?? cfg.hyperliquidPriceScale;
          const hlCoin = row.asset?.hyperliquidCoin ?? cfg.hyperliquidCoin;
          const isScaledContract = priceScale !== 1;
          const isFeatured = featuredSymbol === row.symbol;
          const detailHref = `/asset/${row.symbol}?size=${sizeUsd}&leverage=${leverage}`;
          const blotterHref = `/blotter?asset=${row.symbol}&size=${sizeUsd}&leverage=${leverage}`;

          return (
            <article
              key={row.symbol}
              className={`rounded-[12px] border p-4 ${
                isFeatured
                  ? 'border-accent/60 bg-raised/35'
                  : 'border-line bg-canvas/70'
              }`}
            >
              {/* Top row: Asset title + Verdict */}
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {onSelectAsset ? (
                      <button
                        type="button"
                        onClick={() => onSelectAsset(row.symbol)}
                        className="inline-flex cursor-pointer items-center gap-1.5 text-left text-[15px] font-bold text-ink hover:text-accent"
                      >
                        <span>{row.symbol}</span>
                        <span className="font-normal text-ink-2">{cfg.name}</span>
                      </button>
                    ) : (
                      <span className="text-[15px] font-bold text-ink">
                        {row.symbol}{' '}
                        <span className="font-normal text-ink-2">{cfg.name}</span>
                      </span>
                    )}
                    {isScaledContract ? (
                      <span className="bd-num rounded-[6px] border border-line bg-surface px-1.5 py-0.5 text-[10px] font-medium text-ink-2">
                        {hlCoin} {priceScale}×
                      </span>
                    ) : null}
                  </div>
                  <div className="bd-num mt-0.5 text-[11.5px] text-ink-2">
                    {formatPrice(row.asset?.spotMidPrice)} / {formatPrice(row.asset?.perpMarkPrice)}{' '}
                    ·{' '}
                    <span className={signedColor(row.asset?.basisBps ?? null)}>
                      {formatBps(row.asset?.basisBps, { signed: true })}
                    </span>
                  </div>
                </div>
                <VerdictBadge
                  label={row.verdictLabel}
                  showComputedTag={false}
                />
              </div>

              {row.ruleFired ? (
                <p className="mt-2 text-[12px] leading-snug text-ink-2">{row.ruleFired}</p>
              ) : null}

              {/* 2x2 Key Metrics Grid */}
              <dl className="mt-3 grid grid-cols-2 gap-2.5 border-t border-line/70 pt-3">
                <div className="rounded-[8px] border border-line bg-surface px-2.5 py-2">
                  <dt className="text-[11px] text-ink-2">Funding (7d / now)</dt>
                  <dd className="bd-num m-0 mt-0.5 text-[13.5px] font-semibold">
                    <span className={signedColor(row.trailing7dFundingApr)}>
                      {formatApr(row.trailing7dFundingApr)}
                    </span>
                    <span className="ml-1 text-[11px] font-normal text-ink-2">
                      / <span className={signedColor(row.currentFundingApr)}>{formatApr(row.currentFundingApr)}</span>
                    </span>
                  </dd>
                </div>

                <div className="rounded-[8px] border border-line bg-surface px-2.5 py-2">
                  <dt className="text-[11px] text-ink-2">Round-trip costs</dt>
                  <dd className="bd-num m-0 mt-0.5 text-[13.5px] font-semibold text-ink">
                    {formatUsd(row.totalFrictionUsd)}
                    {row.totalFrictionBps !== null ? (
                      <span className="ml-1 text-[11px] font-normal text-ink-2">
                        ({formatBps(row.totalFrictionBps)})
                      </span>
                    ) : null}
                  </dd>
                </div>

                <div className="rounded-[8px] border border-line bg-surface px-2.5 py-2">
                  <dt className="text-[11px] text-ink-2">Breakeven · Daily</dt>
                  <dd className="bd-num m-0 mt-0.5 text-[13.5px] font-semibold text-ink">
                    {row.breakevenDays !== null ? `${row.breakevenDays.toFixed(1)}d` : EM_DASH}
                    <span className="ml-1.5 text-[11px] font-normal text-ink-2">
                      {row.dailyFundingUsd !== null
                        ? `${formatUsd(row.dailyFundingUsd, { signed: true })}/d`
                        : ''}
                    </span>
                  </dd>
                </div>

                <div className="rounded-[8px] border border-line bg-surface px-2.5 py-2">
                  <dt className="text-[11px] text-ink-2">
                    Profit ({horizonDays}d) · Liq {leverage}x
                  </dt>
                  <dd className="bd-num m-0 mt-0.5 text-[13.5px] font-semibold">
                    <span className={signedColor(row.netCarryUsd)}>
                      {formatUsd(row.netCarryUsd, { signed: true })}
                    </span>
                    <span className="ml-1.5 text-[11px] font-medium text-ink-2">
                      {formatPctPoints(row.liquidationRisePct, { digits: 1, signed: true })}
                    </span>
                  </dd>
                </div>
              </dl>

              {/* Venues & L2 Depth Strip */}
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                <VenueFundingStrip venues={row.venues} />
                {row.perpSlippageSource ? (
                  <span
                    className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10.5px] font-medium whitespace-nowrap ${
                      row.perpSlippageSource === 'orderbook'
                        ? 'bg-good-bg text-good'
                        : 'bg-warn-bg text-warn-ink'
                    }`}
                  >
                    {row.perpSlippageSource === 'orderbook'
                      ? 'L2 Orderbook'
                      : row.perpSlippageSource === 'insufficient_depth'
                        ? 'Insufficient L2 depth'
                        : '2 bps assumption'}
                  </span>
                ) : null}
              </div>

              {/* Clean Full-Width Mobile Actions */}
              <div className="mt-3 grid grid-cols-3 gap-2 border-t border-line/70 pt-3">
                <Link
                  href={detailHref}
                  className="inline-flex min-h-[40px] items-center justify-center rounded-[8px] border border-line-strong bg-surface px-2 text-[12.5px] font-semibold text-ink transition-colors hover:border-accent hover:bg-raised"
                >
                  Breakdown
                </Link>
                <Link
                  href={blotterHref}
                  className="inline-flex min-h-[40px] items-center justify-center rounded-[8px] border border-line-strong bg-surface px-2 text-[12.5px] font-semibold text-accent transition-colors hover:border-accent hover:bg-raised"
                >
                  Paper
                </Link>
                {onSwapSpot ? (
                  <button
                    type="button"
                    onClick={() => onSwapSpot(row.symbol)}
                    className="inline-flex min-h-[40px] cursor-pointer items-center justify-center rounded-[8px] border border-line-strong bg-surface px-2 text-[12.5px] font-semibold text-ink-2 transition-colors hover:border-accent hover:text-ink"
                  >
                    Swap
                  </button>
                ) : (
                  <span />
                )}
              </div>
            </article>
          );
        })}
      </div>

      {/* Desktop Institutional Table (>= lg) */}
      <div
        tabIndex={0}
        role="region"
        aria-labelledby={captionId}
        className="bd-table-wrap -mx-2 hidden px-2 lg:block"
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
              <tr key={row.symbol} className={isFeatured ? 'bg-raised/40' : undefined}>
                {/* Asset */}
                <th scope="row" className="whitespace-nowrap">
                  <div className="flex flex-col gap-0.5">
                    <div className="flex items-center gap-1.5">
                      {onSelectAsset ? (
                        <button
                          type="button"
                          onClick={() => onSelectAsset(row.symbol)}
                          className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 text-left text-[14px] font-bold text-ink hover:text-accent"
                          title={`Show ${row.symbol} in Your result above`}
                        >
                          <span>{row.symbol}</span>
                          <span className="font-normal text-ink-2">{cfg.name}</span>
                        </button>
                      ) : (
                        <span className="text-[14px] font-bold text-ink">
                          {row.symbol}{' '}
                          <span className="font-normal text-ink-2">{cfg.name}</span>
                        </span>
                      )}
                      {isScaledContract ? (
                        <span
                          title={`Hyperliquid trades as ${hlCoin} (${priceScale}× contract). Normalized per 1 ${row.symbol} spot token.`}
                          className="bd-num rounded-[6px] border border-line bg-canvas px-1.5 py-0.5 text-[10px] font-medium text-ink-2"
                        >
                          {hlCoin} {priceScale}×
                        </span>
                      ) : null}
                    </div>
                    <div className="bd-num text-[11px] text-ink-2">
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
                    <span className="text-[12px] text-ink-2">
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
                  <div className="bd-num whitespace-nowrap text-[14px] font-semibold text-ink">
                    {formatUsd(row.totalFrictionUsd)}
                    {row.totalFrictionBps !== null ? (
                      <span className="ml-1.5 text-[11px] font-normal text-ink-2">
                        ({formatBps(row.totalFrictionBps)})
                      </span>
                    ) : null}
                  </div>
                  <div className="bd-num text-[11px] leading-snug text-ink-2">
                    {row.totalFrictionUsd !== null
                      ? `spot ${formatUsd(row.spotCostUsd)} · perp ${formatUsd(row.perpTotalUsd)}${row.fixedCostUsd > 0 ? ` · fix ${formatUsd(row.fixedCostUsd)}` : ''}`
                      : 'Spot quote unavailable'}
                  </div>
                  {row.perpSlippageSource ? (
                    <div className="mt-1">
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10.5px] font-medium whitespace-nowrap ${
                          row.perpSlippageSource === 'orderbook'
                            ? 'bg-good-bg text-good'
                            : 'bg-warn-bg text-warn-ink'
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
                  <div className="bd-num text-[14px] font-semibold text-ink">
                    {row.breakevenDays !== null ? `${row.breakevenDays.toFixed(1)}d` : EM_DASH}
                  </div>
                  <div className="bd-num text-[11px] text-ink-2">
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
                  <div className="bd-num text-[11px] text-ink-2">
                    {formatPct(row.returnOnCapital, { signed: true })} ·{' '}
                    {formatApr(row.annualizedRoc)}/yr
                  </div>
                </td>

                {/* Liquidation */}
                <td className="whitespace-nowrap">
                  <div className="bd-num text-[14px] font-semibold text-ink">
                    {formatPctPoints(row.liquidationRisePct, { digits: 1, signed: true })}
                  </div>
                  <div className="bd-num text-[11px] text-ink-2">at {leverage}x</div>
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
                      className="inline-flex min-h-[38px] items-center rounded-[8px] border border-line-strong px-2.5 text-[12.5px] font-semibold text-ink transition-colors hover:border-accent hover:bg-raised"
                    >
                      Breakdown
                    </Link>
                    <div className="flex items-center gap-2 text-[12px]">
                      <Link
                        href={blotterHref}
                        className="font-medium text-accent hover:underline"
                      >
                        Paper
                      </Link>
                      {onSwapSpot ? (
                        <>
                          <span className="text-line-strong" aria-hidden="true">
                            ·
                          </span>
                          <button
                            type="button"
                            onClick={() => onSwapSpot(row.symbol)}
                            className="cursor-pointer font-medium text-ink-2 transition-colors hover:text-ink"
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
    </div>
  );
}
