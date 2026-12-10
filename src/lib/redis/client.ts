import Redis, { type RedisOptions } from 'ioredis';
import { getServerEnv } from '@/lib/env';

export interface CreateRedisClientOptions {
  url?: string;
  lazyConnect?: boolean;
  maxRetriesPerRequest?: number | null;
  connectTimeoutMs?: number;
  maxReconnectRetries?: number;
  redisOptions?: RedisOptions;
}

export interface RedisJsonClient {
  get(key: string): Promise<string | null>;
  mget?(...keys: string[]): Promise<Array<string | null>>;
  set(key: string, value: string): Promise<unknown>;
  set(key: string, value: string, mode: 'EX', ttlSec: number): Promise<unknown>;
}

const globalForRedis = globalThis as typeof globalThis & {
  __basisdeskRedisClient?: Redis;
};

/**
 * Create a new ioredis client configured for local `redis://` or TLS `rediss://` URLs
 * with lazy connect and bounded retry/reconnect behavior.
 */
export function createRedisClient(options?: CreateRedisClientOptions): Redis {
  const url = options?.url?.trim() || getServerEnv().REDIS_URL || 'redis://127.0.0.1:6379';
  const maxReconnectRetries = options?.maxReconnectRetries ?? 5;
  const isTls = url.startsWith('rediss://');

  const redisOptions: RedisOptions = {
    lazyConnect: options?.lazyConnect ?? true,
    maxRetriesPerRequest: options?.maxRetriesPerRequest ?? 2,
    connectTimeout: options?.connectTimeoutMs ?? 5_000,
    enableReadyCheck: true,
    retryStrategy(times: number): number | null {
      if (times > maxReconnectRetries) {
        return null;
      }
      return Math.min(times * 200, 2_000);
    },
    ...(isTls ? { tls: {} } : {}),
    ...options?.redisOptions,
  };

  const client = new Redis(url, redisOptions);

  // Prevent unhandled EventEmitter errors from crashing the process when Redis is temporarily unreachable.
  client.on('error', () => {
    // Callers handle rejected command promises and degrade to Turso fallback cleanly.
  });

  return client;
}

/**
 * Return the process-wide singleton ioredis client.
 */
export function getRedisClient(): Redis {
  if (!globalForRedis.__basisdeskRedisClient) {
    globalForRedis.__basisdeskRedisClient = createRedisClient();
  }
  return globalForRedis.__basisdeskRedisClient;
}

/**
 * Gracefully close and clear the singleton Redis client.
 */
export async function closeRedisClient(): Promise<void> {
  const client = globalForRedis.__basisdeskRedisClient;
  globalForRedis.__basisdeskRedisClient = undefined;
  if (!client) {
    return;
  }
  try {
    await client.quit();
  } catch {
    client.disconnect();
  }
}

/**
 * Bounded health check returning true iff Redis responds with PONG within `timeoutMs`.
 */
export async function pingRedis(redis?: Redis, timeoutMs = 5_000): Promise<boolean> {
  const client = redis ?? getRedisClient();
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const pingPromise = (async () => {
      if (client.status === 'wait') {
        await client.connect();
      }
      const pong = await client.ping();
      return pong === 'PONG';
    })();

    const timeoutPromise = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    });

    return await Promise.race([pingPromise, timeoutPromise]);
  } catch {
    return false;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Read and parse a JSON payload stored at `key`. Returns null on miss or unparseable JSON.
 */
export async function getJson<T>(redis: RedisJsonClient, key: string): Promise<T | null> {
  const raw = await redis.get(key);
  if (raw === null) {
    return null;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/**
 * Read and parse multiple JSON payloads in a single Redis `MGET` round-trip when
 * supported by the client (eliminating N-key burst ops), falling back cleanly to
 * parallel `getJson` calls for minimal mock clients without `mget`.
 */
export async function getJsonBatch<T = unknown>(
  redis: RedisJsonClient,
  keys: readonly string[],
): Promise<Array<T | null>> {
  if (keys.length === 0) {
    return [];
  }

  if (typeof redis.mget === 'function') {
    const rawValues = await redis.mget(...keys);
    return keys.map((_, idx) => {
      const raw = rawValues[idx] ?? null;
      if (raw === null) {
        return null;
      }
      try {
        return JSON.parse(raw) as T;
      } catch {
        return null;
      }
    });
  }

  return Promise.all(keys.map((key) => getJson<T>(redis, key).catch(() => null)));
}

/**
 * Serialize `value` as JSON and store at `key`, optionally setting an expiration TTL in seconds.
 */
export async function setJson<T>(
  redis: RedisJsonClient,
  key: string,
  value: T,
  ttlSec?: number,
): Promise<void> {
  const serialized = JSON.stringify(value);
  if (ttlSec !== undefined) {
    if (!Number.isFinite(ttlSec) || ttlSec <= 0) {
      throw new RangeError(`ttlSec must be a positive finite number, got ${ttlSec}`);
    }
    await redis.set(key, serialized, 'EX', Math.ceil(ttlSec));
    return;
  }
  await redis.set(key, serialized);
}
