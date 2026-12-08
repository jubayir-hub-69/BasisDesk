import type { ApiLedgerEntry } from '@/lib/types';
import { LEDGER_MAX_ENTRIES, REDIS_KEYS } from './keys';

export interface RedisLedgerPipeline {
  lpush(key: string, ...elements: string[]): unknown;
  ltrim(key: string, start: number, stop: number): unknown;
  exec(): Promise<[Error | null, unknown][] | null>;
}

export interface RedisLedgerClient {
  pipeline(): RedisLedgerPipeline;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
  hincrby?(key: string, field: string, increment: number): Promise<number>;
  hgetall?(key: string): Promise<Record<string, string>>;
}

export type CacheTelemetryField =
  | 'redis_read_hits'
  | 'turso_fallbacks'
  | 'upstream_misses'
  | 'entry_hits';

export interface RedisCacheTelemetryCounts {
  redisReadHits: number;
  tursoFallbacks: number;
  upstreamMisses: number;
  entryHits: number;
}

/**
 * Best-effort O(1) Redis counter increment tracking cumulative lifetime cache telemetry
 * (`redis_read_hits`, `turso_fallbacks`, `upstream_misses`, `entry_hits`) without evicting
 * upstream collector entries from the 500-entry `ledger` list.
 */
export async function recordCacheTelemetry(
  redis: unknown,
  field: CacheTelemetryField,
  key: string = REDIS_KEYS.CACHE_STATS,
): Promise<void> {
  if (
    typeof redis !== 'object' ||
    redis === null ||
    typeof (redis as { hincrby?: unknown }).hincrby !== 'function'
  ) {
    return;
  }
  try {
    await (redis as { hincrby: (k: string, f: string, inc: number) => Promise<number> }).hincrby(
      key,
      field,
      1,
    );
  } catch {
    // Telemetry counters are strictly best-effort and never fail read routes.
  }
}

/**
 * Read cumulative Redis read-cache hit and Turso fallback counters when supported.
 */
export async function getCacheTelemetryCounts(
  redis: unknown,
  key: string = REDIS_KEYS.CACHE_STATS,
): Promise<RedisCacheTelemetryCounts> {
  if (
    typeof redis !== 'object' ||
    redis === null ||
    typeof (redis as { hgetall?: unknown }).hgetall !== 'function'
  ) {
    return { redisReadHits: 0, tursoFallbacks: 0, upstreamMisses: 0, entryHits: 0 };
  }
  try {
    const raw = await (
      redis as { hgetall: (k: string) => Promise<Record<string, string> | null> }
    ).hgetall(key);
    const parseCount = (val: string | undefined): number => {
      const parsed = Number(val);
      return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
    };
    return {
      redisReadHits: parseCount(raw?.redis_read_hits),
      tursoFallbacks: parseCount(raw?.turso_fallbacks),
      upstreamMisses: parseCount(raw?.upstream_misses),
      entryHits: parseCount(raw?.entry_hits),
    };
  } catch {
    return { redisReadHits: 0, tursoFallbacks: 0, upstreamMisses: 0, entryHits: 0 };
  }
}

/**
 * Atomically prepend an API observability entry to the capped Redis ledger list
 * (`LPUSH ledger <json>` + `LTRIM ledger 0 499` in a single pipeline).
 */
export async function recordApiCall(
  redis: RedisLedgerClient,
  entry: ApiLedgerEntry,
  key: string = REDIS_KEYS.LEDGER,
  maxEntries: number = LEDGER_MAX_ENTRIES,
): Promise<void> {
  if (!Number.isInteger(maxEntries) || maxEntries <= 0) {
    throw new RangeError(`maxEntries must be a positive integer, got ${maxEntries}`);
  }

  const pipeline = redis.pipeline();
  pipeline.lpush(key, JSON.stringify(entry));
  pipeline.ltrim(key, 0, maxEntries - 1);
  const results = await pipeline.exec();

  if (results) {
    for (const [err] of results) {
      if (err) {
        throw err;
      }
    }
  }

  // Keep cumulative lifetime upstream_misses / entry_hits aligned with redis_read_hits
  // and turso_fallbacks in `ledger:cache_stats` so effectiveHitRate never drifts upward
  // as the 500-entry `ledger` list rolls over.
  if (key === REDIS_KEYS.LEDGER) {
    if (entry.cacheStatus === 'MISS') {
      await recordCacheTelemetry(redis, 'upstream_misses');
    } else if (entry.cacheStatus === 'HIT') {
      await recordCacheTelemetry(redis, 'entry_hits');
    }
  }
}

/**
 * Retrieve up to `limit` (default 500) newest API ledger entries (newest first).
 */
export async function getApiLedger(
  redis: RedisLedgerClient,
  limit: number = LEDGER_MAX_ENTRIES,
  key: string = REDIS_KEYS.LEDGER,
): Promise<ApiLedgerEntry[]> {
  if (!Number.isFinite(limit) || limit <= 0) {
    return [];
  }

  const effectiveLimit = Math.min(Math.floor(limit), LEDGER_MAX_ENTRIES);
  const rawEntries = await redis.lrange(key, 0, effectiveLimit - 1);
  const parsed: ApiLedgerEntry[] = [];

  for (const raw of rawEntries) {
    try {
      parsed.push(JSON.parse(raw) as ApiLedgerEntry);
    } catch {
      // Skip corrupted entries without breaking ledger display.
    }
  }

  return parsed;
}
