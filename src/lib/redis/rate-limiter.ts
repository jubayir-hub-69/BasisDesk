import { REDIS_KEYS } from './keys';

export interface RedisEvalClient {
  eval(
    script: string,
    numkeys: number,
    ...args: (string | number)[]
  ): Promise<unknown>;
}

export interface TokenBucketOptions {
  /** Maximum token capacity (default: 1 for Jupiter's strict 1 RPS limit). */
  capacity?: number;
  /** Token refill rate in tokens per millisecond (default: 1 / 1000 = 1 token/sec). */
  refillRatePerMs?: number;
  /** Token cost of this request (default: 1). */
  cost?: number;
}

export interface TokenConsumeResult {
  allowed: boolean;
  retryAfterMs: number;
  remaining: number;
}

export interface AcquireJupiterTokenOptions extends TokenBucketOptions {
  key?: string;
  /** Maximum total wait time in milliseconds before throwing (default: 15_000). */
  maxWaitMs?: number;
  /** Optional sleep override (defaults to setTimeout). */
  sleep?: (ms: number) => Promise<void>;
}

export interface AcquireJupiterTokenResult {
  acquired: true;
  waitedMs: number;
  attempts: number;
  remaining: number;
}

export class JupiterRateLimitTimeoutError extends Error {
  public readonly key: string;
  public readonly waitedMs: number;
  public readonly retryAfterMs: number;
  public readonly attempts: number;

  constructor(params: {
    key: string;
    waitedMs: number;
    retryAfterMs: number;
    attempts: number;
  }) {
    super(
      `Timed out waiting for Redis rate-limit token on "${params.key}" after ${params.waitedMs}ms (${params.attempts} attempts; retryAfterMs=${params.retryAfterMs})`,
    );
    this.name = 'JupiterRateLimitTimeoutError';
    this.key = params.key;
    this.waitedMs = params.waitedMs;
    this.retryAfterMs = params.retryAfterMs;
    this.attempts = params.attempts;
  }
}

/**
 * Atomic Redis Lua token bucket using Redis server time (`TIME`) so multi-process
 * clocks cannot drift. Stores state as a hash (`tokens`, `last_refill_ms`) with no TTL.
 *
 * KEYS[1] = bucket key (e.g. "rl:jup")
 * ARGV[1] = capacity (number > 0)
 * ARGV[2] = refill_rate_per_ms (number > 0)
 * ARGV[3] = cost (number > 0, <= capacity)
 *
 * Returns: { allowed (0|1), retry_after_ms (int >= 0), remaining_tokens (decimal string) }
 */
export const TOKEN_BUCKET_LUA = `
if redis.replicate_commands then
  redis.replicate_commands()
end

local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refill_rate = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])

local now_parts = redis.call('TIME')
local now_ms = tonumber(now_parts[1]) * 1000 + math.floor(tonumber(now_parts[2]) / 1000)

local state = redis.call('HMGET', key, 'tokens', 'last_refill_ms')
local tokens = tonumber(state[1])
local last_refill_ms = tonumber(state[2])

if tokens == nil or last_refill_ms == nil then
  tokens = capacity
  last_refill_ms = now_ms
else
  local elapsed_ms = math.max(0, now_ms - last_refill_ms)
  tokens = math.min(capacity, tokens + elapsed_ms * refill_rate)
end

if tokens >= cost then
  local remaining = tokens - cost
  redis.call('HSET', key, 'tokens', string.format('%.9f', remaining), 'last_refill_ms', tostring(now_ms))
  return { 1, 0, string.format('%.9f', remaining) }
else
  local deficit = cost - tokens
  local retry_after_ms = math.max(1, math.ceil(deficit / refill_rate))
  return { 0, retry_after_ms, string.format('%.9f', tokens) }
end
`.trim();

const DEFAULT_CAPACITY = 1;
const DEFAULT_REFILL_RATE_PER_MS = 1 / 1000;
const DEFAULT_COST = 1;
const DEFAULT_MAX_WAIT_MS = 15_000;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function validateBucketOptions(capacity: number, refillRatePerMs: number, cost: number): void {
  if (!Number.isFinite(capacity) || capacity <= 0) {
    throw new RangeError(`capacity must be a positive finite number, got ${capacity}`);
  }
  if (!Number.isFinite(refillRatePerMs) || refillRatePerMs <= 0) {
    throw new RangeError(
      `refillRatePerMs must be a positive finite number, got ${refillRatePerMs}`,
    );
  }
  if (!Number.isFinite(cost) || cost <= 0 || cost > capacity) {
    throw new RangeError(
      `cost must be > 0 and <= capacity (${capacity}), got ${cost}`,
    );
  }
}

/**
 * Atomically attempt to consume a token from the Redis token bucket.
 */
export async function tryConsumeToken(
  redis: RedisEvalClient,
  key: string = REDIS_KEYS.RL_JUP,
  opts?: TokenBucketOptions,
): Promise<TokenConsumeResult> {
  const capacity = opts?.capacity ?? DEFAULT_CAPACITY;
  const refillRatePerMs = opts?.refillRatePerMs ?? DEFAULT_REFILL_RATE_PER_MS;
  const cost = opts?.cost ?? DEFAULT_COST;

  validateBucketOptions(capacity, refillRatePerMs, cost);

  const raw = await redis.eval(
    TOKEN_BUCKET_LUA,
    1,
    key,
    String(capacity),
    String(refillRatePerMs),
    String(cost),
  );

  if (!Array.isArray(raw) || raw.length < 3) {
    throw new Error(`Unexpected response from token bucket Lua script: ${String(raw)}`);
  }

  const allowed = Number(raw[0]) === 1;
  const retryAfterMs = Math.max(0, Math.ceil(Number(raw[1])));
  const remaining = Math.max(0, Number(raw[2]));

  return {
    allowed,
    retryAfterMs: allowed ? 0 : Math.max(1, retryAfterMs),
    remaining,
  };
}

/**
 * Wait until a Jupiter rate-limit token is acquired on `rl:jup` (default <= 1 RPS),
 * sleeping `retryAfterMs` between attempts up to `maxWaitMs`.
 * Throws `JupiterRateLimitTimeoutError` if no token is acquired within `maxWaitMs`.
 */
export async function acquireJupiterToken(
  redis: RedisEvalClient,
  opts?: AcquireJupiterTokenOptions,
): Promise<AcquireJupiterTokenResult> {
  const key = opts?.key ?? REDIS_KEYS.RL_JUP;
  const maxWaitMs = opts?.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const sleep = opts?.sleep ?? defaultSleep;

  if (!Number.isFinite(maxWaitMs) || maxWaitMs < 0) {
    throw new RangeError(`maxWaitMs must be a non-negative finite number, got ${maxWaitMs}`);
  }

  const startedAt = Date.now();
  let waitedMs = 0;
  let attempts = 0;

  while (true) {
    attempts += 1;
    const res = await tryConsumeToken(redis, key, opts);
    if (res.allowed) {
      return {
        acquired: true,
        waitedMs,
        attempts,
        remaining: res.remaining,
      };
    }

    const elapsedMs = Math.max(waitedMs, Date.now() - startedAt);
    const remainingBudgetMs = maxWaitMs - elapsedMs;
    if (remainingBudgetMs <= 0) {
      throw new JupiterRateLimitTimeoutError({
        key,
        waitedMs: elapsedMs,
        retryAfterMs: res.retryAfterMs,
        attempts,
      });
    }

    const sleepMs = Math.min(Math.max(1, res.retryAfterMs), remainingBudgetMs);
    await sleep(sleepMs);
    waitedMs += sleepMs;
  }
}
