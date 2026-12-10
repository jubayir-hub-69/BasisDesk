import type { AssetSymbol, TradeSide } from '@/lib/types';

/**
 * Canonical Redis keys for BasisDesk.
 */
export const REDIS_KEYS = {
  CARRY_MATRIX: 'carry:matrix',
  CG_DERIVATIVES: 'cg:derivatives',
  CG_UNDERLYINGS: 'cg:underlyings',
  CG_MEGAFILTER: 'cg:megafilter',
  CG_WS_PRICES: 'cg:ws:prices',
  CG_WS_TELEMETRY: 'cg:ws:telemetry',
  HL_CTX: 'hl:ctx',
  HL_META: 'hl:meta',
  RL_JUP: 'rl:jup',
  RL_JUP_PRIORITY: 'rl:jup:priority',
  LEDGER: 'ledger',
  CACHE_STATS: 'ledger:cache_stats',
} as const;

/**
 * Canonical Redis TTLs (seconds) matching the BasisDesk architecture plan.
 * Note: `rl:jup` has no TTL (token bucket hash), and `ledger` is a capped list.
 */
export const REDIS_TTLS_SEC = {
  CARRY_MATRIX: 1800,
  CG_DERIVATIVES: 60,
  CG_UNDERLYINGS: 60,
  CG_MEGAFILTER: 600,
  CG_SAFETY: 21600,
  CG_WS_PRICES: 120,
  CG_WS_TELEMETRY: 180,
  CG_WALLET_BALANCES: 60,
  HL_CTX: 60,
  HL_META: 3600,
  JUP_QUOTE: 420,
  PCT: 3600,
  FUNDING_7D: 3600,
  ON_DEMAND_ASSET: 180,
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

export function cgSafetyKey(asset: AssetSymbol): string {
  return `cg:safety:${asset}`;
}

export function cgWalletKey(address: string): string {
  return `cg:wallet:${address}`;
}

export function onDemandAssetKey(asset: AssetSymbol): string {
  return `asset:ondemand:${asset}`;
}

export function lockKey(job: string): string {
  return `lock:${job}`;
}
