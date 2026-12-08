import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDbClient,
  createPaperPosition,
  getFundingRange,
  getLatestMatrixSnapshot,
  getLatestQuote,
  getPaperFundingForPosition,
  runMigrations,
  upsertFundingSnapshots,
  type DbClient,
} from '@/lib/db';
import { normalizeFundingRate } from '@/lib/math';
import {
  funding7dKey,
  jupQuoteKey,
  lockKey,
  pctKey,
  REDIS_KEYS,
  REDIS_TTLS_SEC,
  setJson,
} from '@/lib/redis';
import {
  ASSETS,
  type AssetSymbol,
  type FundingSnapshotRow,
  type MarginTier,
  type MatrixSnapshotPayload,
  type QuoteSnapshotRow,
} from '@/lib/types';
import {
  canonicalizeHyperliquidHourTs,
  JOB_LOCK_KEYS,
  runFundingBackfillJob,
  runHyperliquidSettledSyncJob,
  runMatrixBuildJob,
  runPaperFundingAccrualJob,
  runPercentile30dJob,
  runTrailing7dFundingJob,
  runTursoSnapshotsJob,
  type CachedCoinGeckoDerivatives,
  type CachedCoinGeckoUnderlyings,
  type CachedHyperliquidCtx,
  type CachedHyperliquidMeta,
  type CachedPercentileRecord,
  type CachedTrailing7dRecord,
  type CollectorRedisClient,
} from '@/collector/jobs';

const HOUR_MS = 3_600_000;
const NOW_MS = Date.UTC(2026, 11, 6, 17, 25, 0);

interface StoredEntry {
  value: string;
  ttlSec?: number;
}

class InMemoryCollectorRedis implements CollectorRedisClient {
  public readonly store = new Map<string, StoredEntry>();
  public readonly ledger: string[] = [];

  async get(key: string): Promise<string | null> {
    return this.store.get(key)?.value ?? null;
  }

  async set(
    key: string,
    value: string,
    modeOrPx?: 'EX' | 'PX',
    ttl?: number,
    nxToken?: 'NX',
  ): Promise<string | null> {
    if (nxToken === 'NX' && this.store.has(key)) {
      return null;
    }
    this.store.set(key, {
      value,
      ttlSec: modeOrPx === 'EX' ? ttl : modeOrPx === 'PX' && ttl ? ttl / 1000 : undefined,
    });
    return 'OK';
  }

  async eval(script: string, _numkeys: number, ...args: (string | number)[]): Promise<unknown> {
    // RELEASE_LOCK_LUA
    if (script.includes("redis.call('DEL'")) {
      const key = String(args[0]);
      const token = String(args[1]);
      if (this.store.get(key)?.value === token) {
        this.store.delete(key);
        return 1;
      }
      return 0;
    }
    // TOKEN_BUCKET_LUA
    return [1, 0, '0.000000000'];
  }

  pipeline() {
    const ops: Array<() => void> = [];
    return {
      lpush: (_key: string, ...elements: string[]) => {
        ops.push(() => {
          for (const el of elements) {
            this.ledger.unshift(el);
          }
        });
      },
      ltrim: (_key: string, start: number, stop: number) => {
        ops.push(() => {
          const trimmed = this.ledger.slice(start, stop + 1);
          this.ledger.length = 0;
          this.ledger.push(...trimmed);
        });
      },
      exec: async (): Promise<[Error | null, unknown][]> => {
        for (const op of ops) {
          op();
        }
        return ops.map(() => [null, 'OK']);
      },
    };
  }

  async lrange(_key: string, start: number, stop: number): Promise<string[]> {
    return this.ledger.slice(start, stop + 1);
  }
}

const SOL_TIERS: MarginTier[] = [
  { lowerBoundUsd: 0, maxLeverage: 20, maintenanceMarginRate: 0.025 },
  { lowerBoundUsd: 70_000_000, maxLeverage: 10, maintenanceMarginRate: 0.05 },
];
const JUP_TIERS: MarginTier[] = [
  { lowerBoundUsd: 0, maxLeverage: 10, maintenanceMarginRate: 0.05 },
];
const BONK_TIERS: MarginTier[] = [
  { lowerBoundUsd: 0, maxLeverage: 10, maintenanceMarginRate: 0.05 },
];
const WIF_TIERS: MarginTier[] = [
  { lowerBoundUsd: 0, maxLeverage: 5, maintenanceMarginRate: 0.1 },
];

async function seedRedisCaches(redis: InMemoryCollectorRedis, ts: number): Promise<void> {
  const cgDeriv: CachedCoinGeckoDerivatives = {
    updatedAt: ts,
    derivativesUpdatedAt: ts,
    midPricesUpdatedAt: ts,
    derivatives: {
      fetchedAt: ts,
      byAsset: {
        SOL: {
          hyperliquid: {
            asset: 'SOL',
            venue: 'hyperliquid',
            exchangeId: 'hyperliquid',
            symbol: 'SOL-USD',
            base: 'SOL',
            target: 'USDC',
            contractType: 'perpetual',
            lastPrice: 62.25,
            indexPrice: 62.3,
            rawLastPrice: 62.25,
            rawIndexPrice: 62.3,
            fundingRatePerPeriod: 0.00001,
            rawFundingRatePctPoints: 0.001,
            indexBasisPercentage: 0.05,
            bidAskSpread: 0.0002,
            openInterestUsd: 277_000_000,
            h24Volume: 270_000_000,
            lastTraded: Math.floor(ts / 1000),
            lastTradedAtMs: ts,
          },
          binance: {
            asset: 'SOL',
            venue: 'binance',
            exchangeId: 'binance_futures',
            symbol: 'SOLUSDT',
            base: 'SOL',
            target: 'USDT',
            contractType: 'perpetual',
            lastPrice: 62.28,
            indexPrice: 62.3,
            rawLastPrice: 62.28,
            rawIndexPrice: 62.3,
            fundingRatePerPeriod: -0.00001,
            rawFundingRatePctPoints: -0.001,
            indexBasisPercentage: 0.04,
            bidAskSpread: 0.00015,
            openInterestUsd: 641_000_000,
            h24Volume: 2_100_000_000,
            lastTraded: Math.floor(ts / 1000),
            lastTradedAtMs: ts,
          },
        },
      },
    },
    midPrices: {
      fetchedAt: ts,
      prices: {
        SOL: 62.1,
        JUP: 0.2169,
        BONK: 0.000001895,
        WIF: 0.129,
      },
      tokens: {},
    },
  };

  const cgUnderlyings: CachedCoinGeckoUnderlyings = {
    updatedAt: ts,
    underlyings: {
      fetchedAt: ts,
      byAsset: {
        SOL: {
          asset: 'SOL',
          id: 'solana',
          symbol: 'sol',
          name: 'Solana',
          openInterestUsd: 3_884_000_000,
          oiChange1hPct: 1.2,
          oiChange24hPct: 11.3,
          rawFundingRatePctPoints: -0.0007,
          fundingRateFraction: -0.000007,
          currentPrice: 62.29,
          rawCurrentPrice: 62.29,
          priceChange24hPct: 11.5,
          totalVolumeUsd: 58_000_000_000,
        },
      },
    },
  };

  const hlCtx: CachedHyperliquidCtx = {
    updatedAt: ts,
    assetCtxsUpdatedAt: ts,
    predictedFundingsUpdatedAt: ts,
    l2UpdatedAt: ts,
    assetCtxs: {
      SOL: {
        asset: 'SOL',
        coin: 'SOL',
        priceScale: 1,
        markPrice: 62.27,
        oraclePrice: 62.3,
        midPrice: 62.27,
        rawMarkPrice: 62.27,
        rawOraclePrice: 62.3,
        fundingHourlyRate: 0.0000125,
        openInterestContracts: 4_448_533,
        openInterestUsd: 277_010_149.91,
        dayNotionalVolumeUsd: 277_797_999,
        premium: 0.0001,
        marginTiers: SOL_TIERS,
      },
      JUP: {
        asset: 'JUP',
        coin: 'JUP',
        priceScale: 1,
        markPrice: 0.217,
        oraclePrice: 0.2172,
        midPrice: 0.2171,
        rawMarkPrice: 0.217,
        rawOraclePrice: 0.2172,
        fundingHourlyRate: 0.0000125,
        openInterestContracts: 30_000_000,
        openInterestUsd: 6_510_000,
        dayNotionalVolumeUsd: 3_741_050,
        premium: 0.0001,
        marginTiers: JUP_TIERS,
      },
      BONK: {
        asset: 'BONK',
        coin: 'kBONK',
        priceScale: 1000,
        markPrice: 0.000001894,
        oraclePrice: 0.000001897,
        midPrice: 0.000001893,
        rawMarkPrice: 0.001894,
        rawOraclePrice: 0.001897,
        fundingHourlyRate: -0.0001,
        openInterestContracts: 925_000_000,
        openInterestUsd: 1_751_950,
        dayNotionalVolumeUsd: 422_188,
        premium: -0.0005,
        marginTiers: BONK_TIERS,
      },
      WIF: {
        asset: 'WIF',
        coin: 'WIF',
        priceScale: 1,
        markPrice: 0.1291,
        oraclePrice: 0.1293,
        midPrice: 0.12907,
        rawMarkPrice: 0.1291,
        rawOraclePrice: 0.1293,
        fundingHourlyRate: -0.00002,
        openInterestContracts: 16_000_000,
        openInterestUsd: 2_065_600,
        dayNotionalVolumeUsd: 895_612,
        premium: -0.0002,
        marginTiers: WIF_TIERS,
      },
    },
    predictedFundings: {
      SOL: {
        hyperliquid: {
          ...normalizeFundingRate({ venue: 'hyperliquid', rawRatePerPeriod: 0.0000125, intervalHours: 1, ts }),
          nextFundingTime: ts + HOUR_MS,
        },
        binance: {
          ...normalizeFundingRate({ venue: 'binance', rawRatePerPeriod: -0.00001229, intervalHours: 8, ts }),
          nextFundingTime: ts + 4 * HOUR_MS,
        },
        bybit: {
          ...normalizeFundingRate({ venue: 'bybit', rawRatePerPeriod: -0.00015836, intervalHours: 8, ts }),
          nextFundingTime: ts + 4 * HOUR_MS,
        },
      },
      JUP: {
        hyperliquid: {
          ...normalizeFundingRate({ venue: 'hyperliquid', rawRatePerPeriod: 0.0000125, intervalHours: 1, ts }),
          nextFundingTime: ts + HOUR_MS,
        },
        binance: {
          ...normalizeFundingRate({ venue: 'binance', rawRatePerPeriod: -0.00007961, intervalHours: 4, ts }),
          nextFundingTime: ts + 2 * HOUR_MS,
        },
        bybit: {
          ...normalizeFundingRate({ venue: 'bybit', rawRatePerPeriod: 0.00005, intervalHours: 4, ts }),
          nextFundingTime: ts + 2 * HOUR_MS,
        },
      },
      BONK: {
        hyperliquid: {
          ...normalizeFundingRate({ venue: 'hyperliquid', rawRatePerPeriod: -0.0001, intervalHours: 1, ts }),
          nextFundingTime: ts + HOUR_MS,
        },
        binance: {
          ...normalizeFundingRate({ venue: 'binance', rawRatePerPeriod: -0.00026, intervalHours: 4, ts }),
          nextFundingTime: ts + 2 * HOUR_MS,
        },
        bybit: {
          ...normalizeFundingRate({ venue: 'bybit', rawRatePerPeriod: -0.00021, intervalHours: 4, ts }),
          nextFundingTime: ts + 2 * HOUR_MS,
        },
      },
      WIF: {
        hyperliquid: {
          ...normalizeFundingRate({ venue: 'hyperliquid', rawRatePerPeriod: -0.00002, intervalHours: 1, ts }),
          nextFundingTime: ts + HOUR_MS,
        },
        binance: {
          ...normalizeFundingRate({ venue: 'binance', rawRatePerPeriod: 0.000038, intervalHours: 4, ts }),
          nextFundingTime: ts + 2 * HOUR_MS,
        },
        bybit: {
          ...normalizeFundingRate({ venue: 'bybit', rawRatePerPeriod: 0.00005, intervalHours: 4, ts }),
          nextFundingTime: ts + 2 * HOUR_MS,
        },
      },
    },
    l2ByAsset: {
      SOL: {
        asset: 'SOL',
        bookTime: ts,
        fetchedAt: ts,
        spreadBps: 0.16,
        slippageRateBySize: { 1000: 0.000008, 10000: 0.000051, 50000: 0.000096 },
        slippageBpsBySize: { 1000: 0.08, 10000: 0.51, 50000: 0.96 },
      },
    },
  };

  const hlMeta: CachedHyperliquidMeta = {
    updatedAt: ts,
    meta: {
      SOL: { asset: 'SOL', coin: 'SOL', universeIndex: 5, szDecimals: 2, maxLeverage: 20, marginTableId: 54, priceScale: 1, marginTiers: SOL_TIERS },
      JUP: { asset: 'JUP', coin: 'JUP', universeIndex: 90, szDecimals: 0, maxLeverage: 10, marginTableId: 51, priceScale: 1, marginTiers: JUP_TIERS },
      BONK: { asset: 'BONK', coin: 'kBONK', universeIndex: 85, szDecimals: 0, maxLeverage: 10, marginTableId: 52, priceScale: 1000, marginTiers: BONK_TIERS },
      WIF: { asset: 'WIF', coin: 'WIF', universeIndex: 98, szDecimals: 0, maxLeverage: 5, marginTableId: 5, priceScale: 1, marginTiers: WIF_TIERS },
    },
    marginTables: { 51: JUP_TIERS, 52: BONK_TIERS, 54: SOL_TIERS },
  };

  await setJson(redis, REDIS_KEYS.CG_DERIVATIVES, cgDeriv, REDIS_TTLS_SEC.CG_DERIVATIVES);
  await setJson(redis, REDIS_KEYS.CG_UNDERLYINGS, cgUnderlyings, REDIS_TTLS_SEC.CG_UNDERLYINGS);
  await setJson(redis, REDIS_KEYS.HL_CTX, hlCtx, REDIS_TTLS_SEC.HL_CTX);
  await setJson(redis, REDIS_KEYS.HL_META, hlMeta, REDIS_TTLS_SEC.HL_META);

  const solBuy10k: QuoteSnapshotRow = {
    asset: 'SOL',
    sizeUsd: 10000,
    side: 'buy',
    ts,
    inAmount: '10000000000',
    outAmount: '160482498000',
    feeBps: 2,
    router: 'metis',
    midPrice: 62.1,
    costBps: 3.3,
  };
  const solSell10k: QuoteSnapshotRow = {
    asset: 'SOL',
    sizeUsd: 10000,
    side: 'sell',
    ts,
    inAmount: '160482498000',
    outAmount: '9993326700',
    feeBps: 2,
    router: 'metis',
    midPrice: 62.1,
    costBps: 3.37,
  };
  await setJson(redis, jupQuoteKey('SOL', 10000, 'buy'), solBuy10k, REDIS_TTLS_SEC.JUP_QUOTE);
  await setJson(redis, jupQuoteKey('SOL', 10000, 'sell'), solSell10k, REDIS_TTLS_SEC.JUP_QUOTE);
}

describe('Collector Jobs (src/collector/jobs.ts)', () => {
  let db: DbClient;
  let redis: InMemoryCollectorRedis;

  beforeEach(async () => {
    db = createDbClient({ url: ':memory:' });
    await runMigrations(db);
    redis = new InMemoryCollectorRedis();
  });

  afterEach(() => {
    db.close();
    vi.restoreAllMocks();
  });

  it('enforces single-flight distributed lock and skips when lock is already held', async () => {
    await redis.set(lockKey(JOB_LOCK_KEYS.MATRIX_BUILD), 'other-holder', 'PX', 30_000, 'NX');
    const result = await runMatrixBuildJob(db, redis, { nowMs: NOW_MS });
    expect(result.acquired).toBe(false);
    expect(result.result).toBeUndefined();
    expect(await getLatestMatrixSnapshot(db)).toBeNull();
  });

  it('computes 30-day empirical funding percentiles and caches pct:{asset} with 3600s TTL', async () => {
    await seedRedisCaches(redis, NOW_MS);

    // Seed 100 historical SOL hourly rows spanning [0.000001 .. 0.000100]
    const rows: FundingSnapshotRow[] = Array.from({ length: 100 }, (_, i) => {
      const rate = (i + 1) * 0.000001;
      return {
        asset: 'SOL',
        venue: 'hyperliquid',
        ts: NOW_MS - (100 - i) * HOUR_MS,
        ratePerPeriod: rate,
        intervalHours: 1,
        hourlyRate: rate,
        openInterestUsd: 250_000_000,
      };
    });
    await upsertFundingSnapshots(db, rows);

    const pctRes = await runPercentile30dJob(db, redis, { nowMs: NOW_MS });
    expect(pctRes.acquired).toBe(true);
    // Current SOL rate = 0.0000125 -> strictly greater than 12 of 100 rows -> 12th percentile
    expect(pctRes.result?.computed.SOL?.sampleCount).toBe(100);
    expect(pctRes.result?.computed.SOL?.percentile).toBeCloseTo(12.0, 6);

    const stored = redis.store.get(pctKey('SOL'));
    expect(stored).toBeDefined();
    expect(stored?.ttlSec).toBe(REDIS_TTLS_SEC.PCT);
    const parsed = JSON.parse(stored!.value) as CachedPercentileRecord;
    expect(parsed.percentile).toBeCloseTo(12.0, 6);

    // onlyIfMissing skips SOL once cached
    const secondRun = await runPercentile30dJob(db, redis, { nowMs: NOW_MS, onlyIfMissing: true });
    expect(secondRun.result?.skipped).toContain('SOL');
  });

  it('builds carry:matrix in Redis (120s TTL) and persists Turso matrix_snapshot without fabricating missing quotes', async () => {
    await seedRedisCaches(redis, NOW_MS);

    const solHistory: FundingSnapshotRow[] = Array.from({ length: 168 }, (_, i) => ({
      asset: 'SOL',
      venue: 'hyperliquid',
      ts: NOW_MS - (i + 1) * HOUR_MS,
      ratePerPeriod: 0.0000125,
      intervalHours: 1,
      hourlyRate: 0.0000125,
      openInterestUsd: 270_000_000,
    }));
    await upsertFundingSnapshots(db, solHistory);
    await runPercentile30dJob(db, redis, { nowMs: NOW_MS });

    const buildRes = await runMatrixBuildJob(db, redis, { nowMs: NOW_MS });
    expect(buildRes.acquired).toBe(true);
    expect(buildRes.result?.populatedAssets).toBe(4);
    expect(buildRes.result?.completeQuotePairs).toBe(1); // Only SOL $10k seeded
    expect(buildRes.result?.totalVerdicts).toBe(ASSETS.length * 9); // 10 assets * 3 sizes * 3 leverages

    // Redis carry:matrix written with 120s TTL
    const redisEntry = redis.store.get(REDIS_KEYS.CARRY_MATRIX);
    expect(redisEntry?.ttlSec).toBe(REDIS_TTLS_SEC.CARRY_MATRIX);
    const payload = JSON.parse(redisEntry!.value) as MatrixSnapshotPayload;
    expect(payload.verdicts.SOL![10000]![2]!.label).toBe('VIABLE CARRY');
    // Unseeded SOL $50k quote MUST stay null (zero fabrication)
    expect(payload.quotes.SOL![50000]!.roundTripCostUsd).toBeNull();
    expect(payload.verdicts.SOL![50000]![2]!.totalFrictionUsd).toBeNull();

    // Turso fallback row saved cleanly
    const tursoSnap = await getLatestMatrixSnapshot(db);
    expect(tursoSnap).not.toBeNull();
    expect(tursoSnap?.updatedAt).toBe(NOW_MS);
    expect(tursoSnap?.payload.assets.SOL?.spotMidPrice).toBe(62.1);
  });

  it('persists fallback HL row only when hour is uncovered, then skips without overwriting on repeated ticks', async () => {
    await seedRedisCaches(redis, NOW_MS);

    // Empty DB -> no row covers current hour yet -> writes 12 rows (4 HL fallback + 4 binance + 4 bybit)
    const first = await runTursoSnapshotsJob(db, redis, { nowMs: NOW_MS });
    expect(first.acquired).toBe(true);
    expect(first.result?.fundingRowsWritten).toBe(12); // 4 assets x 3 venues
    expect(first.result?.quoteRowsWritten).toBe(2); // SOL $10k buy + sell

    // Running again 5 minutes later inside the same hour skips HL (already covered) -> writes only 8 (bin+bybit)
    const second = await runTursoSnapshotsJob(db, redis, { nowMs: NOW_MS + 5 * 60_000 });
    expect(second.acquired).toBe(true);
    expect(second.result?.fundingRowsWritten).toBe(8);

    const solHlRows = await getFundingRange(db, 'SOL', 'hyperliquid', NOW_MS - HOUR_MS, NOW_MS + HOUR_MS);
    expect(solHlRows).toHaveLength(1);
    expect(solHlRows[0]!.ts).toBe(Math.floor(NOW_MS / HOUR_MS) * HOUR_MS);

    const jupBinRows = await getFundingRange(db, 'JUP', 'binance', NOW_MS - HOUR_MS, NOW_MS + HOUR_MS);
    expect(jupBinRows).toHaveLength(1);
    expect(jupBinRows[0]!.intervalHours).toBe(4);

    const latestBuy = await getLatestQuote(db, 'SOL', 10000, 'buy');
    expect(latestBuy?.costBps).toBe(3.3);
  });

  it('canonicalizes ms-jittered HL fundingHistory timestamps in backfill and never creates same-hour duplicates or overwrites settled rates', async () => {
    const hourBoundary = Math.floor(NOW_MS / HOUR_MS) * HOUR_MS; // 17:00:00.000Z
    const settledRate = 0.0000053369;
    const prevSettledRate = 0.000009045;

    // Simulate real Hyperliquid fundingHistory response with +14ms / +64ms settlement jitter
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { coin?: string };
      const coin = body.coin ?? 'SOL';
      const payload = [
        { coin, fundingRate: String(prevSettledRate), premium: '0.0001', time: hourBoundary - HOUR_MS + 14 },
        { coin, fundingRate: String(settledRate), premium: '0.0001', time: hourBoundary + 64 },
      ];
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    // Step 1: Backfill canonicalizes jittered timestamps to exact top-of-hour (ts % HOUR_MS === 0)
    const backfillRes = await runFundingBackfillJob(db, redis, { nowMs: NOW_MS });
    expect(backfillRes.acquired).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(ASSETS.length);

    // Step 2: Seed Redis with a DIFFERENT predicted rate (0.0000125) for the next hour and run runTursoSnapshotsJob
    await seedRedisCaches(redis, NOW_MS);
    const snapRes = await runTursoSnapshotsJob(db, redis, { nowMs: NOW_MS });
    expect(snapRes.acquired).toBe(true);
    // All 4 HL hours are already covered by settled backfill -> only 4 binance + 4 bybit written!
    expect(snapRes.result?.fundingRowsWritten).toBe(8);

    // Verify 0 same-hour duplicates and settled rate preserved verbatim (NOT overwritten by 0.0000125)
    for (const asset of ASSETS) {
      const rows = await getFundingRange(db, asset, 'hyperliquid', hourBoundary - 2 * HOUR_MS, NOW_MS + HOUR_MS);
      expect(rows).toHaveLength(2);
      expect(rows[0]!.ts).toBe(hourBoundary - HOUR_MS);
      expect(rows[0]!.ts % HOUR_MS).toBe(0);
      expect(rows[0]!.hourlyRate).toBeCloseTo(prevSettledRate, 12);
      expect(rows[1]!.ts).toBe(hourBoundary);
      expect(rows[1]!.ts % HOUR_MS).toBe(0);
      expect(rows[1]!.hourlyRate).toBeCloseTo(settledRate, 12);
    }

    // Also verify runTursoSnapshotsJob skips even if a legacy DB row still has +64ms jitter
    const nextHour = hourBoundary + HOUR_MS;
    await upsertFundingSnapshots(db, [
      {
        asset: 'SOL',
        venue: 'hyperliquid',
        ts: nextHour + 64,
        ratePerPeriod: 0.0000077,
        intervalHours: 1,
        hourlyRate: 0.0000077,
        openInterestUsd: null,
      },
    ]);
    await seedRedisCaches(redis, nextHour + 15 * 60_000);
    await runTursoSnapshotsJob(db, redis, { nowMs: nextHour + 15 * 60_000 });
    const nextHourRows = await getFundingRange(db, 'SOL', 'hyperliquid', nextHour, nextHour + HOUR_MS - 1);
    expect(nextHourRows).toHaveLength(1);
    expect(nextHourRows[0]!.hourlyRate).toBeCloseTo(0.0000077, 12);
  });

  it('replaces a temporary fallback HL row on the exact same top-of-hour PK when runHyperliquidSettledSyncJob runs', async () => {
    const hourBoundary = canonicalizeHyperliquidHourTs(Math.floor(NOW_MS / HOUR_MS) * HOUR_MS);
    await seedRedisCaches(redis, NOW_MS);

    // Before settled sync: runTursoSnapshotsJob inserts temporary fallback row (rate 0.0000125) at exact hourBoundary
    await runTursoSnapshotsJob(db, redis, { nowMs: NOW_MS });
    const beforeRows = await getFundingRange(db, 'SOL', 'hyperliquid', hourBoundary - HOUR_MS, NOW_MS);
    expect(beforeRows).toHaveLength(1);
    expect(beforeRows[0]!.ts).toBe(hourBoundary);
    expect(beforeRows[0]!.hourlyRate).toBeCloseTo(0.0000125, 12);

    // Hourly settled sync arrives with authoritative settled rate (0.0000081) at hourBoundary + 52ms
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { coin?: string };
      const coin = body.coin ?? 'SOL';
      return new Response(
        JSON.stringify([{ coin, fundingRate: '0.0000081', premium: '0.0001', time: hourBoundary + 52 }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const syncRes = await runHyperliquidSettledSyncJob(db, redis, { nowMs: NOW_MS, lookbackHours: 3 });
    expect(syncRes.acquired).toBe(true);
    expect(syncRes.result?.totalUpsertedRows).toBe(ASSETS.length);

    // Exact same PK replaced -> still 1 row for hourBoundary, now holding authoritative settled rate!
    const afterRows = await getFundingRange(db, 'SOL', 'hyperliquid', hourBoundary - HOUR_MS, NOW_MS);
    expect(afterRows).toHaveLength(1);
    expect(afterRows[0]!.ts).toBe(hourBoundary);
    expect(afterRows[0]!.hourlyRate).toBeCloseTo(0.0000081, 12);
  });

  it('accrues settled Hyperliquid paper funding idempotently and skips upstream calls when no open positions exist', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // No open positions -> zero HTTP calls
    const emptyRes = await runPaperFundingAccrualJob(db, redis, { nowMs: NOW_MS });
    expect(emptyRes.acquired).toBe(true);
    expect(emptyRes.result?.openPositions).toBe(0);
    expect(emptyRes.result?.assetsQueried).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Create 1 open SOL paper position ($10,000 notional, 2x)
    const openedAt = NOW_MS - 3 * HOUR_MS;
    const position = await createPaperPosition(db, {
      ownerId: 'trader-1',
      asset: 'SOL',
      sizeUsd: 10_000,
      leverage: 2,
      openedAt,
      entrySpot: 62.1,
      entryPerp: 62.2,
      entryCostUsd: 18.0,
    });

    const settledPrints = [
      { coin: 'SOL', fundingRate: '0.00001', premium: '0.0001', time: openedAt + HOUR_MS },
      { coin: 'SOL', fundingRate: '-0.00002', premium: '-0.0002', time: openedAt + 2 * HOUR_MS },
    ];
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify(settledPrints), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const firstAccrual = await runPaperFundingAccrualJob(db, redis, { nowMs: NOW_MS });
    expect(firstAccrual.acquired).toBe(true);
    expect(firstAccrual.result?.openPositions).toBe(1);
    expect(firstAccrual.result?.assetsQueried).toBe(1);
    expect(firstAccrual.result?.fundingRowsInserted).toBe(2);

    const rows = await getPaperFundingForPosition(db, position.id);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.amountUsd).toBeCloseTo(10_000 * 0.00001, 10); // +$0.10 received
    expect(rows[1]!.amountUsd).toBeCloseTo(10_000 * -0.00002, 10); // -$0.20 paid

    // Second accrual run is 100% idempotent (INSERT OR IGNORE -> 0 new rows)
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify(settledPrints), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const secondAccrual = await runPaperFundingAccrualJob(db, redis, { nowMs: NOW_MS });
    expect(secondAccrual.result?.fundingRowsInserted).toBe(0);
    expect(await getPaperFundingForPosition(db, position.id)).toHaveLength(2);
  });

  it('caches 7-day cross-venue averages hourly in Redis and performs zero Turso funding_snapshot scans on subsequent 60s matrix builds', async () => {
    await seedRedisCaches(redis, NOW_MS);

    await upsertFundingSnapshots(db, [
      {
        asset: 'SOL',
        venue: 'hyperliquid',
        ts: NOW_MS - HOUR_MS,
        ratePerPeriod: 0.00001,
        intervalHours: 1,
        hourlyRate: 0.00001,
        openInterestUsd: 270_000_000,
      },
      {
        asset: 'SOL',
        venue: 'binance',
        ts: NOW_MS - 2 * HOUR_MS,
        ratePerPeriod: 0.00008,
        intervalHours: 8,
        hourlyRate: 0.00001,
        openInterestUsd: 641_000_000,
      },
      {
        asset: 'SOL',
        venue: 'binance',
        ts: NOW_MS - HOUR_MS,
        ratePerPeriod: 0.00016,
        intervalHours: 8,
        hourlyRate: 0.00002,
        openInterestUsd: 641_000_000,
      },
      {
        asset: 'JUP',
        venue: 'bybit',
        ts: NOW_MS - HOUR_MS,
        ratePerPeriod: 0.00004,
        intervalHours: 4,
        hourlyRate: 0.00001,
        openInterestUsd: null,
      },
      {
        asset: 'BONK',
        venue: 'hyperliquid',
        ts: NOW_MS - HOUR_MS,
        ratePerPeriod: -0.00005,
        intervalHours: 1,
        hourlyRate: -0.00005,
        openInterestUsd: 1_750_000,
      },
      {
        asset: 'WIF',
        venue: 'hyperliquid',
        ts: NOW_MS - HOUR_MS,
        ratePerPeriod: 0.00002,
        intervalHours: 1,
        hourlyRate: 0.00002,
        openInterestUsd: 2_000_000,
      },
    ]);

    // Step 1: Hourly job computes and caches all 4 `funding:7d:{asset}` keys with 3600s TTL
    const hourlyRes = await runTrailing7dFundingJob(db, redis, { nowMs: NOW_MS });
    expect(hourlyRes.acquired).toBe(true);
    expect(hourlyRes.result?.errors).toEqual([]);
    expect(hourlyRes.result?.computed.SOL?.binance.sampleCount).toBe(2);
    expect(hourlyRes.result?.computed.SOL?.binance.averageHourlyRate).toBeCloseTo(0.000015, 10);

    const solStored = redis.store.get(funding7dKey('SOL'));
    expect(solStored).toBeDefined();
    expect(solStored?.ttlSec).toBe(REDIS_TTLS_SEC.FUNDING_7D);
    const parsedSol = JSON.parse(solStored!.value) as CachedTrailing7dRecord;
    expect(parsedSol.venues.binance.sampleCount).toBe(2);
    expect(parsedSol.venues.binance.averageHourlyRate).toBeCloseTo(0.000015, 10);

    // onlyIfMissing skips cached assets
    const skippedRes = await runTrailing7dFundingJob(db, redis, {
      nowMs: NOW_MS,
      onlyIfMissing: true,
    });
    expect(skippedRes.result?.skipped).toEqual(['SOL', 'JUP', 'BONK', 'WIF']);

    // Step 2: 60s runMatrixBuildJob reads Redis cache with ZERO Turso `funding_snapshot` queries
    const executeSpy = vi.spyOn(db, 'execute');
    const buildRes = await runMatrixBuildJob(db, redis, { nowMs: NOW_MS });
    expect(buildRes.acquired).toBe(true);
    const payload = buildRes.result!.payload;

    expect(payload.venues.SOL?.binance?.trailing7dSampleCount).toBe(2);
    expect(payload.venues.SOL?.binance?.trailing7dHourlyRate).toBeCloseTo(0.000015, 10);
    expect(payload.venues.JUP?.bybit?.trailing7dSampleCount).toBe(1);
    expect(payload.venues.JUP?.bybit?.trailing7dHourlyRate).toBeCloseTo(0.00001, 10);

    const fundingSnapshotQueries = executeSpy.mock.calls.filter((call) => {
      const arg: unknown = call[0];
      const sql =
        typeof arg === 'string'
          ? arg
          : typeof arg === 'object' && arg !== null && 'sql' in arg
            ? String((arg as { sql: unknown }).sql)
            : '';
      return sql.includes('funding_snapshot');
    });
    expect(fundingSnapshotQueries).toHaveLength(0);

    // Step 3: If a single asset cache entry is missing (cold/expired), runMatrixBuildJob
    // self-heals once from Turso and backfills Redis so the next tick does 0 scans again
    redis.store.delete(funding7dKey('SOL'));
    executeSpy.mockClear();

    const healRes = await runMatrixBuildJob(db, redis, { nowMs: NOW_MS });
    expect(healRes.acquired).toBe(true);
    expect(healRes.result!.payload.venues.SOL?.binance?.trailing7dSampleCount).toBe(2);
    expect(redis.store.get(funding7dKey('SOL'))?.ttlSec).toBe(REDIS_TTLS_SEC.FUNDING_7D);

    executeSpy.mockClear();
    const afterHealRes = await runMatrixBuildJob(db, redis, { nowMs: NOW_MS });
    expect(afterHealRes.acquired).toBe(true);
    const secondRunFundingQueries = executeSpy.mock.calls.filter((call) => {
      const arg: unknown = call[0];
      const sql =
        typeof arg === 'string'
          ? arg
          : typeof arg === 'object' && arg !== null && 'sql' in arg
            ? String((arg as { sql: unknown }).sql)
            : '';
      return sql.includes('funding_snapshot');
    });
    expect(secondRunFundingQueries).toHaveLength(0);
  });

  it('covers all 10 Tier-2 deep-quoted assets cleanly', () => {
    expect(ASSETS).toEqual([
      'SOL',
      'JUP',
      'BONK',
      'WIF',
      'PUMP',
      'FARTCOIN',
      'GRASS',
      'PYTH',
      'JTO',
      'MET',
    ] as AssetSymbol[]);
  });
});
