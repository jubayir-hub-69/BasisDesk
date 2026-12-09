import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import v8 from 'node:v8';
import vm from 'node:vm';
import type { Client } from '@libsql/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDbClient,
  runMigrations,
  saveMatrixSnapshot,
  upsertFundingSnapshots,
} from '@/lib/db';
import { REDIS_KEYS } from '@/lib/redis';
import type {
  ApiLedgerEntry,
  FundingSnapshotRow,
  MatrixSnapshotPayload,
} from '@/lib/types';

interface FakeRedisController {
  status: string;
  kv: Map<string, string>;
  hashes: Map<string, Map<string, number>>;
  ledger: string[];
  failGet: boolean;
  failPing: boolean;
  failLrange: boolean;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<string>;
  ping(): Promise<string>;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
  hincrby(key: string, field: string, increment: number): Promise<number>;
  hgetall(key: string): Promise<Record<string, string>>;
  pipeline(): {
    lpush: () => unknown;
    ltrim: () => unknown;
    exec: () => Promise<[Error | null, unknown][]>;
  };
}

const mockState: {
  redis: FakeRedisController;
  db: Client | null;
  dbDown: boolean;
} = {
  redis: createFakeRedis(),
  db: null,
  dbDown: false,
};

function createFakeRedis(): FakeRedisController {
  const controller: FakeRedisController = {
    status: 'ready',
    kv: new Map<string, string>(),
    hashes: new Map<string, Map<string, number>>(),
    ledger: [],
    failGet: false,
    failPing: false,
    failLrange: false,
    async get(key: string): Promise<string | null> {
      if (controller.failGet) {
        throw new Error('Redis GET failed (simulated outage)');
      }
      return controller.kv.get(key) ?? null;
    },
    async set(key: string, value: string): Promise<string> {
      controller.kv.set(key, value);
      return 'OK';
    },
    async ping(): Promise<string> {
      if (controller.failPing) {
        throw new Error('Redis PING failed (simulated outage)');
      }
      return 'PONG';
    },
    async lrange(_key: string, start: number, stop: number): Promise<string[]> {
      if (controller.failLrange) {
        throw new Error('Redis LRANGE failed (simulated outage)');
      }
      const end = stop < 0 ? controller.ledger.length + stop + 1 : stop + 1;
      return controller.ledger.slice(start, end);
    },
    async hincrby(key: string, field: string, increment: number): Promise<number> {
      let hash = controller.hashes.get(key);
      if (!hash) {
        hash = new Map<string, number>();
        controller.hashes.set(key, hash);
      }
      const next = (hash.get(field) ?? 0) + increment;
      hash.set(field, next);
      return next;
    },
    async hgetall(key: string): Promise<Record<string, string>> {
      const hash = controller.hashes.get(key);
      if (!hash) return {};
      const out: Record<string, string> = {};
      for (const [k, v] of hash.entries()) {
        out[k] = String(v);
      }
      return out;
    },
    pipeline() {
      return {
        lpush: () => undefined,
        ltrim: () => undefined,
        exec: async () => [],
      };
    },
  };
  return controller;
}

vi.mock('@/lib/redis', async () => {
  const actual = await vi.importActual<typeof import('@/lib/redis')>('@/lib/redis');
  return {
    ...actual,
    getRedisClient: () => mockState.redis,
  };
});

vi.mock('@/lib/db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/db')>('@/lib/db');
  return {
    ...actual,
    getDbClient: () => {
      if (mockState.dbDown || !mockState.db) {
        throw new Error('Turso connection failed (simulated outage)');
      }
      return mockState.db;
    },
  };
});

import * as assetRoute from '@/app/api/assets/[symbol]/route';
import * as healthRoute from '@/app/api/health/route';
import * as ledgerRoute from '@/app/api/ledger/route';
import * as matrixRoute from '@/app/api/matrix/route';

function makeMatrixPayload(updatedAt: number): MatrixSnapshotPayload {
  return {
    updatedAt,
    stale: false,
    dataSource: 'redis',
    assets: {
      SOL: {
        symbol: 'SOL',
        spotMidPrice: 152.4,
        perpMarkPrice: 152.48,
        perpOraclePrice: 152.45,
        basisBps: 5.25,
        openInterestUsd: 210_000_000,
        oiChange1hPct: 0.4,
        oiChange24hPct: 3.8,
        fundingPercentile30d: 61.2,
        marginTiers: [
          { lowerBoundUsd: 0, maxLeverage: 20, maintenanceMarginRate: 0.025 },
        ],
        updatedAt,
      },
      WIF: {
        symbol: 'WIF',
        spotMidPrice: 2.2,
        perpMarkPrice: 2.204,
        perpOraclePrice: 2.202,
        basisBps: 18.18,
        openInterestUsd: 19_500_000,
        oiChange24hPct: 6.4,
        fundingPercentile30d: 48.0,
        marginTiers: [
          { lowerBoundUsd: 0, maxLeverage: 5, maintenanceMarginRate: 0.1 },
        ],
        updatedAt,
      },
    },
    quotes: {},
    venues: {
      SOL: {
        hyperliquid: {
          venue: 'hyperliquid',
          current: {
            venue: 'hyperliquid',
            rawRatePerPeriod: 0.000018,
            intervalHours: 1,
            hourlyRate: 0.000018,
            dailyRate: 0.000432,
            apr: 0.15768,
            ts: updatedAt - 2_000,
          },
          trailing7dHourlyRate: 0.000016,
          trailing7dApr: 0.14016,
          trailing7dSampleCount: 168,
          openInterestUsd: 210_000_000,
          oiChange24hPct: 3.8,
          fundingPercentile30d: 61.2,
          markPrice: 152.48,
          oraclePrice: 152.45,
        },
      },
    },
    verdicts: {},
  };
}

describe('Phase 2 read-only Next.js API routes', () => {
  let tmpDir: string;
  let db: Client;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'basisdesk-api-routes-'));
    const dbPath = path.join(tmpDir, 'routes.db');
    db = createDbClient({ url: pathToFileURL(dbPath).href });
    await runMigrations(db);
    mockState.db = db;
  });

  beforeEach(async () => {
    mockState.redis = createFakeRedis();
    mockState.db = db;
    mockState.dbDown = false;
    await db.execute('DELETE FROM matrix_snapshot');
    await db.execute('DELETE FROM funding_snapshot');
    await db.execute('DELETE FROM quote_snapshot');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    db.close();
    mockState.db = null;
    (db as unknown) = undefined;
    if (process.platform === 'win32') {
      try {
        v8.setFlagsFromString('--expose_gc');
        const runGc = vm.runInNewContext('gc') as (() => void) | undefined;
        runGc?.();
      } catch {
        // Ignore if gc flag restricted.
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await fs.rm(tmpDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 25,
    });
  });

  it('exports force-dynamic and nodejs runtime on all 4 API routes (and maxDuration=300 on matrix)', () => {
    for (const mod of [matrixRoute, assetRoute, ledgerRoute, healthRoute]) {
      expect(mod.dynamic).toBe('force-dynamic');
      expect(mod.runtime).toBe('nodejs');
    }
    expect(matrixRoute.maxDuration).toBe(300);
  });

  describe('GET /api/matrix', () => {
    it('serves Redis HIT with HTTP 200, Cache-Control: no-store, stale=false, dataSource=redis, and zero fetch calls', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const updatedAt = Date.now() - 20_000;
      mockState.redis.kv.set(
        REDIS_KEYS.CARRY_MATRIX,
        JSON.stringify(makeMatrixPayload(updatedAt)),
      );

      const res = await matrixRoute.GET();
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(body.stale).toBe(false);
      expect(body.dataSource).toBe('redis');
      expect(body.updatedAt).toBe(updatedAt);
      expect(typeof body.ageSeconds).toBe('number');
      expect(body.ageSeconds).toBeGreaterThanOrEqual(19);
      expect(body.assets.SOL.spotMidPrice).toBe(152.4);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('falls back to Turso with HTTP 200, stale=true, dataSource=turso_fallback when Redis throws', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const updatedAt = Date.now() - 90_000;
      await saveMatrixSnapshot(db, updatedAt, makeMatrixPayload(updatedAt));
      mockState.redis.failGet = true;

      const res = await matrixRoute.GET();
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(body.stale).toBe(true);
      expect(body.dataSource).toBe('turso_fallback');
      expect(body.updatedAt).toBe(updatedAt);
      expect(body.ageSeconds).toBeGreaterThanOrEqual(89);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('returns HTTP 503 MATRIX_COLD when both Redis and Turso are empty (ZERO fake/demo data)', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      const res = await matrixRoute.GET();
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(body).toEqual({
        error: 'Carry matrix not yet populated by collector',
        code: 'MATRIX_COLD',
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/assets/[symbol]', () => {
    it('returns HTTP 200 for SOL and lowercase sol with 30d history + stress tables', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const nowMs = Date.now();
      const updatedAt = nowMs - 12_000;
      mockState.redis.kv.set(
        REDIS_KEYS.CARRY_MATRIX,
        JSON.stringify(makeMatrixPayload(updatedAt)),
      );

      const history: FundingSnapshotRow[] = [
        {
          asset: 'SOL',
          venue: 'hyperliquid',
          ts: nowMs - 7_200_000,
          ratePerPeriod: 0.000014,
          intervalHours: 1,
          hourlyRate: 0.000014,
          openInterestUsd: 205_000_000,
        },
        {
          asset: 'SOL',
          venue: 'hyperliquid',
          ts: nowMs - 3_600_000,
          ratePerPeriod: 0.000018,
          intervalHours: 1,
          hourlyRate: 0.000018,
          openInterestUsd: 210_000_000,
        },
      ];
      await upsertFundingSnapshots(db, history);

      const upperRes = await assetRoute.GET(
        new Request('http://localhost:3000/api/assets/SOL'),
        { params: Promise.resolve({ symbol: 'SOL' }) },
      );
      const upperBody = await upperRes.json();

      expect(upperRes.status).toBe(200);
      expect(upperRes.headers.get('cache-control')).toBe('no-store');
      expect(upperBody.symbol).toBe('SOL');
      expect(upperBody.stale).toBe(false);
      expect(upperBody.dataSource).toBe('redis');
      expect(upperBody.updatedAt).toBe(updatedAt);
      expect(typeof upperBody.ageSeconds).toBe('number');
      expect(upperBody.fundingHistory30d).toHaveLength(2);
      expect(upperBody.stressBySize['1000']).toHaveLength(3);
      expect(upperBody.stressBySize['10000']).toHaveLength(3);
      expect(upperBody.stressBySize['50000']).toHaveLength(3);

      // Case-insensitive lowercase symbol
      const lowerRes = await assetRoute.GET(
        new Request('http://localhost:3000/api/assets/sol'),
        { params: Promise.resolve({ symbol: 'sol' }) },
      );
      const lowerBody = await lowerRes.json();
      expect(lowerRes.status).toBe(200);
      expect(lowerBody.symbol).toBe('SOL');
      expect(lowerBody.fundingHistory30d).toHaveLength(2);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('returns HTTP 400 on unsupported asset symbol DOGE', async () => {
      const res = await assetRoute.GET(
        new Request('http://localhost:3000/api/assets/DOGE'),
        { params: Promise.resolve({ symbol: 'DOGE' }) },
      );
      const body = await res.json();

      expect(res.status).toBe(400);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(body.error).toBe('Unsupported asset symbol');
    });

    it('returns HTTP 503 MATRIX_COLD when both Redis and Turso are empty', async () => {
      const res = await assetRoute.GET(
        new Request('http://localhost:3000/api/assets/SOL'),
        { params: Promise.resolve({ symbol: 'SOL' }) },
      );
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(body.code).toBe('MATRIX_COLD');
    });
  });

  describe('GET /api/ledger', () => {
    it('returns entries, source filtering, limit clamping, and accurate summary stats', async () => {
      const nowMs = Date.now();
      const entries: ApiLedgerEntry[] = [
        {
          ts: nowMs - 1_000,
          source: 'jupiter',
          endpoint: '/swap/v2/order',
          status: 200,
          latencyMs: 320,
          cacheStatus: 'MISS',
        },
        {
          ts: nowMs - 2_000,
          source: 'coingecko',
          endpoint: '/derivatives/underlyings',
          status: 200,
          latencyMs: 480,
          cacheStatus: 'HIT',
        },
        {
          ts: nowMs - 3_000,
          source: 'jupiter',
          endpoint: '/swap/v2/order',
          status: 429,
          latencyMs: 120,
          cacheStatus: 'MISS',
          error: 'Rate limited',
        },
        {
          ts: nowMs - 4_000,
          source: 'hyperliquid',
          endpoint: '/info',
          status: 200,
          latencyMs: 200,
          cacheStatus: 'HIT',
        },
      ];
      mockState.redis.ledger = entries.map((e) => JSON.stringify(e));

      // All entries
      const allRes = await ledgerRoute.GET(
        new Request('http://localhost:3000/api/ledger'),
      );
      const allBody = await allRes.json();
      expect(allRes.status).toBe(200);
      expect(allRes.headers.get('cache-control')).toBe('no-store');
      expect(allBody.entries).toHaveLength(4);
      expect(allBody.dataSource).toBe('redis');
      expect(allBody.stale).toBe(false);
      expect(allBody.updatedAt).toBe(nowMs - 1_000);
      expect(typeof allBody.ageSeconds).toBe('number');
      expect(allBody.stats).toEqual({
        total: 4,
        bySource: {
          coingecko: 1,
          hyperliquid: 1,
          jupiter: 2,
          solana_rpc: 0,
        },
        errorCount: 1,
        hitCount: 2,
        missCount: 2,
        avgLatencyMs: 280,
      });

      // Filter by source=jupiter with limit=1
      const filteredRes = await ledgerRoute.GET(
        new Request('http://localhost:3000/api/ledger?source=jupiter&limit=1'),
      );
      const filteredBody = await filteredRes.json();
      expect(filteredRes.status).toBe(200);
      expect(filteredBody.source).toBe('jupiter');
      expect(filteredBody.limit).toBe(1);
      expect(filteredBody.entries).toHaveLength(1);
      expect(filteredBody.entries[0].source).toBe('jupiter');
      expect(filteredBody.stats.total).toBe(1);
      expect(filteredBody.stats.bySource.jupiter).toBe(1);
      expect(filteredBody.stats.avgLatencyMs).toBe(320);

      // Clamping checks (?limit=0 -> 1, ?limit=9999 -> 500)
      const minLimitRes = await ledgerRoute.GET(
        new Request('http://localhost:3000/api/ledger?limit=0'),
      );
      expect((await minLimitRes.json()).limit).toBe(1);

      const maxLimitRes = await ledgerRoute.GET(
        new Request('http://localhost:3000/api/ledger?limit=9999'),
      );
      expect((await maxLimitRes.json()).limit).toBe(500);

      // Invalid source -> HTTP 400
      const invalidRes = await ledgerRoute.GET(
        new Request('http://localhost:3000/api/ledger?source=binance'),
      );
      expect(invalidRes.status).toBe(400);
    });

    it('tracks server-side Redis read-cache hits from GET /api/matrix in ledger cacheTelemetry', async () => {
      const updatedAt = Date.now() - 10_000;
      mockState.redis.kv.set(
        REDIS_KEYS.CARRY_MATRIX,
        JSON.stringify(makeMatrixPayload(updatedAt)),
      );
      mockState.redis.ledger = [
        JSON.stringify({
          ts: updatedAt,
          source: 'coingecko',
          endpoint: '/derivatives/underlyings',
          status: 200,
          latencyMs: 320,
          cacheStatus: 'MISS',
        }),
      ];

      // Serve two hot Redis reads via GET /api/matrix
      expect((await matrixRoute.GET()).status).toBe(200);
      expect((await matrixRoute.GET()).status).toBe(200);

      const ledgerRes = await ledgerRoute.GET(new Request('http://localhost:3000/api/ledger'));
      const ledgerBody = await ledgerRes.json();
      expect(ledgerRes.status).toBe(200);
      expect(ledgerBody.cacheTelemetry).toEqual({
        entryHits: 0,
        redisReadHits: 2,
        tursoFallbacks: 0,
        upstreamMisses: 1,
        effectiveHitRate: Number((2 / 3).toFixed(4)),
        webReadCacheHitRate: 1,
      });
    });

    it('uses cumulative lifetime upstream_misses in effectiveHitRate so it never drifts to 99-100% as ledger slices cap at 250/500', async () => {
      const updatedAt = Date.now() - 10_000;
      mockState.redis.kv.set(
        REDIS_KEYS.CARRY_MATRIX,
        JSON.stringify(makeMatrixPayload(updatedAt)),
      );
      // Simulate 1,200 lifetime upstream MISSes recorded while only 250 are returned in the drawer slice
      await mockState.redis.hincrby(REDIS_KEYS.CACHE_STATS, 'upstream_misses', 1200);
      await mockState.redis.hincrby(REDIS_KEYS.CACHE_STATS, 'entry_hits', 50);
      await mockState.redis.hincrby(REDIS_KEYS.CACHE_STATS, 'redis_read_hits', 350);
      mockState.redis.ledger = Array.from({ length: 300 }, (_, i) =>
        JSON.stringify({
          ts: updatedAt - i * 1000,
          source: 'coingecko',
          endpoint: '/derivatives/underlyings',
          status: 200,
          latencyMs: 180,
          cacheStatus: 'MISS',
        }),
      );

      // Drawer requests limit=250 unfiltered -> compares lifetime hits (400) vs lifetime misses (1200) = 25%
      const allRes = await ledgerRoute.GET(
        new Request('http://localhost:3000/api/ledger?limit=250'),
      );
      const allBody = await allRes.json();
      expect(allRes.status).toBe(200);
      expect(allBody.entries).toHaveLength(250);
      expect(allBody.cacheTelemetry).toEqual({
        entryHits: 50,
        redisReadHits: 350,
        tursoFallbacks: 0,
        upstreamMisses: 1200,
        effectiveHitRate: 0.25,
        webReadCacheHitRate: 1,
      });

      // Filtered to a single source -> uses that source's window-scoped counts (0 hits / 250 misses = 0%)
      const filteredRes = await ledgerRoute.GET(
        new Request('http://localhost:3000/api/ledger?limit=250&source=coingecko'),
      );
      const filteredBody = await filteredRes.json();
      expect(filteredRes.status).toBe(200);
      expect(filteredBody.cacheTelemetry).toEqual({
        entryHits: 0,
        redisReadHits: 0,
        tursoFallbacks: 0,
        upstreamMisses: 250,
        effectiveHitRate: 0,
        webReadCacheHitRate: null,
      });

      // When Turso fallbacks occurred, webReadCacheHitRate accurately reflects web read-cache reliability
      await mockState.redis.hincrby(REDIS_KEYS.CACHE_STATS, 'turso_fallbacks', 100);
      const mixedRes = await ledgerRoute.GET(
        new Request('http://localhost:3000/api/ledger?limit=250'),
      );
      const mixedBody = await mixedRes.json();
      expect(mixedRes.status).toBe(200);
      expect(mixedBody.cacheTelemetry.webReadCacheHitRate).toBe(0.8);
    });

    it('returns HTTP 503 cleanly without crashing when Redis is unreachable', async () => {
      mockState.redis.failLrange = true;

      const res = await ledgerRoute.GET(
        new Request('http://localhost:3000/api/ledger'),
      );
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(body.error).toBe('Redis ledger unavailable');
      expect(body.entries).toEqual([]);
      expect(typeof body.updatedAt).toBe('number');
    });
  });

  describe('GET /api/health', () => {
    it('returns HTTP 200 healthy when Redis and Turso are up and Redis carry:matrix is fresh', async () => {
      const updatedAt = Date.now() - 15_000;
      const payload = makeMatrixPayload(updatedAt);
      mockState.redis.kv.set(REDIS_KEYS.CARRY_MATRIX, JSON.stringify(payload));
      await saveMatrixSnapshot(db, updatedAt, payload);

      const res = await healthRoute.GET();
      const rawText = await res.text();
      const body = JSON.parse(rawText);

      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(body.status).toBe('healthy');
      expect(body.stale).toBe(false);
      expect(body.dataSource).toBe('redis');
      expect(body.services.redis.ok).toBe(true);
      expect(typeof body.services.redis.latencyMs).toBe('number');
      expect(body.services.turso.ok).toBe(true);
      expect(typeof body.services.turso.latencyMs).toBe('number');
      expect(body.matrix.redis.present).toBe(true);
      expect(body.matrix.redis.fresh).toBe(true);
      expect(body.matrix.turso.present).toBe(true);
      expect(typeof body.ageSeconds).toBe('number');

      // Never expose credentials/tokens/URLs
      expect(rawText).not.toMatch(/rediss?:\/\/|libsql:\/\/|CG-|Bearer\s/i);
    });

    it('returns HTTP 200 degraded when Redis is down but Turso fallback snapshot is available', async () => {
      const updatedAt = Date.now() - 240_000;
      await saveMatrixSnapshot(db, updatedAt, makeMatrixPayload(updatedAt));
      mockState.redis.failPing = true;
      mockState.redis.failGet = true;

      const res = await healthRoute.GET();
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.status).toBe('degraded');
      expect(body.stale).toBe(true);
      expect(body.dataSource).toBe('turso_fallback');
      expect(body.services.redis.ok).toBe(false);
      expect(body.services.turso.ok).toBe(true);
      expect(body.matrix.redis.present).toBe(false);
      expect(body.matrix.turso.present).toBe(true);
      expect(body.matrix.turso.updatedAt).toBe(updatedAt);
    });

    it('returns HTTP 503 unhealthy when both Redis and Turso are cold', async () => {
      const res = await healthRoute.GET();
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(body.status).toBe('unhealthy');
      expect(body.dataSource).toBe('none');
      expect(body.services.redis.ok).toBe(true);
      expect(body.services.turso.ok).toBe(true);
      expect(body.matrix.redis.present).toBe(false);
      expect(body.matrix.turso.present).toBe(false);
    });

    it('returns HTTP 503 unhealthy when both Redis and Turso are unreachable without leaking secrets', async () => {
      mockState.redis.failPing = true;
      mockState.dbDown = true;

      const res = await healthRoute.GET();
      const rawText = await res.text();
      const body = JSON.parse(rawText);

      expect(res.status).toBe(503);
      expect(body.status).toBe('unhealthy');
      expect(body.services.redis.ok).toBe(false);
      expect(body.services.turso.ok).toBe(false);
      expect(rawText).not.toMatch(/simulated outage|rediss?:\/\/|libsql:\/\//i);
    });
  });
});
