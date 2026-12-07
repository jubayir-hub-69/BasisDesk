'use client';

import type { FeedStatus } from './FeedStatus';
import { formatTimestampUtc } from './formatters';

export const COINGECKO_ATTRIBUTION_URL = 'https://www.coingecko.com/en/api';
export const GECKOTERMINAL_URL = 'https://www.geckoterminal.com/';

export const BASISDESK_COMPUTED_DISCLAIMER =
  'Verdicts and estimates are computed by BasisDesk, not CoinGecko, and are not financial advice.';

export interface ComplianceFooterProps {
  feed?: FeedStatus;
  refreshing?: boolean;
  onRefresh?: () => void;
  onOpenLedger?: () => void;
}

/**
 * Global footer matching the clean reference layout:
 *  - Row 1: live/saved feed status + UTC timestamp + Refresh button on left; API Ledger button on right.
 *  - Row 2: quiet CoinGecko API & GeckoTerminal attribution + BasisDesk disclaimer.
 */
export function ComplianceFooter({
  feed,
  refreshing = false,
  onRefresh,
  onOpenLedger,
}: ComplianceFooterProps) {
  const isStale = feed ? feed.stale || feed.state === 'stale' : false;
  const timestamp = feed?.updatedAt ? formatTimestampUtc(feed.updatedAt) : null;

  let statusCopy = 'Checking live feed…';
  if (feed) {
    if (isStale) {
      statusCopy = timestamp
        ? `Live feed unavailable, showing last saved data · ${timestamp}`
        : 'Live feed unavailable, showing last saved data';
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
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-[13px] text-[#9aa7b6]">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="bd-num">{statusCopy}</span>
          {onRefresh ? (
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              className="inline-flex min-h-[44px] cursor-pointer items-center px-1 font-medium text-[#3ea6ff] hover:underline disabled:cursor-not-allowed disabled:opacity-60"
            >
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
          ) : null}
        </div>

        {onOpenLedger ? (
          <button
            type="button"
            onClick={onOpenLedger}
            aria-haspopup="dialog"
            className="inline-flex min-h-[44px] cursor-pointer items-center px-1 text-[13px] font-medium text-[#9aa7b6] transition-colors hover:text-[#e8edf3]"
          >
            API Ledger
          </button>
        ) : null}
      </div>

      <p className="mt-1 text-[12px] leading-relaxed text-[#9aa7b6]">
        <a
          href={COINGECKO_ATTRIBUTION_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[#9aa7b6] underline underline-offset-2 transition-colors hover:text-[#e8edf3]"
        >
          Market &amp; on-chain data provided by CoinGecko API
        </a>
        <span className="mx-1.5" aria-hidden="true">
          ·
        </span>
        <a
          href={GECKOTERMINAL_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[#9aa7b6] underline underline-offset-2 transition-colors hover:text-[#e8edf3]"
        >
          On-chain data provided by GeckoTerminal
        </a>
        <span className="mx-1.5" aria-hidden="true">
          ·
        </span>
        <span>{BASISDESK_COMPUTED_DISCLAIMER}</span>
      </p>
    </footer>
  );
}
