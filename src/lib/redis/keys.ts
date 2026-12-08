import type { AssetSymbol, TradeSide } from '@/lib/types';

/**
 * Canonical Redis keys for BasisDesk.
 */
export const REDIS_KEYS = {
  CARRY_MATRIX: 'carry:matrix',
  CG_DERIVATIVES: 'cg:derivatives',
  CG_UNDERLYINGS: 'cg:underlyings',
  HL_CTX: 'hl:ctx',
  HL_META: 'hl:meta',
  RL_JUP: 'rl:jup',
  LEDGER: 'ledger',
  CACHE_STATS: 'ledger:cache_stats',
} as const;

/**
 * Canonical Redis TTLs (seconds) matching the BasisDesk architecture plan.
 * Note: `rl:jup` has no TTL (token bucket hash), and `ledger` is a capped list.
 */
export const REDIS_TTLS_SEC = {
  CARRY_MATRIX: 120,
  CG_DERIVATIVES: 60,
  CG_UNDERLYINGS: 60,
  HL_CTX: 60,
  HL_META: 3600,
  JUP_QUOTE: 180,
  PCT: 3600,
  FUNDING_7D: 3600,
  LOCK: 30,
} as const;

export const LEDGER_MAX_ENTRIES = 500;

export function jupQuoteKey(
  asset: AssetSymbol,
  sizeUsd: number,
  side: TradeSide,
): string {
  return `jup:quote:${asset}:${sizeUsd}:${side}`;
}

export function pctKey(asset: AssetSymbol): string {
  return `pct:${asset}`;
}

export function funding7dKey(asset: AssetSymbol): string {
  return `funding:7d:${asset}`;
}

export function lockKey(job: string): string {
  return `lock:${job}`;
}
