'use client';

import Image from 'next/image';
import Link from 'next/link';
import type { FeedStatus } from './FeedStatus';
import { formatTimestampUtc } from './formatters';

export const COINGECKO_ATTRIBUTION_URL = 'https://www.coingecko.com/en/api';
export const GECKOTERMINAL_URL = 'https://www.geckoterminal.com/';

export const BASISDESK_COMPUTED_DISCLAIMER =
  'Verdicts and estimates are computed by BasisDesk, not CoinGecko, and are not financial advice.';

export interface ComplianceFooterProps {
  feed?: FeedStatus;
  ledgerCount?: number | null;
  refreshing?: boolean;
  onRefresh?: () => void;
  onOpenLedger?: () => void;
}

/**
 * Global footer matching the clean reference layout:
 *  - Row 1: live/saved feed status + UTC timestamp + Refresh button on left; API Ledger button (+ live count) on right.
 *  - Row 2: official unaltered CoinGecko API & GeckoTerminal brand kit attribution + BasisDesk disclaimer.
 */
export function ComplianceFooter({
  feed,
  ledgerCount = null,
  refreshing = false,
  onRefresh,
  onOpenLedger,
}: ComplianceFooterProps) {
  const isStale = feed ? feed.stale || feed.state === 'stale' : false;
  const timestamp = feed?.updatedAt ? formatTimestampUtc(feed.updatedAt) : null;

  let statusCopy = 'Checking live feed…';
  if (feed) {
    if (isStale) {
      const stalePrefix =
        feed.dataSource === 'turso_fallback'
          ? 'Live Redis cache expired, showing saved Turso snapshot'
          : feed.dataSource === 'redis'
            ? 'Cached Redis snapshot is stale'
            : 'Live feed unavailable, showing last saved data';
      statusCopy = timestamp ? `${stalePrefix} · ${timestamp}` : stalePrefix;
    } else if (feed.state === 'live' && timestamp) {
      statusCopy = `Live feed · Updated ${timestamp}`;
    } else if (feed.state === 'cold') {
      statusCopy = 'Collector has not populated a snapshot yet';
    } else if (feed.state === 'error') {
      statusCopy = 'Live feed unavailable';
    }
  }

  return (
    <footer className="bd-wrap mt-7 pb-10">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-[13px] text-ink-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="bd-num">{statusCopy}</span>
          {onRefresh ? (
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              className="inline-flex min-h-[44px] cursor-pointer items-center px-1 font-medium text-accent hover:underline disabled:cursor-not-allowed disabled:opacity-60"
            >
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Link
            href="/docs"
            className="inline-flex min-h-[44px] items-center px-1 text-[13px] font-medium text-ink-2 transition-colors hover:text-ink"
          >
            Docs
          </Link>
          {onOpenLedger ? (
            <button
              type="button"
              onClick={onOpenLedger}
              aria-haspopup="dialog"
              className="bd-num inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 px-1 text-[13px] font-medium text-ink-2 transition-colors hover:text-ink"
            >
              <span>API Ledger</span>
              {typeof ledgerCount === 'number' && ledgerCount > 0 ? (
                <span className="rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] font-semibold text-ink">
                  {ledgerCount.toLocaleString('en-US')}
                </span>
              ) : null}
            </button>
          ) : null}
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-3 text-[12px] leading-relaxed text-ink-2">
        <a
          href={`${COINGECKO_ATTRIBUTION_URL}?utm_source=basisdesk&utm_medium=referral`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-[28px] items-center gap-2 text-ink-2 transition-colors hover:text-ink"
        >
          <span>Data provided by</span>
          <span className="bd-brand-badge">
            <Image
              src="/brands/coingecko-api-dark.svg"
              alt="CoinGecko API"
              width={99}
              height={18}
              loading="eager"
              unoptimized
              className="h-[18px] w-[99px] shrink-0"
            />
          </span>
        </a>
        <span aria-hidden="true">·</span>
        <a
          href={`${GECKOTERMINAL_URL}?utm_source=basisdesk&utm_medium=referral`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-[28px] items-center gap-2 text-ink-2 transition-colors hover:text-ink"
        >
          <span>On-chain data provided by</span>
          <span className="bd-brand-badge">
            <Image
              src="/brands/geckoterminal-dark.svg"
              alt="GeckoTerminal"
              width={94}
              height={18}
              loading="eager"
              unoptimized
              className="h-[18px] w-[94px] shrink-0"
            />
          </span>
        </a>
        <span aria-hidden="true">·</span>
        <span>{BASISDESK_COMPUTED_DISCLAIMER}</span>
      </div>
    </footer>
  );
}
