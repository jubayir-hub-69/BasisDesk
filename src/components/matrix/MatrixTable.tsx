import { ArrowLeftRight, ArrowRight, FileSpreadsheet } from 'lucide-react';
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
  formatDays,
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
  onSwapSpot?: (symbol: AssetSymbol) => void;
}

function signedColor(value: number | null): string {
  if (value === null || !Number.isFinite(value) || Math.abs(value) < 1e-12) {
    return 'text-ink-3';
  }
  return value > 0 ? 'text-pos' : 'text-neg';
}

function breakevenColor(days: number | null): string {
  if (days === null) return 'text-ink-3';
  if (days <= 14) return 'text-pos';
  return 'tone-friction text-tone';
}

/**
 * Institutional Carry Matrix data table.
 * Desktop: sticky-header 8-column precision table.
 * Narrow containers (<1120px via CSS `@container`): clean 2-column stacked cards with injected labels.
 */
export function MatrixTable({
  rows,
  sizeUsd,
  leverage,
  horizonDays,
  onSwapSpot,
}: MatrixTableProps) {
  const captionId = useId();

  return (
    <div className="bd-card overflow-hidden">
      <div
        tabIndex={0}
        role="region"
        aria-labelledby={captionId}
        className="bd-table-wrap"
      >
        <table className="bd-table">
          <caption id={captionId} className="sr-only">
            Solana spot-perp carry matrix for {formatUsd(sizeUsd, { digits: 0 })} notional at{' '}
            {leverage}x short leverage over a {horizonDays}-day holding horizon
          </caption>
          <thead>
            <tr>
              <th scope="col">Asset</th>
              <th scope="col">Funding APR</th>
              <th scope="col">Total Friction</th>
              <th scope="col">Breakeven</th>
              <th scope="col">Net ({horizonDays}d) &amp; ROC</th>
              <th scope="col">Liquidation</th>
              <th scope="col">Verdict</th>
              <th scope="col" className="text-right">
                Action
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const cfg = ASSET_REGISTRY[row.symbol];
              const priceScale = row.asset?.hyperliquidPriceScale ?? cfg.hyperliquidPriceScale;
              const hlCoin = row.asset?.hyperliquidCoin ?? cfg.hyperliquidCoin;
              const isScaledContract = priceScale !== 1;
              const detailHref = `/asset/${row.symbol}?size=${sizeUsd}&leverage=${leverage}`;
              const blotterHref = `/blotter?asset=${row.symbol}&size=${sizeUsd}&leverage=${leverage}`;

              return (
                <tr key={row.symbol}>
                  {/* 1. Asset */}
                  <th scope="row">
                    <div className="flex flex-col gap-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={detailHref}
                          className="text-[14.5px] font-semibold tracking-[-0.01em] text-ink transition-colors hover:text-accent"
                        >
                          {row.symbol}
                        </Link>
                        <span className="text-[12px] text-ink-3">{cfg.name}</span>
                        {isScaledContract ? (
                          <span
                            title={`Hyperliquid perp trades as ${hlCoin} (${priceScale}× contract). BasisDesk normalizes all prices to 1 ${row.symbol} spot token.`}
                            className="rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink-2"
                          >
                            {hlCoin} {priceScale}×
                          </span>
                        ) : null}
                      </div>

                      <dl className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11.5px] tabular-nums">
                        <div className="inline-flex items-baseline gap-1">
                          <dt className="text-ink-3">Spot</dt>
                          <dd className="text-ink-2">{formatPrice(row.asset?.spotMidPrice)}</dd>
                        </div>
                        <div className="inline-flex items-baseline gap-1">
                          <dt className="text-ink-3">Perp</dt>
                          <dd className="text-ink-2">{formatPrice(row.asset?.perpMarkPrice)}</dd>
                        </div>
                      </dl>

                      <div className="font-mono text-[11px] tabular-nums text-ink-3">
                        Basis{' '}
                        <span className={signedColor(row.asset?.basisBps ?? null)}>
                          {formatBps(row.asset?.basisBps, { signed: true })}
                        </span>
                      </div>
                    </div>
                  </th>

                  {/* 2. Funding APR */}
                  <td data-label="Funding APR" data-span="full">
                    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                      <div
                        className="flex flex-col"
                        title={
                          row.trailing7dSampleCount > 0
                            ? `Hyperliquid trailing 7-day average across ${row.trailing7dSampleCount} hourly observations — drives BasisDesk verdict`
                            : 'Hyperliquid trailing 7-day average funding'
                        }
                      >
                        <span className="text-[10px] font-medium uppercase tracking-[0.07em] text-ink-3">
                          7d Avg
                        </span>
                        <span
                          className={`font-mono text-[14.5px] font-semibold tabular-nums ${signedColor(row.trailing7dFundingApr)}`}
                        >
                          {formatApr(row.trailing7dFundingApr)}
                        </span>
                      </div>

                      <div
                        className="flex flex-col border-l border-line pl-3"
                        title="Current Hyperliquid predicted/live annualized funding rate"
                      >
                        <span className="text-[10px] font-medium uppercase tracking-[0.07em] text-ink-3">
                          Current
                        </span>
                        <span
                          className={`font-mono text-[12.5px] font-medium tabular-nums ${signedColor(row.currentFundingApr)}`}
                        >
                          {formatApr(row.currentFundingApr)}
                        </span>
                      </div>
                    </div>

                    <VenueFundingStrip venues={row.venues} />
                  </td>

                  {/* 3. Total Friction */}
                  <td data-label="Total Friction">
                    <div className="flex flex-col gap-1">
                      <div className="flex items-baseline gap-2">
                        <span className="font-mono text-[14px] font-semibold tabular-nums text-ink">
                          {formatUsd(row.totalFrictionUsd)}
                        </span>
                        {row.totalFrictionBps !== null ? (
                          <span className="font-mono text-[11px] tabular-nums text-ink-3">
                            {formatBps(row.totalFrictionBps)}
                          </span>
                        ) : null}
                      </div>

                      {row.totalFrictionUsd !== null ? (
                        <div className="flex flex-col gap-0.5 font-mono text-[11px] leading-snug tabular-nums text-ink-3">
                          <span>
                            Spot {formatUsd(row.spotCostUsd)} · Perp {formatUsd(row.perpTotalUsd)}
                            {row.fixedCostUsd > 0 ? ` · Fixed ${formatUsd(row.fixedCostUsd)}` : ''}
                          </span>
                          <span className="text-[10.5px] text-ink-3/80">
                            {row.perpSlippageSource === 'orderbook'
                              ? 'Jupiter RT + HL L2 book'
                              : 'Jupiter RT + HL 2 bps est.'}
                          </span>
                        </div>
                      ) : (
                        <span className="text-[11px] text-ink-3">Spot quote unavailable</span>
                      )}
                    </div>
                  </td>

                  {/* 4. Breakeven */}
                  <td data-label="Breakeven">
                    <div className="flex flex-col gap-1">
                      <span
                        className={`font-mono text-[14px] font-semibold tabular-nums ${breakevenColor(row.breakevenDays)}`}
                      >
                        {formatDays(row.breakevenDays)}
                      </span>
                      <span className="font-mono text-[11px] tabular-nums text-ink-3">
                        {row.dailyFundingUsd !== null
                          ? `${formatUsd(row.dailyFundingUsd, { signed: true })}/d`
                          : EM_DASH}
                      </span>
                    </div>
                  </td>

                  {/* 5. Net Yield & ROC */}
                  <td data-label={`Net (${horizonDays}d) & ROC`}>
                    <div className="flex flex-col gap-1">
                      <span
                        className={`font-mono text-[14px] font-semibold tabular-nums ${signedColor(row.netCarryUsd)}`}
                      >
                        {formatUsd(row.netCarryUsd, { signed: true })}
                      </span>
                      <div className="flex flex-col gap-0.5 font-mono text-[11px] leading-snug tabular-nums text-ink-3">
                        <span>
                          Ret({horizonDays}d){' '}
                          <span className={signedColor(row.returnOnCapital)}>
                            {formatPct(row.returnOnCapital, { signed: true })}
                          </span>
                        </span>
                        <span>
                          Ann. ROC{' '}
                          <span className={signedColor(row.annualizedRoc)}>
                            {formatApr(row.annualizedRoc)}
                          </span>
                        </span>
                      </div>
                    </div>
                  </td>

                  {/* 6. Liquidation */}
                  <td data-label="Liquidation">
                    <div className="flex flex-col gap-1">
                      <span className="font-mono text-[14px] font-semibold tabular-nums text-ink">
                        {formatPctPoints(row.liquidationRisePct, { digits: 1, signed: true })}
                      </span>
                      <span className="font-mono text-[11px] tabular-nums text-ink-3">
                        @{leverage}x
                        {row.maintenanceMarginRate !== null
                          ? ` · MMR ${formatPct(row.maintenanceMarginRate, { digits: 1 })}`
                          : ''}
                      </span>
                    </div>
                  </td>

                  {/* 7. Verdict */}
                  <td data-label="Verdict" data-span="full">
                    <VerdictBadge
                      label={row.verdictLabel}
                      ruleFired={row.ruleFired}
                      showRule
                    />
                  </td>

                  {/* 8. Action */}
                  <td data-label="Action" data-span="full" className="text-right">
                    <div className="flex flex-row flex-wrap items-center justify-start gap-1.5 sm:flex-col sm:flex-nowrap sm:items-end">
                      <Link
                        href={detailHref}
                        className="bd-btn h-8 whitespace-nowrap px-2.5 text-[12px] text-ink hover:border-accent/40 hover:text-accent"
                      >
                        <span>Inspect</span>
                        <ArrowRight size={13} className="shrink-0" aria-hidden="true" />
                      </Link>
                      <Link
                        href={blotterHref}
                        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded px-2 py-0.5 text-[11.5px] font-medium text-ink-3 transition-colors hover:bg-white/[0.04] hover:text-ink-2"
                        title={`Open ${row.symbol} paper trade prefilled at ${formatUsd(sizeUsd, { digits: 0 })} / ${leverage}x`}
                      >
                        <FileSpreadsheet size={12} className="shrink-0" aria-hidden="true" />
                        <span>Paper blotter</span>
                      </Link>
                      {onSwapSpot ? (
                        <button
                          type="button"
                          onClick={() => onSwapSpot(row.symbol)}
                          className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded px-2 py-0.5 text-[11.5px] font-medium text-ink-3 transition-colors hover:bg-[rgba(56,189,248,0.08)] hover:text-accent"
                          title={`Review live Jupiter V2 mainnet spot quote for ${row.symbol}`}
                        >
                          <ArrowLeftRight size={12} className="shrink-0" aria-hidden="true" />
                          <span>Swap Spot</span>
                        </button>
                      ) : null}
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
