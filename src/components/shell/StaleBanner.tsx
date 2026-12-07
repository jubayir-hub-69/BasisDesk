'use client';

export interface StaleBannerProps {
  /** Snapshot timestamp (epoch ms) of the stale data being displayed. */
  updatedAt: number | null;
  dataSource?: 'redis' | 'turso_fallback' | 'none' | null;
  className?: string;
}

/**
 * Compatibility export: data freshness is now surfaced cleanly via the TopNav
 * freshness chip (`Data is X min old`) and the footer status strip with `Refresh`.
 */
export function StaleBanner(_props: StaleBannerProps) {
  void _props;
  return null;
}
