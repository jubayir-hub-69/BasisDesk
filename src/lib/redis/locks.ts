import crypto from 'node:crypto';
import { lockKey, REDIS_TTLS_SEC } from './keys';
import type { RedisEvalClient } from './rate-limiter';

export interface RedisLockClient extends RedisEvalClient {
  set(
    key: string,
    value: string,
    pxToken: 'PX',
    ttlMs: number,
    nxToken: 'NX',
  ): Promise<string | null>;
}

export interface SingleFlightResult<T> {
  acquired: boolean;
  result?: T;
}

const DEFAULT_LOCK_TTL_MS = REDIS_TTLS_SEC.LOCK * 1000;

/**
 * Atomic compare-and-delete Lua script so a lock holder can only release its own lock token.
 *
 * KEYS[1] = lock key
 * ARGV[1] = owner token
 *
 * Returns: 1 if deleted, 0 otherwise.
 */
export const RELEASE_LOCK_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`.trim();

/**
 * Acquire a distributed lock at `lock:${job}` using `SET key token PX ttlMs NX`.
 * Returns the random UUID owner token if acquired, or `null` if already held.
 */
export async function acquireLock(
  redis: RedisLockClient,
  job: string,
  ttlMs: number = DEFAULT_LOCK_TTL_MS,
): Promise<string | null> {
  if (!job.trim()) {
    throw new Error('Lock job name must be non-empty');
  }
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new RangeError(`ttlMs must be a positive finite number, got ${ttlMs}`);
  }

  const token = crypto.randomUUID();
  const result = await redis.set(lockKey(job), token, 'PX', Math.ceil(ttlMs), 'NX');
  return result === 'OK' ? token : null;
}

/**
 * Release the lock at `lock:${job}` ONLY if its stored value still matches `token`.
 */
export async function releaseLock(
  redis: RedisLockClient,
  job: string,
  token: string,
): Promise<boolean> {
  if (!job.trim() || !token) {
    return false;
  }
  const deleted = await redis.eval(RELEASE_LOCK_LUA, 1, lockKey(job), token);
  return Number(deleted) === 1;
}

/**
 * Execute `fn` under a single-flight distributed lock on `lock:${job}`.
 * Guarantees lock release in `finally` without masking errors thrown by `fn`.
 */
export async function withSingleFlightLock<T>(
  redis: RedisLockClient,
  job: string,
  fn: () => Promise<T>,
  ttlMs: number = DEFAULT_LOCK_TTL_MS,
): Promise<SingleFlightResult<T>> {
  const token = await acquireLock(redis, job, ttlMs);
  if (!token) {
    return { acquired: false };
  }

  let fnError: unknown;
  let hasFnError = false;
  let result: T | undefined;

  try {
    result = await fn();
  } catch (err) {
    fnError = err;
    hasFnError = true;
  } finally {
    try {
      await releaseLock(redis, job, token);
    } catch (releaseErr) {
      if (!hasFnError) {
        throw releaseErr;
      }
    }
  }

  if (hasFnError) {
    throw fnError;
  }

  return { acquired: true, result };
}
