import {
  getApiLedger,
  getCacheTelemetryCounts,
  getJson,
  getRedisClient,
  LEDGER_MAX_ENTRIES,
  REDIS_KEYS,
  type RedisJsonClient,
  type RedisLedgerClient,
} from '@/lib/redis';
import type { ApiLedgerEntry, ApiSource, CoinGeckoWsTelemetry } from '@/lib/types';
import { computeAgeSeconds } from './matrix-service';

export const VALID_API_SOURCES: readonly ApiSource[] = [
  'coingecko',
  'hyperliquid',
  'jupiter',
  'solana_rpc',
] as const;

export const DEFAULT_LEDGER_LIMIT = 200;
export const MIN_LEDGER_LIMIT = 1;
export const MAX_LEDGER_LIMIT = LEDGER_MAX_ENTRIES;

export interface LedgerSummaryStats {
  total: number;
  bySource: Record<ApiSource, number>;
  errorCount: number;
  hitCount: number;
  missCount: number;
  avgLatencyMs: number | null;
}

export interface LedgerCacheTelemetry {
  /** Cumulative lifetime `cacheStatus === 'HIT'` entries (or filtered slice when `?source=` is set). */
  entryHits: number;
  /** Cumulative lifetime server-side Redis hot-cache read hits (`carry:matrix`) via `ledger:cache_stats`. */
  redisReadHits: number;
  /** Cumulative lifetime durable Turso `matrix_snapshot` stale-fallback reads via `ledger:cache_stats`. */
  tursoFallbacks: number;
  /** Cumulative lifetime live upstream API calls (`cacheStatus === 'MISS'`) via `ledger:cache_stats` (or filtered slice when `?source=` is set). */
  upstreamMisses: number;
  /** Combined apples-to-apples cache hit ratio `[0..1]` across hits vs misses + fallbacks. */
  effectiveHitRate: number | null;
  /**
   * Unfiltered web-tier Redis read-cache hit ratio `[0..1]`:
   * `(redisReadHits + entryHits) / (redisReadHits + entryHits + tursoFallbacks)`.
   * Reflects how often user/web requests were served directly from Redis without Turso fallback
   * (separate from background collector upstream polling). `null` when filtered to one upstream source.
   */
  webReadCacheHitRate: number | null;
}

export interface LedgerResponsePayload {
  entries: ApiLedgerEntry[];
  stats: LedgerSummaryStats;
  cacheTelemetry?: LedgerCacheTelemetry;
  wsTelemetry?: CoinGeckoWsTelemetry | null;
  limit: number;
  source: ApiSource | null;
  totalBuffered: number;
  totalMatching: number;
  updatedAt: number;
  ageSeconds: number;
  stale: boolean;
  dataSource: 'redis';
  checkedAt: number;
}

export interface LoadLedgerOptions {
  redis?: RedisLedgerClient;
  limit?: number;
  source?: ApiSource | null;
  nowMs?: number;
}

export type ParsedLedgerSource =
  | { valid: true; source: ApiSource | null }
  | { valid: false; invalidValue: string };

/**
 * Parse and clamp `?limit=` into `[1, 500]`, defaulting to `200` when absent or non-numeric.
 */
export function parseLedgerLimit(raw: string | null): number {
  if (raw === null) {
    return DEFAULT_LEDGER_LIMIT;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return DEFAULT_LEDGER_LIMIT;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_LEDGER_LIMIT;
  }
  return Math.min(MAX_LEDGER_LIMIT, Math.max(MIN_LEDGER_LIMIT, Math.floor(parsed)));
}

/**
 * Validate optional `?source=` query parameter against canonical `ApiSource` values.
 */
export function parseLedgerSource(raw: string | null): ParsedLedgerSource {
  if (raw === null) {
    return { valid: true, source: null };
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized.length === 0) {
    return { valid: true, source: null };
  }
  if ((VALID_API_SOURCES as readonly string[]).includes(normalized)) {
    return { valid: true, source: normalized as ApiSource };
  }
  return { valid: false, invalidValue: raw };
}

export function createEmptyBySource(): Record<ApiSource, number> {
  return {
    coingecko: 0,
    hyperliquid: 0,
    jupiter: 0,
    solana_rpc: 0,
  };
}

export function createEmptyLedgerStats(): LedgerSummaryStats {
  return {
    total: 0,
    bySource: createEmptyBySource(),
    errorCount: 0,
    hitCount: 0,
    missCount: 0,
    avgLatencyMs: null,
  };
}

/**
 * Compute real aggregate statistics over a slice of Redis API ledger entries.
 */
export function computeLedgerStats(
  entries: readonly ApiLedgerEntry[],
): LedgerSummaryStats {
  const bySource = createEmptyBySource();
  let errorCount = 0;
  let hitCount = 0;
  let missCount = 0;
  let latencySum = 0;
  let latencyCount = 0;

  for (const entry of entries) {
    if (entry.source in bySource) {
      bySource[entry.source] += 1;
    }

    if (Boolean(entry.error) || entry.status === 0 || entry.status >= 400) {
      errorCount += 1;
    }

    if (entry.cacheStatus === 'HIT') {
      hitCount += 1;
    } else if (entry.cacheStatus === 'MISS') {
      missCount += 1;
    }

    if (typeof entry.latencyMs === 'number' && Number.isFinite(entry.latencyMs) && entry.latencyMs >= 0) {
      latencySum += entry.latencyMs;
      latencyCount += 1;
    }
  }

  return {
    total: entries.length,
    bySource,
    errorCount,
    hitCount,
    missCount,
    avgLatencyMs:
      latencyCount > 0 ? Number((latencySum / latencyCount).toFixed(2)) : null,
  };
}

/**
 * Read live Redis API ledger (up to 500 entries), apply optional source filter,
 * slice to `limit`, and compute summary stats with explicit freshness timestamps.
 */
export async function loadApiLedger(
  options: LoadLedgerOptions = {},
): Promise<LedgerResponsePayload> {
  const nowMs = options.nowMs ?? Date.now();
  const limit =
    options.limit !== undefined
      ? Math.min(MAX_LEDGER_LIMIT, Math.max(MIN_LEDGER_LIMIT, Math.floor(options.limit)))
      : DEFAULT_LEDGER_LIMIT;
  const source = options.source ?? null;
  const redisClient = options.redis ?? getRedisClient();

  const redisWithGet = redisClient as RedisLedgerClient & Partial<RedisJsonClient>;
  const [allEntries, telemetryCounts, wsTelemetry] = await Promise.all([
    getApiLedger(redisClient, MAX_LEDGER_LIMIT),
    getCacheTelemetryCounts(redisClient),
    typeof redisWithGet.get === 'function'
      ? getJson<CoinGeckoWsTelemetry>(
          redisWithGet as RedisJsonClient,
          REDIS_KEYS.CG_WS_TELEMETRY,
        ).catch(() => null)
      : Promise.resolve(null),
  ]);
  const matching =
    source !== null
      ? allEntries.filter((entry) => entry.source === source)
      : allEntries;
  const entries = matching.slice(0, limit);
  const stats = computeLedgerStats(entries);

  // When unfiltered (`source === null`), compare apples-to-apples lifetime cumulative counters
  // from `ledger:cache_stats` (floored by the buffered list counts for backward compatibility
  // with pre-existing/uncounted entries). When filtered to a single upstream source, use that
  // filtered slice's own hits and misses.
  const allStats = source === null ? computeLedgerStats(allEntries) : stats;
  const entryHits =
    source === null
      ? Math.max(telemetryCounts.entryHits, allStats.hitCount)
      : stats.hitCount;
  const redisReadHits = source === null ? telemetryCounts.redisReadHits : 0;
  const tursoFallbacks = source === null ? telemetryCounts.tursoFallbacks : 0;
  const upstreamMisses =
    source === null
      ? Math.max(telemetryCounts.upstreamMisses, allStats.missCount)
      : stats.missCount;
  const combinedHits = entryHits + redisReadHits;
  const combinedMisses = upstreamMisses + tursoFallbacks;
  const effectiveHitRate =
    combinedHits + combinedMisses > 0
      ? Number((combinedHits / (combinedHits + combinedMisses)).toFixed(4))
      : null;
  const webReadTotal = combinedHits + tursoFallbacks;
  const webReadCacheHitRate =
    source === null && webReadTotal > 0
      ? Number((combinedHits / webReadTotal).toFixed(4))
      : null;

  const cacheTelemetry: LedgerCacheTelemetry = {
    entryHits,
    redisReadHits,
    tursoFallbacks,
    upstreamMisses,
    effectiveHitRate,
    webReadCacheHitRate,
  };

  const newestTs =
    entries.length > 0 && Number.isFinite(entries[0].ts) && entries[0].ts > 0
      ? entries[0].ts
      : nowMs;
  const ageSeconds =
    entries.length > 0 ? computeAgeSeconds(newestTs, nowMs) : 0;

  return {
    entries,
    stats,
    cacheTelemetry,
    wsTelemetry,
    limit,
    source,
    totalBuffered: allEntries.length,
    totalMatching: matching.length,
    updatedAt: newestTs,
    ageSeconds,
    stale: false,
    dataSource: 'redis',
    checkedAt: nowMs,
  };
}
