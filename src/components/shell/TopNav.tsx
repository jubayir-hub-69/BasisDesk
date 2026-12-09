'use client';

import Image from 'next/image';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import type { FeedStatus } from './FeedStatus';
import { ThemeToggle } from './ThemeToggle';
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
    <header className="sticky top-0 z-40 border-b border-line bg-canvas">
      <div className="bd-wrap flex flex-wrap items-center justify-between gap-x-2 lg:h-[72px] lg:flex-nowrap lg:gap-x-4">
        <Link
          href="/"
          className="order-1 flex min-h-[50px] shrink-0 items-center gap-2 rounded-[8px] sm:min-h-[52px] sm:gap-2.5 lg:min-h-[44px]"
          aria-label="BasisDesk — Carry Matrix"
        >
          <BrandMark size={28} />
          <span className="text-[16px] font-bold leading-none text-ink sm:text-[18px]">
            BasisDesk
          </span>
        </Link>

        <div className="order-3 flex w-full items-center justify-between gap-1.5 border-t border-line/80 lg:order-2 lg:ml-6 lg:h-[72px] lg:w-auto lg:flex-1 lg:gap-2 lg:border-t-0">
          <nav aria-label="Primary" className="flex h-full items-stretch gap-0 sm:gap-1">
            {NAV_ITEMS.map((item) => {
              const active = item.match(pathname);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={`flex min-h-[42px] items-center whitespace-nowrap border-b-[3px] px-1.5 text-[13px] transition-colors sm:min-h-[44px] sm:px-3.5 sm:text-[15px] ${
                    active
                      ? 'border-accent font-semibold text-ink'
                      : 'border-transparent font-medium text-ink-2 hover:text-ink'
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="flex shrink-0 items-center lg:ml-auto lg:mr-1">
            <ThemeToggle variant="compact" />
          </div>
        </div>

        <div className="order-2 ml-auto flex shrink-0 items-center gap-2 lg:order-3 lg:ml-2 lg:gap-3">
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
        className="inline-flex items-center gap-1.5 text-[12px] text-ink-2 sm:gap-2 sm:text-[13px]"
        role="status"
      >
        Loading…
      </span>
    );
  }

  if (feed.state === 'cold') {
    return (
      <span
        className="inline-flex items-center gap-1.5 text-[12px] text-ink-2 sm:gap-2 sm:text-[13px]"
        role="status"
        title="The collector has not populated the carry matrix yet"
      >
        <span className="h-2 w-2 shrink-0 rounded-full bg-ink-2" aria-hidden="true" />
        <span className="sm:hidden">Waiting</span>
        <span className="hidden sm:inline">Waiting for data</span>
      </span>
    );
  }

  if (feed.state === 'error') {
    return (
      <span
        className="inline-flex items-center gap-1.5 text-[12px] text-warn sm:gap-2 sm:text-[13px]"
        role="status"
        title="Could not reach the BasisDesk API"
      >
        <span className="h-2 w-2 shrink-0 rounded-full bg-warn" aria-hidden="true" />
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
        className="bd-num inline-flex items-center gap-1.5 text-[12px] font-medium text-warn sm:gap-2 sm:text-[13px]"
        role="status"
        title={staleTooltip}
      >
        <span className="h-2 w-2 shrink-0 rounded-full bg-warn" aria-hidden="true" />
        <span className="sm:hidden">{compactLabel}</span>
        <span className="hidden sm:inline">{label}</span>
      </span>
    );
  }

  return (
    <span
      className="inline-flex items-center gap-1.5 text-[12px] text-good sm:gap-2 sm:text-[13px]"
      role="status"
      title={`Live from Redis · updated ${exact}`}
    >
      <span className="h-2 w-2 shrink-0 rounded-full bg-good" aria-hidden="true" />
      <span className="sm:hidden">Live</span>
      <span className="hidden sm:inline">Live data</span>
    </span>
  );
}
