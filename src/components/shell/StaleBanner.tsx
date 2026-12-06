'use client';

import { TriangleAlert } from 'lucide-react';
import {
  formatAgeSeconds,
  formatTimestampLocal,
  formatTimestampUtc,
} from './formatters';
import { useNow } from './useNow';

export interface StaleBannerProps {
  /** Snapshot timestamp (epoch ms) of the stale data being displayed. */
  updatedAt: number | null;
  dataSource?: 'redis' | 'turso_fallback' | 'none' | null;
  className?: string;
}

/**
 * Shown whenever `data.stale === true` (`dataSource === 'turso_fallback'`).
 * Always discloses the exact data timestamp (UTC + local) and its age.
 */
export function StaleBanner({ updatedAt, dataSource, className = '' }: StaleBannerProps) {
  const now = useNow(1000);
  const ageSeconds =
    now > 0 && updatedAt !== null ? Math.max(0, (now - updatedAt) / 1000) : null;
  const localTime = now > 0 ? formatTimestampLocal(updatedAt) : null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`tone-friction border-b border-[rgba(245,158,11,0.22)] bg-[rgba(245,158,11,0.07)] ${className}`}
    >
      <div className="mx-auto flex max-w-[1360px] flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-2.5 sm:px-6">
        <span className="inline-flex items-center gap-2 text-[12.5px] font-semibold text-tone">
          <TriangleAlert size={14} strokeWidth={2.25} aria-hidden="true" />
          Stale data
          {dataSource === 'turso_fallback' || dataSource === undefined ? (
            <span className="font-medium text-[#fbbf24]/80">· Turso fallback</span>
          ) : null}
        </span>
        <span className="text-[12.5px] leading-snug text-ink-2">
          Live Redis cache is unavailable or expired. Showing the last persisted snapshot — figures may
          lag the market.
        </span>
        <span className="font-mono tabular-nums text-[12px] text-ink-2 sm:ml-auto">
          As of <span className="text-ink">{formatTimestampUtc(updatedAt)}</span>
          {localTime ? <span className="text-ink-3"> · {localTime} local</span> : null}
          {ageSeconds !== null ? (
            <span className="text-tone"> · {formatAgeSeconds(ageSeconds)} old</span>
          ) : null}
        </span>
      </div>
    </div>
  );
}
