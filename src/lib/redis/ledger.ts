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
