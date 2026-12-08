import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import v8 from 'node:v8';
import vm from 'node:vm';
import type { Client } from '@libsql/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createDbClient,
  runMigrations,
  saveMatrixSnapshot,
  upsertFundingSnapshots,
  upsertQuoteSnapshots,
} from '@/lib/db';
import {
  pctKey,
  REDIS_KEYS,
  type RedisJsonClient,
} from '@/lib/redis';
import {
  computeAgeSeconds,
  loadAssetDetail,
  loadMatrixWithFallback,
} from '@/lib/server/matrix-service';
import type {
  FundingSnapshotRow,
  MatrixSnapshotPayload,
  QuoteSnapshotRow,
} from '@/lib/types';

function createInMemoryRedis(initial: Record<string, string> = {}): RedisJsonClient & {
  store: Map<string, string>;
} {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    store,
    async get(key: string): Promise<string | null> {
      return store.get(key) ?? null;
    },
    async set(key: string, value: string): Promise<string> {
      store.set(key, value);
      return 'OK';
    },
  };
}

function createThrowingRedis(message = 'ECONNREFUSED Redis unreachable'): RedisJsonClient {
  return {
    async get(): Promise<string | null> {
      throw new Error(message);
    },
    async set(): Promise<string> {
      throw new Error(message);
    },
  };
}

function buildSampleMatrixPayload(updatedAt: number): MatrixSnapshotPayload {
  const solBuy1k: QuoteSnapshotRow = {
    asset: 'SOL',
    sizeUsd: 1000,
    side: 'buy',
    ts: updatedAt - 10_000,
    inAmount: '1000000000',
    outAmount: '6664000000',
    feeBps: 2,
    router: 'metis',
    midPrice: 150.0,
    costBps: 4.0,
  };
  const solSell1k: QuoteSnapshotRow = {
    asset: 'SOL',
    sizeUsd: 1000,
    side: 'sell',
    ts: updatedAt - 10_000,
    inAmount: '6666666667',
    outAmount: '999600000',
    feeBps: 2,
    router: 'metis',
    midPrice: 150.0,
    costBps: 4.0,
  };

  return {
    updatedAt,
    stale: false,
    dataSource: 'redis',
    sourceTimestamps: {
      coingecko: updatedAt - 5_000,
      hyperliquid: updatedAt - 4_000,
      jupiter: updatedAt - 10_000,
      percentile: updatedAt - 60_000,
    },
    assets: {
      SOL: {
        symbol: 'SOL',
        spotMidPrice: 150.0,
        perpMarkPrice: 150.06,
        perpOraclePrice: 150.03,
        basisBps: 4.0,
        openInterestUsd: 185_000_000,
        oiChange1hPct: 0.8,
        oiChange24hPct: 4.2,
        fundingPercentile30d: null,
        // Multi-tier margin table: $1k/$10k -> m=0.025, $50k -> m=0.05
        marginTiers: [
          { lowerBoundUsd: 0, maxLeverage: 20, maintenanceMarginRate: 0.025 },
          { lowerBoundUsd: 25_000, maxLeverage: 10, maintenanceMarginRate: 0.05 },
        ],
        perpSlippageBpsBySize: { 1000: 0.8, 10000: 1.5, 50000: 3.1 },
        perpSlippageSource: 'orderbook',
        hyperliquidCoin: 'SOL',
        hyperliquidPriceScale: 1,
        updatedAt,
      },
      WIF: {
        symbol: 'WIF',
        spotMidPrice: 2.5,
        perpMarkPrice: 2.505,
        perpOraclePrice: 2.502,
        basisBps: 20.0,
        openInterestUsd: 24_000_000,
        oiChange1hPct: 1.2,
        oiChange24hPct: 9.5,
        fundingPercentile30d: 71.0,
        // Flat Hyperliquid WIF margin tier: maxLeverage 5 -> m = 0.10
        marginTiers: [
          { lowerBoundUsd: 0, maxLeverage: 5, maintenanceMarginRate: 0.1 },
        ],
        perpSlippageSource: 'assumption_2bps',
        hyperliquidCoin: 'WIF',
        hyperliquidPriceScale: 1,
        updatedAt,
      },
      BONK: {
        symbol: 'BONK',
        spotMidPrice: 0.000025,
        perpMarkPrice: 0.0000251,
        perpOraclePrice: 0.00002505,
        basisBps: 40.0,
        openInterestUsd: 14_000_000,
        oiChange24hPct: 3.1,
        fundingPercentile30d: 55.0,
        // Deliberately empty to verify zero hardcoded m fallback
        marginTiers: [],
        updatedAt,
      },
    },
    quotes: {
      SOL: {
        1000: {
          sizeUsd: 1000,
          buy: solBuy1k,
          sell: solSell1k,
          roundTripCostBps: 8.0,
          roundTripCostUsd: 0.8,
          updatedAt: updatedAt - 10_000,
        },
        // 10000 intentionally omitted so Turso quote hydration can be tested
      },
    },
    venues: {
      SOL: {
        hyperliquid: {
          venue: 'hyperliquid',
          current: {
            venue: 'hyperliquid',
            rawRatePerPeriod: 0.00002,
            intervalHours: 1,
            hourlyRate: 0.00002,
            dailyRate: 0.00048,
            apr: 0.1752,
            ts: updatedAt - 4_000,
          },
          trailing7dHourlyRate: 0.000018,
          trailing7dApr: 0.15768,
          trailing7dSampleCount: 168,
          openInterestUsd: 185_000_000,
          oiChange24hPct: 4.2,
          fundingPercentile30d: null,
          markPrice: 150.06,
          oraclePrice: 150.03,
        },
      },
    },
    verdicts: {
      SOL: {
        1000: {
          2: {
            sizeUsd: 1000,
            leverage: 2,
            label: 'VIABLE CARRY',
            ruleFired: 'Positive 7d funding (15.77% APR), 4.7d breakeven <= 14d, no squeeze flag',
            breakevenDays: 4.7,
            net30dUsd: 10.9,
            annualizedRoc: 0.0884,
            dailyFundingUsd: 0.432,
            totalFrictionUsd: 2.02,
            liquidationRisePct: 46.34,
            computedBy: 'BasisDesk',
            disclaimer:
              'Verdicts are computed exclusively by BasisDesk from public market data, not by CoinGecko, and are for informational purposes only — not financial advice.',
          },
        },
      },
    },
  };
}

describe('matrix-service (Redis + Turso fallback & asset detail)', () => {
  let tmpDir: string;
  let db: Client;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'basisdesk-api-svc-'));
    const dbPath = path.join(tmpDir, 'test.db');
    db = createDbClient({ url: pathToFileURL(dbPath).href });
    await runMigrations(db);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.execute('DELETE FROM matrix_snapshot');
    await db.execute('DELETE FROM funding_snapshot');
    await db.execute('DELETE FROM quote_snapshot');
  });

  afterAll(async () => {
    db.close();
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

  it('computes non-negative integer ageSeconds accurately', () => {
    expect(computeAgeSeconds(1_750_000_000_000, 1_750_000_045_800)).toBe(45);
    expect(computeAgeSeconds(1_750_000_050_000, 1_750_000_040_000)).toBe(0);
    expect(computeAgeSeconds(0, 1_750_000_040_000)).toBe(0);
  });

  it('returns Redis HIT with stale=false and dataSource=redis without touching Turso or upstream fetch', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const nowMs = 1_750_000_100_000;
    const updatedAt = nowMs - 25_000;
    const payload = buildSampleMatrixPayload(updatedAt);
    const redis = createInMemoryRedis({
      [REDIS_KEYS.CARRY_MATRIX]: JSON.stringify(payload),
    });

    // Pass db: null to prove Redis HIT never queries Turso
    const result = await loadMatrixWithFallback({ redis, db: null, nowMs });

    expect(result).not.toBeNull();
    expect(result?.stale).toBe(false);
    expect(result?.dataSource).toBe('redis');
    expect(result?.ageSeconds).toBe(25);
    expect(result?.payload.stale).toBe(false);
    expect(result?.payload.dataSource).toBe('redis');
    expect(result?.payload.updatedAt).toBe(updatedAt);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('falls back to Turso with stale=true and dataSource=turso_fallback on Redis MISS', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const nowMs = 1_750_000_300_000;
    const updatedAt = nowMs - 180_000;
    const payload = buildSampleMatrixPayload(updatedAt);

    await saveMatrixSnapshot(db, updatedAt, payload);
    const emptyRedis = createInMemoryRedis();

    const result = await loadMatrixWithFallback({ redis: emptyRedis, db, nowMs });

    expect(result).not.toBeNull();
    expect(result?.stale).toBe(true);
    expect(result?.dataSource).toBe('turso_fallback');
    expect(result?.ageSeconds).toBe(180);
    expect(result?.payload.stale).toBe(true);
    expect(result?.payload.dataSource).toBe('turso_fallback');
    expect(result?.payload.updatedAt).toBe(updatedAt);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('falls back cleanly to Turso when Redis throws an error (zero crash, zero upstream fetch)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const nowMs = 1_750_000_400_000;
    const updatedAt = nowMs - 95_000;
    const payload = buildSampleMatrixPayload(updatedAt);

    await saveMatrixSnapshot(db, updatedAt, payload);
    const throwingRedis = createThrowingRedis('ECONNREFUSED 127.0.0.1:6379');

    const result = await loadMatrixWithFallback({ redis: throwingRedis, db, nowMs });

    expect(result).not.toBeNull();
    expect(result?.stale).toBe(true);
    expect(result?.dataSource).toBe('turso_fallback');
    expect(result?.ageSeconds).toBe(95);
    expect(result?.payload.assets.SOL?.spotMidPrice).toBe(150.0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('falls back to Turso when Redis payload is corrupted JSON or invalid shape', async () => {
    const nowMs = 1_750_000_500_000;
    const updatedAt = nowMs - 60_000;
    await saveMatrixSnapshot(db, updatedAt, buildSampleMatrixPayload(updatedAt));

    const corruptRedis = createInMemoryRedis({
      [REDIS_KEYS.CARRY_MATRIX]: '{"broken": true}',
    });

    const result = await loadMatrixWithFallback({ redis: corruptRedis, db, nowMs });
    expect(result?.stale).toBe(true);
    expect(result?.dataSource).toBe('turso_fallback');
    expect(result?.payload.updatedAt).toBe(updatedAt);
  });

  it('returns null when both Redis and Turso are cold (ZERO fake/demo data)', async () => {
    const emptyRedis = createInMemoryRedis();
    const result = await loadMatrixWithFallback({ redis: emptyRedis, db, nowMs: Date.now() });
    expect(result).toBeNull();
  });

  it('loadAssetDetail returns 30d Hyperliquid history, hydrates Turso quotes + pct cache, and computes tiered stress tables', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const nowMs = 1_750_000_600_000;
    const updatedAt = nowMs - 15_000;
    const hourMs = 3_600_000;

    const payload = buildSampleMatrixPayload(updatedAt);
    const redis = createInMemoryRedis({
      [REDIS_KEYS.CARRY_MATRIX]: JSON.stringify(payload),
      [pctKey('SOL')]: JSON.stringify({
        percentile: 64.5,
        sampleCount: 720,
        windowFromTs: nowMs - 30 * 24 * hourMs,
        windowToTs: nowMs,
      }),
    });

    // Insert 30d funding history (2 in-window HL rows, 1 out-of-window 31d row, 1 binance row)
    const fundingRows: FundingSnapshotRow[] = [
      {
        asset: 'SOL',
        venue: 'hyperliquid',
        ts: nowMs - 31 * 24 * hourMs, // older than 30d -> excluded
        ratePerPeriod: 0.0005,
        intervalHours: 1,
        hourlyRate: 0.0005,
        openInterestUsd: 100_000_000,
      },
      {
        asset: 'SOL',
        venue: 'hyperliquid',
        ts: nowMs - 2 * hourMs,
        ratePerPeriod: 0.000015,
        intervalHours: 1,
        hourlyRate: 0.000015,
        openInterestUsd: 180_000_000,
      },
      {
        asset: 'SOL',
        venue: 'hyperliquid',
        ts: nowMs - hourMs,
        ratePerPeriod: 0.00002,
        intervalHours: 1,
        hourlyRate: 0.00002,
        openInterestUsd: 185_000_000,
      },
      {
        asset: 'SOL',
        venue: 'binance', // different venue -> excluded
        ts: nowMs - hourMs,
        ratePerPeriod: 0.0001,
        intervalHours: 8,
        hourlyRate: 0.0000125,
        openInterestUsd: 300_000_000,
      },
    ];
    await upsertFundingSnapshots(db, fundingRows);

    // Insert Turso quotes for $10,000 SOL (which was omitted from matrix payload)
    const tursoQuotes: QuoteSnapshotRow[] = [
      {
        asset: 'SOL',
        sizeUsd: 10000,
        side: 'buy',
        ts: nowMs - 20_000,
        inAmount: '10000000000',
        outAmount: '66620000000',
        feeBps: 2,
        router: 'metis',
        midPrice: 150.0,
        costBps: 7.0,
      },
      {
        asset: 'SOL',
        sizeUsd: 10000,
        side: 'sell',
        ts: nowMs - 19_000,
        inAmount: '66666666667',
        outAmount: '9994000000',
        feeBps: 2,
        router: 'jupiterz',
        midPrice: 150.0,
        costBps: 6.0,
      },
    ];
    await upsertQuoteSnapshots(db, tursoQuotes);

    const detail = await loadAssetDetail({ symbol: 'SOL', redis, db, nowMs });

    expect(detail).not.toBeNull();
    expect(detail?.symbol).toBe('SOL');
    expect(detail?.stale).toBe(false);
    expect(detail?.dataSource).toBe('redis');
    expect(detail?.updatedAt).toBe(updatedAt);
    expect(detail?.ageSeconds).toBe(15);

    // 30d HL history only includes the 2 in-window hyperliquid rows sorted ascending
    expect(detail?.fundingHistory30d).toHaveLength(2);
    expect(detail?.fundingHistory30d[0]?.ts).toBe(nowMs - 2 * hourMs);
    expect(detail?.fundingHistory30d[1]?.ts).toBe(nowMs - hourMs);

    // Hydrated percentile from Redis pct:SOL
    expect(detail?.asset?.fundingPercentile30d).toBe(64.5);
    expect(detail?.venues.hyperliquid?.fundingPercentile30d).toBe(64.5);
    expect(detail?.percentileCache?.sampleCount).toBe(720);

    // $10,000 quotes hydrated from Turso; $50,000 remains absent (never fabricated)
    expect(detail?.quotes[1000]?.roundTripCostBps).toBe(8.0);
    expect(detail?.quotes[10000]?.roundTripCostBps).toBe(13.0);
    expect(detail?.quotes[10000]?.roundTripCostUsd).toBeCloseTo(13.0, 6);
    expect(detail?.quotes[10000]?.updatedAt).toBe(nowMs - 19_000);
    expect(detail?.quotes[50000]).toBeUndefined();

    // Stress tables computed from REAL tiered marginTiers (m=0.025 at $1k/$10k, m=0.05 at $50k)
    const stress1k = detail?.stressBySize[1000];
    const stress50k = detail?.stressBySize[50000];
    expect(stress1k).toHaveLength(3);
    expect(stress50k).toHaveLength(3);
    expect(stress1k?.map((r) => r.leverage)).toEqual([2, 3, 5]);
    expect(stress1k?.[0]?.maintenanceMarginRate).toBe(0.025);
    expect(stress50k?.[0]?.maintenanceMarginRate).toBe(0.05);
    // At 2x leverage: m=0.025 -> x_liq = 1.5/1.025 - 1 = 46.341%; m=0.05 -> x_liq = 1.5/1.05 - 1 = 42.857%
    expect(stress1k?.[0]?.liquidationPriceRisePct).toBeCloseTo(46.34146, 3);
    expect(stress50k?.[0]?.liquidationPriceRisePct).toBeCloseTo(42.85714, 3);
    expect(stress1k?.[0]?.shocks.map((s) => s.shockPct)).toEqual([20, 40]);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('computes WIF flat margin tier (m=0.10) stress tables accurately and never fabricates m when marginTiers is empty', async () => {
    const nowMs = 1_750_000_700_000;
    const payload = buildSampleMatrixPayload(nowMs - 10_000);
    const redis = createInMemoryRedis({
      [REDIS_KEYS.CARRY_MATRIX]: JSON.stringify(payload),
    });

    const wifDetail = await loadAssetDetail({ symbol: 'WIF', redis, db, nowMs });
    expect(wifDetail?.stressBySize[10000]).toHaveLength(3);
    const wif2x = wifDetail?.stressBySize[10000]?.[0];
    expect(wif2x?.maintenanceMarginRate).toBe(0.1);
    // x_liq = (1 + 0.5) / 1.10 - 1 = 36.3636%
    expect(wif2x?.liquidationPriceRisePct).toBeCloseTo(36.3636, 3);
    // +20% shock -> no top-up needed; +40% shock -> liquidated without $400 top-up
    expect(wif2x?.shocks[0]?.marginTopUpUsd).toBe(0);
    expect(wif2x?.shocks[0]?.liquidatedWithoutTopUp).toBe(false);
    expect(wif2x?.shocks[1]?.marginTopUpUsd).toBeCloseTo(400, 6);
    expect(wif2x?.shocks[1]?.liquidatedWithoutTopUp).toBe(true);

    // BONK has empty marginTiers -> stressBySize MUST remain empty (never hardcode m)
    const bonkDetail = await loadAssetDetail({ symbol: 'BONK', redis, db, nowMs });
    expect(bonkDetail?.stressBySize).toEqual({});
  });

  it('awaits recordCacheTelemetry for redis_read_hits and reachable turso_fallbacks, and skips when Redis threw', async () => {
    const nowMs = 1_750_000_800_000;
    const updatedAt = nowMs - 10_000;
    const payload = buildSampleMatrixPayload(updatedAt);
    await saveMatrixSnapshot(db, updatedAt, payload);

    const hincrbyCalls: Array<{ key: string; field: string; inc: number }> = [];
    const telemetryRedis = {
      ...createInMemoryRedis({ [REDIS_KEYS.CARRY_MATRIX]: JSON.stringify(payload) }),
      async hincrby(key: string, field: string, inc: number): Promise<number> {
        await new Promise((resolve) => setTimeout(resolve, 10));
        hincrbyCalls.push({ key, field, inc });
        return hincrbyCalls.length;
      },
    };

    // 1. Redis HIT awaits redis_read_hits before returning
    const hitRes = await loadMatrixWithFallback({ redis: telemetryRedis, db, nowMs });
    expect(hitRes?.dataSource).toBe('redis');
    expect(hincrbyCalls).toEqual([
      { key: REDIS_KEYS.CACHE_STATS, field: 'redis_read_hits', inc: 1 },
    ]);

    // 2. Reachable Redis MISS awaits turso_fallbacks before returning
    telemetryRedis.store.delete(REDIS_KEYS.CARRY_MATRIX);
    hincrbyCalls.length = 0;
    const missRes = await loadMatrixWithFallback({ redis: telemetryRedis, db, nowMs });
    expect(missRes?.dataSource).toBe('turso_fallback');
    expect(hincrbyCalls).toEqual([
      { key: REDIS_KEYS.CACHE_STATS, field: 'turso_fallbacks', inc: 1 },
    ]);

    // 3. Throwing Redis outage skips hincrby on the broken client
    const brokenCalls: string[] = [];
    const brokenRedis = {
      ...createThrowingRedis('ECONNREFUSED'),
      async hincrby(_key: string, field: string): Promise<number> {
        brokenCalls.push(field);
        return 1;
      },
    };
    const outageRes = await loadMatrixWithFallback({ redis: brokenRedis, db, nowMs });
    expect(outageRes?.dataSource).toBe('turso_fallback');
    expect(brokenCalls).toEqual([]);
  });
});
