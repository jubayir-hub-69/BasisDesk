import type Redis from 'ioredis';
import { getDbClient, getLatestMatrixSnapshot, type DbClient } from '@/lib/db';
import {
  getJson,
  getRedisClient,
  pingRedis,
  REDIS_KEYS,
  REDIS_TTLS_SEC,
  type RedisJsonClient,
} from '@/lib/redis';
import { computeAgeSeconds, isValidMatrixSnapshotPayload } from './matrix-service';

export type HealthStatus = 'healthy' | 'degraded' | 'unhealthy';
export type HealthDataSource = 'redis' | 'turso_fallback' | 'none';

export interface HealthDiagnostics {
  status: HealthStatus;
  checkedAt: number;
  updatedAt: number | null;
  ageSeconds: number | null;
  stale: boolean;
  dataSource: HealthDataSource;
  reason: string | null;
  services: {
    redis: {
      ok: boolean;
      latencyMs: number;
    };
    turso: {
      ok: boolean;
      latencyMs: number;
    };
  };
  matrix: {
    redis: {
      present: boolean;
      fresh: boolean;
      updatedAt: number | null;
      ageSeconds: number | null;
    };
    turso: {
      present: boolean;
      updatedAt: number | null;
      ageSeconds: number | null;
    };
  };
}

export interface HealthCheckResult {
  httpStatus: 200 | 503;
  body: HealthDiagnostics;
}

export interface HealthRedisClient extends RedisJsonClient {
  ping(): Promise<string>;
  status?: string;
  connect?(): Promise<unknown>;
}

export interface HealthCheckOptions {
  redis?: Redis | HealthRedisClient | null;
  db?: DbClient | null;
  nowMs?: number;
  freshThresholdSec?: number;
  pingTimeoutMs?: number;
  pingRedisFn?: (redis?: Redis, timeoutMs?: number) => Promise<boolean>;
}

/**
 * Perform real read-only infrastructure and matrix freshness diagnostics against
 * Redis (`PING` + `carry:matrix`) and Turso (`SELECT 1` + `matrix_snapshot`).
 *
 * ZERO upstream API calls and ZERO secret values ever appear in the output.
 */
export async function checkSystemHealth(
  options: HealthCheckOptions = {},
): Promise<HealthCheckResult> {
  const nowMs = options.nowMs ?? Date.now();
  const freshThresholdSec = options.freshThresholdSec ?? REDIS_TTLS_SEC.CARRY_MATRIX;
  const pingTimeoutMs = options.pingTimeoutMs ?? 5_000;
  const pingFn = options.pingRedisFn ?? pingRedis;

  const checkRedis = async () => {
    const startedAt = Date.now();
    let client: Redis | HealthRedisClient | null;

    if (options.redis !== undefined) {
      client = options.redis;
    } else {
      try {
        client = getRedisClient();
      } catch {
        client = null;
      }
    }

    if (!client) {
      return {
        ok: false,
        latencyMs: Math.max(0, Date.now() - startedAt),
        matrix: {
          present: false,
          fresh: false,
          updatedAt: null as number | null,
          ageSeconds: null as number | null,
        },
      };
    }

    let ok = false;
    try {
      ok = await pingFn(client as Redis, pingTimeoutMs);
    } catch {
      ok = false;
    }
    const latencyMs = Math.max(0, Date.now() - startedAt);

    if (!ok) {
      return {
        ok: false,
        latencyMs,
        matrix: {
          present: false,
          fresh: false,
          updatedAt: null as number | null,
          ageSeconds: null as number | null,
        },
      };
    }

    try {
      const cached = await getJson<unknown>(client, REDIS_KEYS.CARRY_MATRIX);
      if (isValidMatrixSnapshotPayload(cached)) {
        const ageSeconds = computeAgeSeconds(cached.updatedAt, nowMs);
        return {
          ok: true,
          latencyMs,
          matrix: {
            present: true,
            fresh: ageSeconds <= freshThresholdSec,
            updatedAt: cached.updatedAt,
            ageSeconds,
          },
        };
      }
    } catch {
      // Redis answered PING but matrix read failed.
    }

    return {
      ok: true,
      latencyMs,
      matrix: {
        present: false,
        fresh: false,
        updatedAt: null as number | null,
        ageSeconds: null as number | null,
      },
    };
  };

  const checkTurso = async () => {
    const startedAt = Date.now();
    let client: DbClient | null;

    if (options.db !== undefined) {
      client = options.db;
    } else {
      try {
        client = getDbClient();
      } catch {
        client = null;
      }
    }

    if (!client) {
      return {
        ok: false,
        latencyMs: Math.max(0, Date.now() - startedAt),
        matrix: {
          present: false,
          updatedAt: null as number | null,
          ageSeconds: null as number | null,
        },
      };
    }

    let ok = false;
    try {
      const res = await client.execute('SELECT 1 AS ok');
      ok = res.rows.length > 0;
    } catch {
      ok = false;
    }
    const latencyMs = Math.max(0, Date.now() - startedAt);

    if (!ok) {
      return {
        ok: false,
        latencyMs,
        matrix: {
          present: false,
          updatedAt: null as number | null,
          ageSeconds: null as number | null,
        },
      };
    }

    try {
      const snapshot = await getLatestMatrixSnapshot(client);
      if (snapshot && isValidMatrixSnapshotPayload(snapshot.payload)) {
        const updatedAt =
          Number.isFinite(snapshot.updatedAt) && snapshot.updatedAt > 0
            ? snapshot.updatedAt
            : snapshot.payload.updatedAt;
        const ageSeconds = computeAgeSeconds(updatedAt, nowMs);
        return {
          ok: true,
          latencyMs,
          matrix: {
            present: true,
            updatedAt,
            ageSeconds,
          },
        };
      }
    } catch {
      // Turso answered SELECT 1 but matrix_snapshot query failed (e.g. unmigrated).
    }

    return {
      ok: true,
      latencyMs,
      matrix: {
        present: false,
        updatedAt: null as number | null,
        ageSeconds: null as number | null,
      },
    };
  };

  const [redisResult, tursoResult] = await Promise.all([checkRedis(), checkTurso()]);

  let status: HealthStatus;
  let httpStatus: 200 | 503;
  let dataSource: HealthDataSource;
  let updatedAt: number | null;
  let ageSeconds: number | null;
  let stale: boolean;
  let reason: string | null;

  if (
    redisResult.ok &&
    tursoResult.ok &&
    redisResult.matrix.present &&
    redisResult.matrix.fresh
  ) {
    status = 'healthy';
    httpStatus = 200;
    dataSource = 'redis';
    updatedAt = redisResult.matrix.updatedAt;
    ageSeconds = redisResult.matrix.ageSeconds;
    stale = false;
    reason = null;
  } else if (redisResult.ok && redisResult.matrix.present) {
    status = 'degraded';
    httpStatus = 200;
    dataSource = 'redis';
    updatedAt = redisResult.matrix.updatedAt;
    ageSeconds = redisResult.matrix.ageSeconds;
    stale = !redisResult.matrix.fresh;
    reason = !tursoResult.ok
      ? 'Turso unreachable; serving carry matrix from Redis'
      : 'Redis carry matrix is stale beyond freshness threshold';
  } else if (tursoResult.ok && tursoResult.matrix.present) {
    status = 'degraded';
    httpStatus = 200;
    dataSource = 'turso_fallback';
    updatedAt = tursoResult.matrix.updatedAt;
    ageSeconds = tursoResult.matrix.ageSeconds;
    stale = true;
    reason = !redisResult.ok
      ? 'Redis unreachable; serving carry matrix from Turso fallback'
      : 'Redis carry matrix missing; serving carry matrix from Turso fallback';
  } else {
    status = 'unhealthy';
    httpStatus = 503;
    dataSource = 'none';
    updatedAt = null;
    ageSeconds = null;
    stale = true;
    if (!redisResult.ok && !tursoResult.ok) {
      reason = 'Both Redis and Turso are unreachable';
    } else if (!redisResult.ok) {
      reason = 'Redis unreachable and Turso carry matrix snapshot is cold';
    } else if (!tursoResult.ok) {
      reason = 'Turso unreachable and Redis carry matrix is cold';
    } else {
      reason = 'Carry matrix not yet populated by collector';
    }
  }

  return {
    httpStatus,
    body: {
      status,
      checkedAt: nowMs,
      updatedAt,
      ageSeconds,
      stale,
      dataSource,
      reason,
      services: {
        redis: {
          ok: redisResult.ok,
          latencyMs: redisResult.latencyMs,
        },
        turso: {
          ok: tursoResult.ok,
          latencyMs: tursoResult.latencyMs,
        },
      },
      matrix: {
        redis: redisResult.matrix,
        turso: tursoResult.matrix,
      },
    },
  };
}
