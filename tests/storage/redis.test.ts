import crypto from 'node:crypto';
import type Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  acquireJupiterToken,
  acquireLock,
  createRedisClient,
  funding7dKey,
  getApiLedger,
  getCacheTelemetryCounts,
  getJson,
  getJsonBatch,
  JupiterRateLimitTimeoutError,
  jupQuoteKey,
  LEDGER_MAX_ENTRIES,
  lockKey,
  pctKey,
  pingRedis,
  recordApiCall,
  REDIS_KEYS,
  REDIS_TTLS_SEC,
  RELEASE_LOCK_LUA,
  releaseLock,
  setJson,
  TOKEN_BUCKET_LUA,
  tryConsumeToken,
  withSingleFlightLock,
  type RedisEvalClient,
  type RedisJsonClient,
  type RedisLedgerClient,
  type RedisLedgerPipeline,
  type RedisLockClient,
} from '@/lib/redis';
import type { ApiLedgerEntry } from '@/lib/types';

/**
 * Verified in-memory Redis test adapter that enforces exact command & Lua script
 * contracts (including Redis server-time `TIME` token bucket and compare-and-delete lock).
 * Used ONLY in tests for deterministic virtual-clock tests and when local Redis is offline.
 */
class VerifiedFakeRedis
  implements RedisJsonClient, RedisEvalClient, RedisLockClient, RedisLedgerClient
{
  public nowMs: number;
  private readonly strings = new Map<string, { value: string; expiresAtMs: number | null }>();
  private readonly hashes = new Map<string, Map<string, string>>();
  private readonly lists = new Map<string, string[]>();

  constructor(initialNowMs = 1_750_000_000_000) {
    this.nowMs = initialNowMs;
  }

  public advanceTime(ms: number): void {
    this.nowMs += ms;
  }

  private pruneIfExpired(key: string): void {
    const entry = this.strings.get(key);
    if (entry && entry.expiresAtMs !== null && this.nowMs >= entry.expiresAtMs) {
      this.strings.delete(key);
    }
  }

  public async get(key: string): Promise<string | null> {
    this.pruneIfExpired(key);
    return this.strings.get(key)?.value ?? null;
  }

  public async set(
    key: string,
    value: string,
    mode?: 'EX' | 'PX',
    ttl?: number,
    nx?: 'NX',
  ): Promise<string | null> {
    this.pruneIfExpired(key);

    if (nx === 'NX' && this.strings.has(key)) {
      return null;
    }

    let expiresAtMs: number | null = null;
    if (mode === 'EX' && ttl !== undefined) {
      expiresAtMs = this.nowMs + ttl * 1000;
    } else if (mode === 'PX' && ttl !== undefined) {
      expiresAtMs = this.nowMs + ttl;
    }

    this.strings.set(key, { value, expiresAtMs });
    return 'OK';
  }

  public async eval(
    script: string,
    numkeys: number,
    ...args: (string | number)[]
  ): Promise<unknown> {
    if (script === TOKEN_BUCKET_LUA) {
      if (numkeys !== 1) {
        throw new Error(`Expected numkeys=1 for TOKEN_BUCKET_LUA, got ${numkeys}`);
      }
      const key = String(args[0]);
      const capacity = Number(args[1]);
      const refillRate = Number(args[2]);
      const cost = Number(args[3]);

      const state = this.hashes.get(key);
      let tokens = state ? Number(state.get('tokens')) : Number.NaN;
      let lastRefillMs = state ? Number(state.get('last_refill_ms')) : Number.NaN;

      if (!Number.isFinite(tokens) || !Number.isFinite(lastRefillMs)) {
        tokens = capacity;
        lastRefillMs = this.nowMs;
      } else {
        const elapsedMs = Math.max(0, this.nowMs - lastRefillMs);
        tokens = Math.min(capacity, tokens + elapsedMs * refillRate);
      }

      if (tokens >= cost) {
        const remaining = tokens - cost;
        const hash = state ?? new Map<string, string>();
        hash.set('tokens', remaining.toFixed(9));
        hash.set('last_refill_ms', String(this.nowMs));
        this.hashes.set(key, hash);
        return [1, 0, remaining.toFixed(9)];
      }

      const deficit = cost - tokens;
      const retryAfterMs = Math.max(1, Math.ceil(deficit / refillRate));
      return [0, retryAfterMs, tokens.toFixed(9)];
    }

    if (script === RELEASE_LOCK_LUA) {
      if (numkeys !== 1) {
        throw new Error(`Expected numkeys=1 for RELEASE_LOCK_LUA, got ${numkeys}`);
      }
      const key = String(args[0]);
      const token = String(args[1]);
      this.pruneIfExpired(key);
      const current = this.strings.get(key)?.value;
      if (current === token) {
        this.strings.delete(key);
        return 1;
      }
      return 0;
    }

    throw new Error('Unexpected Lua script passed to eval');
  }

  public pipeline(): RedisLedgerPipeline {
    const ops: Array<() => unknown> = [];
    const lists = this.lists;

    const pipe: RedisLedgerPipeline = {
      lpush(key: string, ...elements: string[]) {
        ops.push(() => {
          const list = lists.get(key) ?? [];
          for (const el of elements) {
            list.unshift(el);
          }
          lists.set(key, list);
          return list.length;
        });
        return pipe;
      },
      ltrim(key: string, start: number, stop: number) {
        ops.push(() => {
          const list = lists.get(key) ?? [];
          const trimmed = list.slice(start, stop + 1);
          lists.set(key, trimmed);
          return 'OK';
        });
        return pipe;
      },
      async exec(): Promise<[Error | null, unknown][]> {
        return ops.map((op) => [null, op()]);
      },
    };
    return pipe;
  }

  public async lrange(key: string, start: number, stop: number): Promise<string[]> {
    const list = this.lists.get(key) ?? [];
    if (stop < 0) {
      const end = list.length + stop + 1;
      return list.slice(start, end);
    }
    return list.slice(start, stop + 1);
  }

  public async hincrby(key: string, field: string, increment: number): Promise<number> {
    let hash = this.hashes.get(key);
    if (!hash) {
      hash = new Map<string, string>();
      this.hashes.set(key, hash);
    }
    const next = Number(hash.get(field) ?? 0) + increment;
    hash.set(field, String(next));
    return next;
  }

  public async hgetall(key: string): Promise<Record<string, string>> {
    const hash = this.hashes.get(key);
    if (!hash) {
      return {};
    }
    return Object.fromEntries(hash.entries());
  }
}

function makeLedgerEntry(index: number): ApiLedgerEntry {
  return {
    ts: 1_750_000_000_000 + index * 1000,
    source: index % 2 === 0 ? 'jupiter' : 'hyperliquid',
    endpoint: index % 2 === 0 ? '/swap/v2/order' : '/info',
    status: 200,
    latencyMs: 42 + (index % 50),
    cacheStatus: index % 3 === 0 ? 'HIT' : 'MISS',
  };
}

describe('Redis key builders, TTLs, and Lua script contracts', () => {
  it('defines exact canonical keys, TTL constants, and ledger cap', () => {
    expect(REDIS_KEYS.CARRY_MATRIX).toBe('carry:matrix');
    expect(REDIS_KEYS.CG_DERIVATIVES).toBe('cg:derivatives');
    expect(REDIS_KEYS.CG_UNDERLYINGS).toBe('cg:underlyings');
    expect(REDIS_KEYS.HL_CTX).toBe('hl:ctx');
    expect(REDIS_KEYS.HL_META).toBe('hl:meta');
    expect(REDIS_KEYS.RL_JUP).toBe('rl:jup');
    expect(REDIS_KEYS.LEDGER).toBe('ledger');

    expect(jupQuoteKey('SOL', 10000, 'buy')).toBe('jup:quote:SOL:10000:buy');
    expect(jupQuoteKey('BONK', 50000, 'sell')).toBe('jup:quote:BONK:50000:sell');
    expect(pctKey('WIF')).toBe('pct:WIF');
    expect(funding7dKey('SOL')).toBe('funding:7d:SOL');
    expect(lockKey('collect-matrix')).toBe('lock:collect-matrix');

    expect(REDIS_TTLS_SEC.CARRY_MATRIX).toBe(1800);
    expect(REDIS_TTLS_SEC.CG_DERIVATIVES).toBe(60);
    expect(REDIS_TTLS_SEC.CG_UNDERLYINGS).toBe(60);
    expect(REDIS_TTLS_SEC.HL_CTX).toBe(60);
    expect(REDIS_TTLS_SEC.HL_META).toBe(3600);
    expect(REDIS_TTLS_SEC.JUP_QUOTE).toBe(420);
    expect(REDIS_TTLS_SEC.PCT).toBe(3600);
    expect(REDIS_TTLS_SEC.FUNDING_7D).toBe(3600);
    expect(REDIS_TTLS_SEC.LOCK).toBe(30);
    expect(LEDGER_MAX_ENTRIES).toBe(500);
  });

  it('uses Redis server TIME and hash storage with no TTL in TOKEN_BUCKET_LUA', () => {
    expect(TOKEN_BUCKET_LUA).toContain("redis.call('TIME')");
    expect(TOKEN_BUCKET_LUA).toContain("redis.call('HMGET'");
    expect(TOKEN_BUCKET_LUA).toContain("redis.call('HSET'");
    expect(TOKEN_BUCKET_LUA).toContain('redis.replicate_commands');
    expect(TOKEN_BUCKET_LUA).not.toMatch(/EXPIRE|PEXPIRE/i);
  });

  it('uses atomic GET-compare-DEL in RELEASE_LOCK_LUA', () => {
    expect(RELEASE_LOCK_LUA).toContain("redis.call('GET', KEYS[1]) == ARGV[1]");
    expect(RELEASE_LOCK_LUA).toContain("redis.call('DEL', KEYS[1])");
  });
});

describe('Redis primitives (deterministic contract & virtual-clock verification)', () => {
  it('stores and retrieves JSON values with TTL expiration and safe corrupt-JSON fallback', async () => {
    const redis = new VerifiedFakeRedis();

    expect(await getJson(redis, 'missing')).toBeNull();

    await setJson(redis, REDIS_KEYS.CARRY_MATRIX, { updatedAt: 123, ok: true }, 120);
    expect(await getJson(redis, REDIS_KEYS.CARRY_MATRIX)).toEqual({ updatedAt: 123, ok: true });

    // Still present before TTL expires
    redis.advanceTime(119_000);
    expect(await getJson(redis, REDIS_KEYS.CARRY_MATRIX)).toEqual({ updatedAt: 123, ok: true });

    // Expired at 120s
    redis.advanceTime(1_000);
    expect(await getJson(redis, REDIS_KEYS.CARRY_MATRIX)).toBeNull();

    // Corrupt JSON returns null instead of crashing
    await redis.set('corrupt', '{not-json');
    expect(await getJson(redis, 'corrupt')).toBeNull();

    // Invalid TTL rejected
    await expect(setJson(redis, 'bad-ttl', { a: 1 }, 0)).rejects.toThrow(RangeError);
  });

  it('batches multi-key reads through a single MGET round-trip and falls back cleanly when mget is absent', async () => {
    const redis = new VerifiedFakeRedis();
    await setJson(redis, 'k:1', { a: 1 }, 60);
    await setJson(redis, 'k:2', { b: 2 }, 60);
    await redis.set('k:bad', '{broken');

    let mgetCalls = 0;
    const mgetClient: RedisJsonClient = {
      get: (key) => redis.get(key),
      set: (key, val, mode?: 'EX', ttl?: number) =>
        mode && ttl !== undefined ? redis.set(key, val, mode, ttl) : redis.set(key, val),
      async mget(...keys: string[]) {
        mgetCalls += 1;
        return Promise.all(keys.map((k) => redis.get(k)));
      },
    };

    const mgetResult = await getJsonBatch<{ a?: number; b?: number }>(mgetClient, [
      'k:1',
      'k:missing',
      'k:2',
      'k:bad',
    ]);
    expect(mgetCalls).toBe(1);
    expect(mgetResult).toEqual([{ a: 1 }, null, { b: 2 }, null]);

    // Fallback when mock client does not implement mget
    const fallbackResult = await getJsonBatch<{ a?: number; b?: number }>(redis, [
      'k:1',
      'k:missing',
      'k:2',
    ]);
    expect(fallbackResult).toEqual([{ a: 1 }, null, { b: 2 }]);
  });

  it('enforces strictly <= 1 req/sec token bucket and wait-loop acquisition', async () => {
    const redis = new VerifiedFakeRedis();

    // First request consumes the 1 token immediately
    const first = await tryConsumeToken(redis, REDIS_KEYS.RL_JUP);
    expect(first).toEqual({ allowed: true, retryAfterMs: 0, remaining: 0 });

    // Immediate second request is denied with ~1000ms retryAfterMs
    const second = await tryConsumeToken(redis, REDIS_KEYS.RL_JUP);
    expect(second.allowed).toBe(false);
    expect(second.retryAfterMs).toBe(1000);

    // After 400ms, still denied with 600ms remaining
    redis.advanceTime(400);
    const third = await tryConsumeToken(redis, REDIS_KEYS.RL_JUP);
    expect(third.allowed).toBe(false);
    expect(third.retryAfterMs).toBe(600);

    // After another 600ms (total 1000ms), allowed again
    redis.advanceTime(600);
    const fourth = await tryConsumeToken(redis, REDIS_KEYS.RL_JUP);
    expect(fourth.allowed).toBe(true);
    expect(fourth.retryAfterMs).toBe(0);
    expect(fourth.remaining).toBe(0);

    // acquireJupiterToken waits via sleep(retryAfterMs) until refilled
    const sleepCalls: number[] = [];
    const acquired = await acquireJupiterToken(redis, {
      key: REDIS_KEYS.RL_JUP,
      maxWaitMs: 5_000,
      sleep: async (ms) => {
        sleepCalls.push(ms);
        redis.advanceTime(ms);
      },
    });
    expect(acquired.acquired).toBe(true);
    expect(acquired.attempts).toBe(2);
    expect(sleepCalls).toEqual([1000]);

    // Timeout throws JupiterRateLimitTimeoutError when maxWaitMs is exceeded
    await expect(
      acquireJupiterToken(redis, {
        key: REDIS_KEYS.RL_JUP,
        maxWaitMs: 250,
        sleep: async (ms) => {
          redis.advanceTime(ms);
        },
      }),
    ).rejects.toThrow(JupiterRateLimitTimeoutError);
  });

  it('enforces distributed lock ownership, contention, expiry, and single-flight execution', async () => {
    const redis = new VerifiedFakeRedis();

    const token1 = await acquireLock(redis, 'collector', 30_000);
    expect(token1).toBeTruthy();

    // Contention: second caller cannot acquire while lock is held
    const token2 = await acquireLock(redis, 'collector', 30_000);
    expect(token2).toBeNull();

    // Wrong token cannot release the lock
    expect(await releaseLock(redis, 'collector', 'wrong-token')).toBe(false);
    expect(await acquireLock(redis, 'collector', 30_000)).toBeNull();

    // Correct token releases cleanly
    expect(await releaseLock(redis, 'collector', token1!)).toBe(true);
    expect(await releaseLock(redis, 'collector', token1!)).toBe(false);

    // Expired lock can be re-acquired by another worker
    const expiringToken = await acquireLock(redis, 'collector', 5_000);
    expect(expiringToken).toBeTruthy();
    redis.advanceTime(5_000);
    const nextToken = await acquireLock(redis, 'collector', 5_000);
    expect(nextToken).toBeTruthy();
    expect(nextToken).not.toBe(expiringToken);
    await releaseLock(redis, 'collector', nextToken!);

    // withSingleFlightLock blocks overlapping runs and releases even on error
    let runs = 0;
    const sf1 = await withSingleFlightLock(redis, 'job-a', async () => {
      runs += 1;
      // Concurrent attempt while inside lock must see acquired=false
      const concurrent = await withSingleFlightLock(redis, 'job-a', async () => {
        runs += 1;
        return 'should-not-run';
      });
      expect(concurrent).toEqual({ acquired: false });
      return 'ok-result';
    });
    expect(sf1).toEqual({ acquired: true, result: 'ok-result' });
    expect(runs).toBe(1);

    // Lock is released when fn throws, and original error propagates
    await expect(
      withSingleFlightLock(redis, 'job-a', async () => {
        throw new Error('upstream failure');
      }),
    ).rejects.toThrow('upstream failure');

    // Lock must be free again immediately after error
    const reacquired = await acquireLock(redis, 'job-a', 30_000);
    expect(reacquired).toBeTruthy();
    await releaseLock(redis, 'job-a', reacquired!);
  });

  it('caps the API call ledger strictly at 500 entries newest-first', async () => {
    const redis = new VerifiedFakeRedis();

    for (let i = 1; i <= 525; i++) {
      await recordApiCall(redis, makeLedgerEntry(i));
    }

    const full = await getApiLedger(redis);
    expect(full).toHaveLength(LEDGER_MAX_ENTRIES);
    // Newest entry (525) is first; oldest retained entry is 26 (525 - 500 + 1)
    expect(full[0]?.ts).toBe(makeLedgerEntry(525).ts);
    expect(full[499]?.ts).toBe(makeLedgerEntry(26).ts);

    const top10 = await getApiLedger(redis, 10);
    expect(top10).toHaveLength(10);
    expect(top10[0]?.ts).toBe(makeLedgerEntry(525).ts);
    expect(top10[9]?.ts).toBe(makeLedgerEntry(516).ts);

    expect(await getApiLedger(redis, 0)).toEqual([]);

    // Cumulative telemetry tracks all 525 recorded calls even though ledger list rolled over at 500
    const telemetry = await getCacheTelemetryCounts(redis);
    expect(telemetry.entryHits).toBe(175); // indices divisible by 3 in 1..525
    expect(telemetry.upstreamMisses).toBe(350); // remaining 350 MISS entries
  });
});

describe('Live Redis integration (runs against REDIS_URL when reachable)', () => {
  const runId = crypto.randomBytes(6).toString('hex');
  const prefix = `basisdesk:test:${runId}`;
  let liveClient: Redis | null = null;
  let liveAvailable = false;
  const createdKeys: string[] = [];

  beforeAll(async () => {
    const client = createRedisClient({
      connectTimeoutMs: 5_000,
      maxReconnectRetries: 0,
      maxRetriesPerRequest: 1,
    });
    const ok = await pingRedis(client, 5_000);
    if (ok) {
      liveClient = client;
      liveAvailable = true;
    } else {
      client.disconnect();
    }
  }, 15_000);

  afterAll(async () => {
    if (liveClient) {
      try {
        if (createdKeys.length > 0) {
          await liveClient.del(...createdKeys);
        }
      } finally {
        await liveClient.quit();
      }
    }
  }, 15_000);

  it(
    'executes JSON cache, Lua token bucket, distributed locks, and 500-cap ledger against live Redis if running',
    async () => {
      if (!liveAvailable || !liveClient) {
        // Live Redis is not running locally; contract & Lua verification already ran above.
        expect(liveAvailable).toBe(false);
        return;
      }

      const jsonKey = `${prefix}:json`;
      const rlKey = `${prefix}:rl:jup`;
      const jobName = `${prefix}:job`;
      const ledgerKey = `${prefix}:ledger`;
      createdKeys.push(jsonKey, rlKey, lockKey(jobName), ledgerKey);

      // 1. JSON cache with TTL
      await setJson(liveClient, jsonKey, { hello: 'basisdesk' }, 30);
      expect(await getJson(liveClient, jsonKey)).toEqual({ hello: 'basisdesk' });

      // 2. Lua token bucket using real Redis TIME (1.5s refill window accommodates remote TLS RTT)
      const first = await tryConsumeToken(liveClient, rlKey, {
        capacity: 1,
        refillRatePerMs: 1 / 1_500,
        cost: 1,
      });
      expect(first.allowed).toBe(true);

      const immediate = await tryConsumeToken(liveClient, rlKey, {
        capacity: 1,
        refillRatePerMs: 1 / 1_500,
        cost: 1,
      });
      expect(immediate.allowed).toBe(false);
      expect(immediate.retryAfterMs).toBeGreaterThan(0);

      const waited = await acquireJupiterToken(liveClient, {
        key: rlKey,
        capacity: 1,
        refillRatePerMs: 1 / 1_500,
        cost: 1,
        maxWaitMs: 5_000,
      });
      expect(waited.acquired).toBe(true);
      expect(waited.attempts).toBeGreaterThanOrEqual(2);

      // 3. Distributed lock contention + Lua compare-and-delete
      const token = await acquireLock(liveClient, jobName, 10_000);
      expect(token).toBeTruthy();
      expect(await acquireLock(liveClient, jobName, 10_000)).toBeNull();
      expect(await releaseLock(liveClient, jobName, 'not-the-owner')).toBe(false);
      expect(await releaseLock(liveClient, jobName, token!)).toBe(true);

      // 4. Ledger cap at 500 entries (seed 498 in 1 RTT, then verify recordApiCall LTRIM 0 499)
      const seedEntries: string[] = [];
      for (let i = 498; i >= 1; i--) {
        seedEntries.push(JSON.stringify(makeLedgerEntry(i)));
      }
      await liveClient.rpush(ledgerKey, ...seedEntries);
      for (let i = 499; i <= 503; i++) {
        await recordApiCall(liveClient, makeLedgerEntry(i), ledgerKey);
      }
      const entries = await getApiLedger(liveClient, 500, ledgerKey);
      expect(entries).toHaveLength(500);
      expect(entries[0]?.ts).toBe(makeLedgerEntry(503).ts);
      expect(entries[499]?.ts).toBe(makeLedgerEntry(4).ts);
    },
    25_000,
  );
});
