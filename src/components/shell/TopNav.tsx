'use client';

import Image from 'next/image';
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
  {
    href: '/docs',
    label: 'Docs',
    match: (path) => path.startsWith('/docs'),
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

export function BrandMark({ size = 32 }: { size?: number }) {
  return (
    <Image
      src="/brand/basisdesk-logo-192.png"
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      unoptimized
      priority
      style={{ width: size, height: size }}
      className="block shrink-0 rounded-[9px] object-cover ring-1 ring-[#d4a373]/30"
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
      <div className="bd-wrap flex flex-wrap items-center justify-between gap-x-4 sm:h-[72px] sm:flex-nowrap">
        <Link
          href="/"
          className="order-1 flex min-h-[54px] shrink-0 items-center gap-2.5 rounded-[8px] sm:min-h-[44px]"
          aria-label="BasisDesk — Carry Matrix"
        >
          <BrandMark />
          <span className="text-[18px] font-bold leading-none text-[#e8edf3]">BasisDesk</span>
        </Link>

        <nav
          aria-label="Primary"
          className="order-3 flex w-full items-stretch gap-1 border-t border-[#1f2733]/80 sm:order-2 sm:ml-6 sm:mr-auto sm:h-[72px] sm:w-auto sm:border-t-0"
        >
          {NAV_ITEMS.map((item) => {
            const active = item.match(pathname);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={`flex min-h-[44px] items-center whitespace-nowrap border-b-[3px] px-2.5 text-[14px] transition-colors sm:px-3.5 sm:text-[15px] ${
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

        <div className="order-2 ml-auto flex shrink-0 items-center gap-2.5 sm:order-3 sm:ml-0 sm:gap-[14px]">
          <FeedIndicator feed={feed} />
          {walletSlot ? <div className="flex items-center">{walletSlot}</div> : null}
        </div>
      </div>
    </header>
  );
}

function formatStaleAgeCompact(ageSeconds: number): string {
  const totalMin = Math.max(1, Math.round(ageSeconds / 60));
  if (totalMin >= 120) {
    const hours = Math.round(totalMin / 60);
    return `${hours}h`;
  }
  return `${totalMin}m`;
}

function FeedIndicator({ feed }: { feed: FeedStatus }) {
  const now = useNow(1000);

  if (feed.state === 'connecting') {
    return (
      <span
        className="inline-flex items-center gap-1.5 text-[12px] text-[#9aa7b6] sm:gap-2 sm:text-[13px]"
        role="status"
      >
        Loading…
      </span>
    );
  }

  if (feed.state === 'cold') {
    return (
      <span
        className="inline-flex items-center gap-1.5 text-[12px] text-[#9aa7b6] sm:gap-2 sm:text-[13px]"
        role="status"
        title="The collector has not populated the carry matrix yet"
      >
        <span className="h-2 w-2 shrink-0 rounded-full bg-[#9aa7b6]" aria-hidden="true" />
        <span className="sm:hidden">Waiting</span>
        <span className="hidden sm:inline">Waiting for data</span>
      </span>
    );
  }

  if (feed.state === 'error') {
    return (
      <span
        className="inline-flex items-center gap-1.5 text-[12px] text-[#fbbf24] sm:gap-2 sm:text-[13px]"
        role="status"
        title="Could not reach the BasisDesk API"
      >
        <span className="h-2 w-2 shrink-0 rounded-full bg-[#fbbf24]" aria-hidden="true" />
        <span className="sm:hidden">Offline</span>
        <span className="hidden sm:inline">Feed unavailable</span>
      </span>
    );
  }

  const exact = formatTimestampUtc(feed.updatedAt);

  if (feed.stale || feed.state === 'stale') {
    const ageSeconds =
      now > 0 && feed.updatedAt !== null ? Math.max(0, (now - feed.updatedAt) / 1000) : null;
    const label =
      ageSeconds !== null ? `Data is ${formatStaleAge(ageSeconds)} old` : 'Using saved data';
    const compactLabel =
      ageSeconds !== null ? `Stale · ${formatStaleAgeCompact(ageSeconds)}` : 'Stale';
    const staleTooltip =
      feed.dataSource === 'turso_fallback'
        ? `Turso fallback snapshot · ${exact}`
        : feed.dataSource === 'redis'
          ? `Stale Redis snapshot · ${exact}`
          : `Stale snapshot · ${exact}`;

    return (
      <span
        className="bd-num inline-flex items-center gap-1.5 text-[12px] font-medium text-[#fbbf24] sm:gap-2 sm:text-[13px]"
        role="status"
        title={staleTooltip}
      >
        <span className="h-2 w-2 shrink-0 rounded-full bg-[#fbbf24]" aria-hidden="true" />
        <span className="sm:hidden">{compactLabel}</span>
        <span className="hidden sm:inline">{label}</span>
      </span>
    );
  }

  return (
    <span
      className="inline-flex items-center gap-1.5 text-[12px] text-[#34d399] sm:gap-2 sm:text-[13px]"
      role="status"
      title={`Live from Redis · updated ${exact}`}
    >
      <span className="h-2 w-2 shrink-0 rounded-full bg-[#34d399]" aria-hidden="true" />
      <span className="sm:hidden">Live</span>
      <span className="hidden sm:inline">Live data</span>
    </span>
  );
}
