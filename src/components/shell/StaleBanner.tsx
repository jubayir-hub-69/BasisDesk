'use client';

import { AlertTriangle, RefreshCw } from 'lucide-react';
import { formatAgeSeconds, formatTimestampUtc } from './formatters';
import { useNow } from './useNow';

export interface StaleBannerProps {
  /** Snapshot timestamp (epoch ms) of the stale data being displayed. */
  updatedAt: number | null;
  dataSource?: 'redis' | 'turso_fallback' | 'none' | null;
  refreshing?: boolean;
  onRefresh?: () => void;
  className?: string;
}

/**
 * Visible amber banner rendered across all viewports ONLY when the app is serving
 * stale or Turso fallback snapshots (`stale === true`). Never rendered on live Redis reads.
 */
export function StaleBanner({
  updatedAt,
  dataSource,
  refreshing = false,
  onRefresh,
  className = '',
}: StaleBannerProps) {
  const now = useNow(1000);
  const ageSeconds =
    now > 0 && updatedAt !== null ? Math.max(0, Math.floor((now - updatedAt) / 1000)) : null;
  const exactUtc = formatTimestampUtc(updatedAt);
  const isTursoFallback = dataSource === 'turso_fallback';
  const isRedisStale = dataSource === 'redis';
  const sourceLabel = isTursoFallback
    ? 'Stale data · Turso fallback'
    : isRedisStale
      ? 'Stale data · Redis cache'
      : 'Stale data';
  const ageSuffix = ageSeconds !== null ? ` (${formatAgeSeconds(ageSeconds)} old)` : '';
  const detailText = isTursoFallback
    ? `Live Redis cache expired — showing saved Turso snapshot from ${exactUtc}${ageSuffix}.`
    : isRedisStale
      ? `Cached Redis snapshot is past the live freshness window — showing snapshot from ${exactUtc}${ageSuffix}.`
      : `Showing last saved snapshot from ${exactUtc}${ageSuffix}.`;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`border-b border-[#fbbf24]/30 bg-[#241d0c] text-[#fcd679] ${className}`}
    >
      <div className="bd-wrap flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5 text-[13px]">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="inline-flex items-center gap-1.5 font-semibold text-[#fbbf24]">
            <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
            {sourceLabel}
          </span>
          <span className="bd-num text-[#fcd679]">{detailText}</span>
        </div>

        {onRefresh ? (
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            className="inline-flex min-h-[36px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] border border-[#fbbf24]/40 bg-[#0b0f14]/50 px-3 text-[13px] font-semibold text-[#fcd679] transition-colors hover:border-[#fbbf24] hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCw size={13} className={refreshing ? 'bd-spin' : ''} aria-hidden="true" />
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        ) : null}
      </div>
    </div>
  );
}
