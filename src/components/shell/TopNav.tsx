'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import type { FeedStatus } from './FeedStatus';
import { formatTimestampUtc } from './formatters';
import { useNow } from './useNow';

const NAV_ITEMS: ReadonlyArray<{ href: string; label: string; match: (path: string) => boolean }> = [
  {
    href: '/',
    label: 'Carry Matrix',
    match: (path) => path === '/' || path.startsWith('/asset'),
  },
  {
    href: '/blotter',
    label: 'Paper Trading',
    match: (path) => path.startsWith('/blotter'),
  },
];

export interface TopNavProps {
  feed: FeedStatus;
  /** Retained in props for backward compatibility (API Ledger now opens from the footer). */
  ledgerCount?: number | null;
  onOpenLedger?: () => void;
  /** Right-aligned Solana wallet button slot. */
  walletSlot?: ReactNode;
}

export function BrandMark({ size = 30 }: { size?: number }) {
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size, borderRadius: 9, backgroundColor: '#3ea6ff' }}
      className="block shrink-0"
    />
  );
}

function formatStaleAge(ageSeconds: number): string {
  const totalMin = Math.max(1, Math.round(ageSeconds / 60));
  if (totalMin >= 120) {
    const hours = Math.round(totalMin / 60);
    return `${hours} hr`;
  }
  return `${totalMin} min`;
}

export function TopNav({ feed, walletSlot }: TopNavProps) {
  const pathname = usePathname() ?? '/';

  return (
    <header className="sticky top-0 z-40 border-b border-[#1f2733] bg-[#0b0f14]">
      <div className="bd-wrap flex min-h-[72px] flex-wrap items-stretch justify-between gap-x-4 gap-y-1 sm:h-[72px] sm:flex-nowrap">
        <div className="flex min-w-0 items-stretch gap-4 sm:gap-9">
          <Link
            href="/"
            className="flex min-h-[44px] shrink-0 items-center gap-2.5 rounded-[8px]"
            aria-label="BasisDesk — Carry Matrix"
          >
            <BrandMark />
            <span className="text-[18px] font-bold leading-none text-[#e8edf3]">BasisDesk</span>
          </Link>

          <nav aria-label="Primary" className="flex items-stretch gap-1">
            {NAV_ITEMS.map((item) => {
              const active = item.match(pathname);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={`flex min-h-[44px] items-center whitespace-nowrap border-b-[3px] px-2 text-[14px] transition-colors sm:px-3.5 sm:text-[15px] ${
                    active
                      ? 'border-[#3ea6ff] font-semibold text-white'
                      : 'border-transparent font-medium text-[#9aa7b6] hover:text-[#e8edf3]'
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-3 sm:ml-0 sm:gap-[14px]">
          <FeedIndicator feed={feed} />
          {walletSlot ? <div className="flex items-center">{walletSlot}</div> : null}
        </div>
      </div>
    </header>
  );
}

function FeedIndicator({ feed }: { feed: FeedStatus }) {
  const now = useNow(1000);

  if (feed.state === 'connecting') {
    return (
      <span
        className="hidden items-center gap-2 text-[13px] text-[#9aa7b6] md:inline-flex"
        role="status"
      >
        Loading…
      </span>
    );
  }

  if (feed.state === 'cold') {
    return (
      <span
        className="hidden items-center gap-2 text-[13px] text-[#9aa7b6] sm:inline-flex"
        role="status"
        title="The collector has not populated the carry matrix yet"
      >
        <span className="h-2 w-2 rounded-full bg-[#9aa7b6]" aria-hidden="true" />
        Waiting for data
      </span>
    );
  }

  if (feed.state === 'error') {
    return (
      <span
        className="hidden items-center gap-2 text-[13px] text-[#fbbf24] sm:inline-flex"
        role="status"
        title="Could not reach the BasisDesk API"
      >
        <span className="h-2 w-2 rounded-full bg-[#fbbf24]" aria-hidden="true" />
        Feed unavailable
      </span>
    );
  }

  const exact = formatTimestampUtc(feed.updatedAt);

  if (feed.stale || feed.state === 'stale') {
    const ageSeconds =
      now > 0 && feed.updatedAt !== null ? Math.max(0, (now - feed.updatedAt) / 1000) : null;
    const label =
      ageSeconds !== null ? `Data is ${formatStaleAge(ageSeconds)} old` : 'Using saved data';

    return (
      <span
        className="bd-num hidden items-center gap-2 text-[13px] text-[#fbbf24] sm:inline-flex"
        role="status"
        title={`Last saved snapshot: ${exact}`}
      >
        <span className="h-2 w-2 shrink-0 rounded-full bg-[#fbbf24]" aria-hidden="true" />
        {label}
      </span>
    );
  }

  return (
    <span
      className="hidden items-center gap-2 text-[13px] text-[#34d399] sm:inline-flex"
      role="status"
      title={`Live from Redis · updated ${exact}`}
    >
      <span className="h-2 w-2 shrink-0 rounded-full bg-[#34d399]" aria-hidden="true" />
      Live data
    </span>
  );
}
