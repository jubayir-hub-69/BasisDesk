'use client';

import Link from 'next/link';
import { useId, useMemo, useState } from 'react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import type { LeverageTier, LongTailScannerEntry, StandardSizeUsd } from '@/lib/types';
import {
  EM_DASH,
  VerdictBadge,
  formatApr,
  formatBps,
  formatPctPoints,
  formatPrice,
  formatUsd,
} from '@/components/shell';

type ScannerFilter = 'all' | 'positive' | 'deep' | 'long_tail';

export interface LongTailScannerProps {
  entries: ReadonlyArray<LongTailScannerEntry>;
  sizeUsd: StandardSizeUsd;
  leverage: LeverageTier;
}

function formatCompactUsd(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return EM_DASH;
  if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `$${(value / 1e6).toFixed(2)}M`;
  if (value >= 1e3) return `$${(value / 1e3).toFixed(1)}K`;
  return formatUsd(value, { digits: 0 });
}

function signedColor(value: number | null): string {
  if (value === null || !Number.isFinite(value) || Math.abs(value) < 1e-12) {
    return 'text-ink-2';
  }
  return value > 0 ? 'text-good' : 'text-warn';
}

export function LongTailScanner({ entries, sizeUsd, leverage }: LongTailScannerProps) {
  const captionId = useId();
  const [filter, setFilter] = useState<ScannerFilter>('all');
  const [query, setQuery] = useState('');

  const counts = useMemo(() => {
    let positive = 0;
    let deep = 0;
    let longTail = 0;
    for (const e of entries) {
      if ((e.liveFundingApr ?? 0) > 0) positive += 1;
      if (e.hasDeepQuotes) deep += 1;
      else longTail += 1;
    }
    return { all: entries.length, positive, deep, longTail };
  }, [entries]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (filter === 'positive' && !(e.liveFundingApr !== null && e.liveFundingApr > 0)) {
        return false;
      }
      if (filter === 'deep' && !e.hasDeepQuotes) return false;
      if (filter === 'long_tail' && e.hasDeepQuotes) return false;
      if (q && !e.symbol.toLowerCase().includes(q) && !e.name.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [entries, filter, query]);

  if (entries.length === 0) return null;

  return (
    <section
      id="long-tail-scanner"
      aria-label="Long-Tail Solana Perp Scanner"
      className="bd-wrap mt-6"
    >
      <div className="bd-card overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line p-5 sm:p-6">
          <div>
            <div className="text-[12px] font-semibold tracking-[0.08em] text-accent">
              TIER-1 + TIER-2 UNIVERSE · COINGECKO MARKETS + HYPERLIQUID
            </div>
            <h2 className="m-0 mt-1 text-[20px] font-bold text-ink">
              Long-Tail Solana Perp Scanner ({entries.length} markets)
            </h2>
            <p className="m-0 mt-1 max-w-[74ch] text-[14px] text-ink-2">
              Screens all {entries.length} active Solana SPL perpetual markets with zero extra
              background Jupiter calls. Top {counts.deep} assets carry precomputed $1k–$50k quotes;
              all {counts.longTail} additional long-tail assets hydrate live Jupiter quotes and
              CoinGecko Spot Safety checks on demand.
            </p>
          </div>

          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <input
              id="longtail-scanner-search"
              name="scannerSearch"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter ticker or token..."
              aria-label="Filter long-tail Solana markets"
              className="bd-input w-full text-[13px] sm:w-[220px]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-canvas px-4 py-3 sm:px-6">
          <div
            className="bd-seg !grid w-full !grid-cols-2 sm:!flex sm:w-auto"
            role="group"
            aria-label="Filter scanner markets"
          >
            {(
              [
                ['all', `All (${counts.all})`, `All (${counts.all})`],
                ['positive', `Positive (${counts.positive})`, `Positive Carry (${counts.positive})`],
                ['deep', `Deep (${counts.deep})`, `Deep Quoted (${counts.deep})`],
                ['long_tail', `On-Demand (${counts.longTail})`, `Long-Tail On-Demand (${counts.longTail})`],
              ] as const
            ).map(([id, shortLabel, fullLabel]) => (
              <button
                key={id}
                type="button"
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
                className="!min-h-[38px] !min-w-0 !px-2 !text-[12.5px] sm:!px-3 sm:!text-[13px]"
              >
                <span className="sm:hidden">{shortLabel}</span>
                <span className="hidden sm:inline">{fullLabel}</span>
              </button>
            ))}
          </div>
          <span className="bd-num text-[12px] text-ink-2">
            Showing {filtered.length} of {entries.length} verified SPL markets · Computed by
            BasisDesk · not CoinGecko
          </span>
        </div>

        {/* Mobile & Tablet Stacked Cards (< lg): Zero horizontal cutoff */}
        <div className="divide-y divide-line lg:hidden">
          {filtered.map((row) => (
            <div key={row.symbol} className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[15px] font-bold text-ink">{row.symbol}</span>
                    <span className="truncate text-[12.5px] text-ink-2">{row.name}</span>
                    <span
                      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                        row.tier === 'core'
                          ? 'bg-raised text-accent'
                          : row.tier === 'deep_long_tail'
                            ? 'bg-good-bg text-good'
                            : 'bg-canvas text-ink-2 ring-1 ring-line'
                      }`}
                    >
                      {row.tier === 'core'
                        ? 'Core'
                        : row.tier === 'deep_long_tail'
                          ? 'Deep Long-Tail'
                          : 'On-Demand'}
                    </span>
                  </div>
                  <div className="bd-num mt-1 text-[11.5px] text-ink-2">
                    Spot {formatPrice(row.spotMidPrice)} · Perp {formatPrice(row.perpMarkPrice)} ·{' '}
                    <span className={signedColor(row.basisBps)}>
                      {formatBps(row.basisBps, { signed: true })}
                    </span>
                  </div>
                </div>

                <Link
                  href={`/asset/${row.symbol}?size=${sizeUsd}&leverage=${leverage}`}
                  className="inline-flex min-h-[38px] shrink-0 items-center rounded-[8px] border border-line-strong bg-canvas px-3 text-[12.5px] font-semibold text-ink transition-colors hover:border-accent hover:bg-raised"
                >
                  {row.hasDeepQuotes ? 'Inspect' : 'Quote live'}
                </Link>
              </div>

              <dl className="mt-3 grid grid-cols-3 gap-2">
                <div className="rounded-[8px] border border-line bg-canvas px-2.5 py-1.5">
                  <dt className="text-[10.5px] text-ink-2">Live APR</dt>
                  <dd className={`bd-num m-0 mt-0.5 text-[13px] font-semibold ${signedColor(row.liveFundingApr)}`}>
                    {formatApr(row.liveFundingApr)}
                  </dd>
                </div>
                <div className="rounded-[8px] border border-line bg-canvas px-2.5 py-1.5">
                  <dt className="text-[10.5px] text-ink-2">7d Avg</dt>
                  <dd className={`bd-num m-0 mt-0.5 text-[13px] font-medium ${signedColor(row.trailing7dFundingApr)}`}>
                    {row.trailing7dFundingApr !== null ? formatApr(row.trailing7dFundingApr) : EM_DASH}
                  </dd>
                </div>
                <div className="rounded-[8px] border border-line bg-canvas px-2.5 py-1.5">
                  <dt className="text-[10.5px] text-ink-2">Open Interest</dt>
                  <dd className="bd-num m-0 mt-0.5 text-[13px] font-medium text-ink">
                    {formatCompactUsd(row.openInterestUsd)}
                  </dd>
                </div>
              </dl>

              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {row.verdictLabel ? (
                    <VerdictBadge label={row.verdictLabel} showComputedTag={false} />
                  ) : (
                    <span className="text-[12px] text-ink-2">
                      {row.liveFundingApr !== null && row.liveFundingApr > 0
                        ? 'Positive live carry'
                        : 'Negative live carry'}
                    </span>
                  )}
                  {row.gtScore !== null ? (
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums ${
                        row.spotRiskFlagged
                          ? 'bg-warn-bg text-warn-ink'
                          : 'bg-good-bg text-good'
                      }`}
                    >
                      {row.spotRiskFlagged ? (
                        <ShieldAlert size={11} aria-hidden="true" />
                      ) : (
                        <ShieldCheck size={11} aria-hidden="true" />
                      )}
                      GT {row.gtScore.toFixed(0)}
                    </span>
                  ) : null}
                </div>
                <span className="bd-num text-[11px] text-ink-2">
                  24h Vol {formatCompactUsd(row.dayNotionalVolumeUsd)}
                  {row.oiChange24hPct !== null
                    ? ` · OI ${formatPctPoints(row.oiChange24hPct, { digits: 1, signed: true })}`
                    : ''}
                </span>
              </div>
            </div>
          ))}
        </div>

        {/* Desktop Table (>= lg) */}
        <div
          tabIndex={0}
          role="region"
          aria-labelledby={captionId}
          className="bd-table-wrap hidden px-3 py-2 sm:px-5 lg:block"
        >
          <table className="bd-table">
            <caption id={captionId} className="sr-only">
              Long-Tail Solana Perp Scanner across {entries.length} verified SPL perpetual markets
            </caption>
            <thead>
              <tr>
                <th scope="col">Asset</th>
                <th scope="col">Tier</th>
                <th scope="col">Spot / Perp</th>
                <th scope="col">Live APR</th>
                <th scope="col">7d Avg</th>
                <th scope="col">Open Interest</th>
                <th scope="col">24h OI</th>
                <th scope="col">24h Vol</th>
                <th scope="col">Status / Safety</th>
                <th scope="col" className="text-right">
                  Inspect
                </th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((row) => (
                <tr key={row.symbol}>
                  <th scope="row" className="whitespace-nowrap">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[14px] font-bold text-ink">{row.symbol}</span>
                      <span className="text-[12px] text-ink-2">{row.name}</span>
                    </div>
                  </th>
                  <td className="whitespace-nowrap">
                    <span
                      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${
                        row.tier === 'core'
                          ? 'bg-raised text-accent'
                          : row.tier === 'deep_long_tail'
                            ? 'bg-good-bg text-good'
                            : 'bg-canvas text-ink-2 ring-1 ring-line'
                      }`}
                    >
                      {row.tier === 'core'
                        ? 'Core'
                        : row.tier === 'deep_long_tail'
                          ? 'Deep Long-Tail'
                          : 'On-Demand'}
                    </span>
                  </td>
                  <td className="bd-num whitespace-nowrap">
                    <div className="text-[13px] font-medium text-ink">
                      {formatPrice(row.spotMidPrice)}
                    </div>
                    <div className="text-[11px] text-ink-2">
                      Perp {formatPrice(row.perpMarkPrice)} ·{' '}
                      <span className={signedColor(row.basisBps)}>
                        {formatBps(row.basisBps, { signed: true })}
                      </span>
                    </div>
                  </td>
                  <td className={`bd-num whitespace-nowrap font-semibold ${signedColor(row.liveFundingApr)}`}>
                    {formatApr(row.liveFundingApr)}
                  </td>
                  <td className={`bd-num whitespace-nowrap font-medium ${signedColor(row.trailing7dFundingApr)}`}>
                    {row.trailing7dFundingApr !== null ? formatApr(row.trailing7dFundingApr) : EM_DASH}
                  </td>
                  <td className="bd-num whitespace-nowrap font-medium text-ink">
                    {formatCompactUsd(row.openInterestUsd)}
                  </td>
                  <td
                    className={`bd-num whitespace-nowrap ${
                      row.oiChange24hPct !== null && row.oiChange24hPct > 25
                        ? 'font-semibold text-warn'
                        : 'text-ink-2'
                    }`}
                  >
                    {formatPctPoints(row.oiChange24hPct, { digits: 1, signed: true })}
                  </td>
                  <td className="bd-num whitespace-nowrap text-ink-2">
                    {formatCompactUsd(row.dayNotionalVolumeUsd)}
                  </td>
                  <td className="whitespace-nowrap">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {row.verdictLabel ? (
                        <VerdictBadge
                          label={row.verdictLabel}
                          showComputedTag={false}
                        />
                      ) : (
                        <span className="text-[12px] text-ink-2">
                          {row.liveFundingApr !== null && row.liveFundingApr > 0
                            ? 'Positive live carry'
                            : 'Negative live carry'}
                        </span>
                      )}
                      {row.gtScore !== null ? (
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums ${
                            row.spotRiskFlagged
                              ? 'bg-warn-bg text-warn-ink'
                              : 'bg-good-bg text-good'
                          }`}
                          title="GeckoTerminal GT Score (BasisDesk Spot Safety Gate threshold >= 60)"
                        >
                          {row.spotRiskFlagged ? (
                            <ShieldAlert size={11} aria-hidden="true" />
                          ) : (
                            <ShieldCheck size={11} aria-hidden="true" />
                          )}
                          GT {row.gtScore.toFixed(0)}
                        </span>
                      ) : null}
                    </div>
                  </td>
                  <td className="whitespace-nowrap text-right">
                    <Link
                      href={`/asset/${row.symbol}?size=${sizeUsd}&leverage=${leverage}`}
                      className="inline-flex min-h-[36px] items-center rounded-[8px] border border-line-strong px-3 text-[12.5px] font-semibold text-ink transition-colors hover:border-accent hover:bg-raised"
                    >
                      {row.hasDeepQuotes ? 'Inspect' : 'Quote live'}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
