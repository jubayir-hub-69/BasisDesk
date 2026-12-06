'use client';

import { Activity } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import type { FeedStatus } from './FeedStatus';
import { formatInt, formatRelativeAge, formatTimestampUtc } from './formatters';
import { useNow } from './useNow';

const NAV_ITEMS: ReadonlyArray<{ href: string; label: string; match: (path: string) => boolean }> = [
  {
    href: '/',
    label: 'Carry Matrix',
    match: (path) => path === '/' || path.startsWith('/asset'),
  },
  {
    href: '/blotter',
    label: 'Paper Blotter',
    match: (path) => path.startsWith('/blotter'),
  },
];

export interface TopNavProps {
  feed: FeedStatus;
  ledgerCount: number | null;
  onOpenLedger: () => void;
  /** Reserved slot for the Phase 4 Solana wallet-connect button. */
  walletSlot?: ReactNode;
}

export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="0.5" y="0.5" width="27" height="27" rx="8" fill="rgba(56,189,248,0.08)" stroke="rgba(56,189,248,0.38)" />
      {/* spot leg */}
      <path d="M8 10.5h9.5" stroke="#38BDF8" strokeWidth="2" strokeLinecap="round" />
      {/* perp leg */}
      <path d="M8 17.5h12" stroke="#E7EBF3" strokeWidth="2" strokeLinecap="round" opacity="0.85" />
      {/* basis spread */}
      <path d="M21 8.5v4M21 15.5v4" stroke="#38BDF8" strokeWidth="1.5" strokeLinecap="round" opacity="0.55" />
      <circle cx="21" cy="14" r="1.4" fill="#38BDF8" />
    </svg>
  );
}

export function TopNav({ feed, ledgerCount, onOpenLedger, walletSlot }: TopNavProps) {
  const pathname = usePathname() ?? '/';

  return (
    <header className="sticky top-0 z-40 border-b border-white/[0.07] bg-[#080A0F]/80 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-[1360px] items-center gap-4 px-4 sm:gap-6 sm:px-6">
        <Link
          href="/"
          className="flex shrink-0 items-center gap-2.5 rounded-md outline-offset-4"
          aria-label="BasisDesk — Carry Matrix"
        >
          <BrandMark />
          <span className="flex flex-col leading-none">
            <span className="text-[15px] font-semibold tracking-[-0.01em] text-ink">BasisDesk</span>
            <span className="mt-1 hidden text-[9.5px] font-medium tracking-[0.14em] text-ink-3 lg:block">
              SOLANA CARRY DESK
            </span>
          </span>
        </Link>

        <nav aria-label="Primary" className="flex h-full items-stretch gap-1">
          {NAV_ITEMS.map((item) => {
            const active = item.match(pathname);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={`relative inline-flex items-center px-3 text-[13px] font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                  active ? 'text-ink' : 'text-ink-3 hover:text-ink-2'
                }`}
              >
                {item.label}
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-x-3 bottom-0 h-[2px] rounded-full bg-accent transition-opacity duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    active ? 'opacity-100' : 'opacity-0'
                  }`}
                />
              </Link>
            );
          })}
        </nav>

        <div className="ml-auto flex items-center gap-2 sm:gap-3">
          <FeedIndicator feed={feed} />

          <button
            type="button"
            className="bd-btn"
            onClick={onOpenLedger}
            aria-haspopup="dialog"
            aria-label={
              ledgerCount !== null ? `Open API ledger, ${ledgerCount} buffered calls` : 'Open API ledger'
            }
          >
            <Activity size={14} aria-hidden="true" className="text-ink-2" />
            <span className="hidden sm:inline">API Ledger</span>
            <span className="rounded-full bg-white/[0.07] px-1.5 py-px font-mono text-[10.5px] tabular-nums text-ink-2">
              {ledgerCount !== null ? formatInt(ledgerCount) : '—'}
            </span>
          </button>

          {walletSlot ? <div className="flex items-center">{walletSlot}</div> : null}
        </div>
      </div>
    </header>
  );
}

function FeedIndicator({ feed }: { feed: FeedStatus }) {
  if (feed.state === 'connecting') {
    return (
      <span className="tone-neutral hidden items-center gap-2 text-[12px] text-ink-3 md:inline-flex" role="status">
        <span className="bd-dot" aria-hidden="true" />
        Connecting…
      </span>
    );
  }
  if (feed.state === 'cold') {
    return (
      <span className="tone-neutral bd-pill" role="status" title="The collector has not populated the matrix yet">
        <span className="bd-dot" aria-hidden="true" />
        Awaiting collector
      </span>
    );
  }
  if (feed.state === 'error') {
    return (
      <span className="tone-squeeze bd-pill" role="status" title="Could not reach the BasisDesk API">
        <span className="bd-dot" aria-hidden="true" />
        Feed unavailable
      </span>
    );
  }
  return <FreshnessReadout feed={feed} />;
}

function FreshnessReadout({ feed }: { feed: FeedStatus }) {
  const now = useNow(1000);
  const stale = feed.state === 'stale';
  const exact = formatTimestampUtc(feed.updatedAt);
  const ageLabel =
    now > 0 && feed.updatedAt !== null ? formatRelativeAge(feed.updatedAt, now) : exact;

  if (stale) {
    return (
      <span className="flex items-center gap-2.5" role="status" title={`Last snapshot: ${exact}`}>
        <span className="tone-friction bd-pill">
          <span className="bd-dot" aria-hidden="true" />
          Stale · Turso Fallback
        </span>
        <span className="hidden font-mono text-[12px] tabular-nums text-ink-3 xl:inline">
          Updated {ageLabel}
        </span>
      </span>
    );
  }

  return (
    <span
      className="tone-viable flex items-center gap-2 text-[12px]"
      role="status"
      title={`Live from Redis · last snapshot ${exact}`}
    >
      <span className="bd-dot bd-dot-live" aria-hidden="true" />
      <span className="hidden font-medium text-ink-2 md:inline">Live</span>
      <span className="hidden font-mono tabular-nums text-ink-3 sm:inline">
        Updated {ageLabel}
      </span>
    </span>
  );
}
