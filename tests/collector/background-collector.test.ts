import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDbClient,
  runMigrations,
  upsertQuoteSnapshots,
  type DbClient,
} from '@/lib/db';
import {
  funding7dKey,
  jupQuoteKey,
  pctKey,
  REDIS_KEYS,
  REDIS_TTLS_SEC,
  setJson,
} from '@/lib/redis';
import type { MatrixSnapshotPayload, QuoteSnapshotRow } from '@/lib/types';
import {
  runMatrixBuildJob,
  TURSO_QUOTE_FALLBACK_MAX_AGE_MS,
  type CachedCoinGeckoDerivatives,
  type CachedHyperliquidCtx,
  type CachedHyperliquidMeta,
} from '@/collector/jobs';
import {
  BG_THRESHOLDS_MS,
  BG_TS_KEYS,
  runScheduledCollectorCycle,
  SCHED_EXEC_KEY_PREFIX,
  SCHED_EXEC_TTL_SEC,
  triggerBackgroundRefreshIfNeeded,
  type BackgroundCollectorJobs,
  type BackgroundCollectorRedisClient,
} from '@/lib/server/background-collector';

interface StoredValue {
  value: string;
  ttlSec?: number;
}

class InMemoryBgRedis implements BackgroundCollectorRedisClient {
  public readonly store = new Map<string, StoredValue>();
  public readonly ledger: string[] = [];

  async get(key: string): Promise<string | null> {
    return this.store.get(key)?.value ?? null;
  }

  async set(
    key: string,
    value: string,
    modeOrToken?: 'EX' | 'PX',
    ttl?: number,
    nxToken?: 'NX',
  ): Promise<string | null> {
    if (nxToken === 'NX' && this.store.has(key)) {
      return null;
    }
    this.store.set(key, {
      value,
      ttlSec: modeOrToken === 'EX' ? ttl : modeOrToken === 'PX' && ttl ? ttl / 1000 : undefined,
    });
    return 'OK';
  }

  async eval(script: string, _numkeys: number, ...args: (string | number)[]): Promise<unknown> {
    if (script.includes("redis.call('DEL'")) {
      const key = String(args[0]);
      const token = String(args[1]);
      if (this.store.get(key)?.value === token) {
        this.store.delete(key);
        return 1;
      }
      return 0;
    }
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

const EMPTY_PAYLOAD: MatrixSnapshotPayload = {
  updatedAt: Date.UTC(2026, 11, 6, 18, 0, 0),
  stale: false,
  dataSource: 'redis',
  assets: {},
  quotes: {},
  venues: {},
  verdicts: {},
};

function createTrackedJobs(callOrder: string[]): {
  jobs: BackgroundCollectorJobs;
  spies: Record<keyof BackgroundCollectorJobs, ReturnType<typeof vi.fn>>;
} {
  const spies = {
    runMigrations: vi.fn(async () => {
      callOrder.push('migrations');
      return { statementsExecuted: 7 };
    }),
    runCoinGeckoPollJob: vi.fn(async () => {
      callOrder.push('coingecko');
      return {
        acquired: true,
        result: { derivativesAssets: 4, underlyingsAssets: 4, midPricesAssets: 4, errors: [] },
      };
    }),
    runHyperliquidPollJob: vi.fn(async (_redis, opts?: { refreshMeta?: boolean }) => {
      callOrder.push(opts?.refreshMeta ? 'hyperliquid:meta' : 'hyperliquid');
      return {
        acquired: true,
        result: {
          assetCtxCount: 4,
          predictedFundingAssets: 4,
          l2BookAssets: 4,
          metaRefreshed: Boolean(opts?.refreshMeta),
          errors: [],
        },
      };
    }),
    runJupiterQuotesJob: vi.fn(async () => {
      callOrder.push('jupiter');
      return {
        acquired: true,
        result: { attempted: 24, succeeded: 24, failed: 0, skippedNoMidPrice: 0, errors: [] },
      };
    }),
    runMatrixBuildJob: vi.fn(async () => {
      callOrder.push('matrix');
      return {
        acquired: true,
        result: {
          payload: EMPTY_PAYLOAD,
          populatedAssets: 4,
          completeQuotePairs: 12,
          totalVerdicts: 36,
        },
      };
    }),
    runTursoSnapshotsJob: vi.fn(async () => {
      callOrder.push('turso-snapshots');
      return { acquired: true, result: { fundingRowsWritten: 8, quoteRowsWritten: 24 } };
    }),
    runHyperliquidSettledSyncJob: vi.fn(async () => {
      callOrder.push('hl-settled-sync');
      return {
        acquired: true,
        result: { lookbackHours: 3, upsertedByAsset: {}, totalUpsertedRows: 12, errors: [] },
      };
    }),
    runPercentile30dJob: vi.fn(async () => {
      callOrder.push('percentile30d');
      return { acquired: true, result: { computed: {}, skipped: [], errors: [] } };
    }),
    runTrailing7dFundingJob: vi.fn(async () => {
      callOrder.push('trailing7d');
      return { acquired: true, result: { computed: {}, skipped: [], errors: [] } };
    }),
    runPaperFundingAccrualJob: vi.fn(async () => {
      callOrder.push('paper-accrual');
      return {
        acquired: true,
        result: {
          openPositions: 0,
          assetsQueried: 0,
          fundingRowsCandidate: 0,
          fundingRowsInserted: 0,
          errors: [],
        },
      };
    }),
    runSpotSafetyJob: vi.fn(async () => {
      callOrder.push('spot-safety');
      return { acquired: true, result: { fetched: [], skipped: [], errors: [] } };
    }),
    runFundingBackfillJob: vi.fn(async () => {
      callOrder.push('backfill');
      return { acquired: true, result: { assets: [], totalUpsertedRows: 0, errors: [] } };
    }),
  };

  return {
    jobs: spies as unknown as BackgroundCollectorJobs,
    spies,
  };
}

describe('Cloud Background & Scheduled Collector (src/lib/server/background-collector.ts)', () => {
  let db: DbClient;
  let redis: InMemoryBgRedis;
  const baseNowMs = Date.UTC(2026, 11, 6, 19, 0, 0);

  beforeEach(async () => {
    db = createDbClient({ url: ':memory:' });
    await runMigrations(db);
    redis = new InMemoryBgRedis();
  });

  afterEach(() => {
    db.close();
    vi.restoreAllMocks();
  });

  it('deduplicates runScheduledCollectorCycle by executionId via SET sched:exec:<id> 1 EX 3600 NX', async () => {
    const callOrder: string[] = [];
    const { jobs, spies } = createTrackedJobs(callOrder);
    const executionId = 'vss-exec-001';

    const first = await runScheduledCollectorCycle(
      { executionId, scheduledAt: new Date(baseNowMs) },
      { db, redis, now: () => baseNowMs, jobs, skipMigrationCache: true },
    );

    expect(first.status).toBe('completed');
    expect(first.executionId).toBe(executionId);
    expect(first.phaseARan).toBe(true);
    expect(first.phaseBRan).toBe(true);
    expect(first.jupiterQuotesSucceeded).toBe(24);
    expect(first.tursoSnapshotsRan).toBe(true);
    expect(first.hourlyMaintenanceRan).toBe(true);

    // Dedup key persisted with 3600s TTL
    const execKey = redis.store.get(`${SCHED_EXEC_KEY_PREFIX}${executionId}`);
    expect(execKey?.value).toBe('1');
    expect(execKey?.ttlSec).toBe(SCHED_EXEC_TTL_SEC);

    // Exact Phase-A -> Phase-B -> Turso -> Hourly order
    expect(callOrder[0]).toBe('migrations');
    expect(callOrder.slice(1, 3).sort()).toEqual(['coingecko', 'hyperliquid']);
    expect(callOrder.slice(3)).toEqual([
      'matrix',
      'jupiter',
      'matrix',
      'turso-snapshots',
      'backfill',
      'hl-settled-sync',
      'hyperliquid:meta',
      'percentile30d',
      'trailing7d',
      'spot-safety',
      'paper-accrual',
    ]);

    // Second delivery with identical executionId is deduplicated cleanly
    const second = await runScheduledCollectorCycle(
      { executionId, scheduledAt: new Date(baseNowMs) },
      { db, redis, now: () => baseNowMs + 5_000, jobs, skipMigrationCache: true },
    );
    expect(second.status).toBe('duplicate_execution');
    expect(spies.runCoinGeckoPollJob).toHaveBeenCalledTimes(1);
    expect(spies.runJupiterQuotesJob).toHaveBeenCalledTimes(1);
  });

  it('skips Turso snapshots (< 5m) and hourly maintenance (< 55m when pct:SOL and funding:7d:SOL exist) on subsequent scheduled runs', async () => {
    const callOrder: string[] = [];
    const { jobs, spies } = createTrackedJobs(callOrder);

    await setJson(redis, BG_TS_KEYS.TURSO_SNAP, baseNowMs - 60_000, 3600);
    await setJson(redis, BG_TS_KEYS.HOURLY, baseNowMs - 10 * 60_000, 3600);
    await setJson(redis, pctKey('SOL'), { percentile: 52.1, sampleCount: 720 }, 3600);
    await setJson(
      redis,
      funding7dKey('SOL'),
      {
        asset: 'SOL',
        venues: {
          hyperliquid: { averageHourlyRate: 0.00001, averageApr: 0.0876, sampleCount: 168 },
          binance: { averageHourlyRate: 0.00001, averageApr: 0.0876, sampleCount: 168 },
          bybit: { averageHourlyRate: 0.00001, averageApr: 0.0876, sampleCount: 168 },
        },
        windowFromTs: baseNowMs - 7 * 24 * 3_600_000,
        windowToTs: baseNowMs,
        updatedAt: baseNowMs - 10 * 60_000,
      },
      3600,
    );

    const res = await runScheduledCollectorCycle(
      { executionId: 'vss-exec-002' },
      { db, redis, now: () => baseNowMs, jobs, skipMigrationCache: true },
    );

    expect(res.status).toBe('completed');
    expect(res.tursoSnapshotsRan).toBe(false);
    expect(res.hourlyMaintenanceRan).toBe(false);
    expect(spies.runTursoSnapshotsJob).not.toHaveBeenCalled();
    expect(spies.runPercentile30dJob).not.toHaveBeenCalled();
    expect(spies.runTrailing7dFundingJob).not.toHaveBeenCalled();
    expect(spies.runHyperliquidSettledSyncJob).not.toHaveBeenCalled();
    expect(spies.runPaperFundingAccrualJob).not.toHaveBeenCalled();
  });

  it('runs hourly maintenance even if bg:ts:hourly is recent whenever pct:SOL or funding:7d:SOL is missing', async () => {
    const callOrder: string[] = [];
    const { jobs, spies } = createTrackedJobs(callOrder);

    await setJson(redis, BG_TS_KEYS.TURSO_SNAP, baseNowMs - 60_000, 3600);
    await setJson(redis, BG_TS_KEYS.HOURLY, baseNowMs - 10 * 60_000, 3600);
    // pct:SOL and funding:7d:SOL intentionally absent

    const res = await runScheduledCollectorCycle(
      { executionId: 'vss-exec-003' },
      { db, redis, now: () => baseNowMs, jobs, skipMigrationCache: true },
    );

    expect(res.status).toBe('completed');
    expect(res.hourlyMaintenanceRan).toBe(true);
    expect(spies.runPercentile30dJob).toHaveBeenCalledTimes(1);
    expect(spies.runTrailing7dFundingJob).toHaveBeenCalledTimes(1);
    expect(spies.runHyperliquidSettledSyncJob).toHaveBeenCalledTimes(1);
  });

  it('skips triggerBackgroundRefreshIfNeeded when fresh (< 300s & !stale) or within 240s cooldown', async () => {
    const callOrder: string[] = [];
    const { jobs, spies } = createTrackedJobs(callOrder);

    const freshRes = await triggerBackgroundRefreshIfNeeded(
      { stale: false, ageSeconds: BG_THRESHOLDS_MS.TRIGGER_AGE_SEC - 1 },
      { db, redis, now: () => baseNowMs, jobs, skipMigrationCache: true },
    );
    expect(freshRes.status).toBe('fresh_skip');
    expect(spies.runCoinGeckoPollJob).not.toHaveBeenCalled();

    // Recent bg:ts:last_run (< 240s ago) triggers cooldown skip even when stale=true
    await setJson(redis, BG_TS_KEYS.LAST_RUN, baseNowMs - 25_000, 3600);
    const cooldownRes = await triggerBackgroundRefreshIfNeeded(
      { stale: true, ageSeconds: 360 },
      { db, redis, now: () => baseNowMs, jobs, skipMigrationCache: true },
    );
    expect(cooldownRes.status).toBe('cooldown_skip');
    expect(spies.runCoinGeckoPollJob).not.toHaveBeenCalled();
  });

  it('prevents concurrent duplicate refreshes via single-flight lock:cloud-collect', async () => {
    const callOrder: string[] = [];
    const { jobs, spies } = createTrackedJobs(callOrder);

    // Make Phase-A CG poll async so concurrent visitors collide on lock:cloud-collect
    spies.runCoinGeckoPollJob.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      callOrder.push('coingecko');
      return {
        acquired: true,
        result: { derivativesAssets: 4, underlyingsAssets: 4, midPricesAssets: 4, errors: [] },
      };
    });

    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        triggerBackgroundRefreshIfNeeded(
          { stale: true, ageSeconds: 150 },
          { db, redis, now: () => baseNowMs, jobs, skipMigrationCache: true },
        ),
      ),
    );

    const completed = results.filter((r) => r.status === 'completed');
    const lockHeld = results.filter((r) => r.status === 'lock_held');

    expect(completed).toHaveLength(1);
    expect(lockHeld).toHaveLength(7);
    expect(spies.runCoinGeckoPollJob).toHaveBeenCalledTimes(1);
    expect(spies.runJupiterQuotesJob).toHaveBeenCalledTimes(1);
  });

  it('runs Phase A only when bg:ts:last_jup < 120s old, and runs Phase A + Phase B when >= 120s old', async () => {
    const callOrder1: string[] = [];
    const tracked1 = createTrackedJobs(callOrder1);

    // Recent Jupiter quotes (60s ago < 120s) -> Phase A only!
    await setJson(redis, BG_TS_KEYS.LAST_JUP, baseNowMs - 60_000, 3600);

    const phaseAOnly = await triggerBackgroundRefreshIfNeeded(
      { stale: false, ageSeconds: BG_THRESHOLDS_MS.TRIGGER_AGE_SEC },
      { db, redis, now: () => baseNowMs, jobs: tracked1.jobs, skipMigrationCache: true },
    );

    expect(phaseAOnly.status).toBe('completed');
    expect(phaseAOnly.phaseARan).toBe(true);
    expect(phaseAOnly.phaseBRan).toBe(false);
    expect(tracked1.spies.runMatrixBuildJob).toHaveBeenCalledTimes(1);
    expect(tracked1.spies.runJupiterQuotesJob).not.toHaveBeenCalled();

    // Advance clock past 240s cooldown AND past 180s Jupiter threshold -> Phase A + Phase B!
    const laterNowMs = baseNowMs + 250_000; // last_jup is now 310s old >= 180s; last_run is 250s old >= 240s
    const callOrder2: string[] = [];
    const tracked2 = createTrackedJobs(callOrder2);

    const fullRefresh = await triggerBackgroundRefreshIfNeeded(
      { stale: false, ageSeconds: BG_THRESHOLDS_MS.TRIGGER_AGE_SEC + 15 },
      { db, redis, now: () => laterNowMs, jobs: tracked2.jobs, skipMigrationCache: true },
    );

    expect(fullRefresh.status).toBe('completed');
    expect(fullRefresh.phaseARan).toBe(true);
    expect(fullRefresh.phaseBRan).toBe(true);
    expect(fullRefresh.jupiterQuotesSucceeded).toBe(24);
    expect(tracked2.spies.runMatrixBuildJob).toHaveBeenCalledTimes(2);
    expect(tracked2.spies.runJupiterQuotesJob).toHaveBeenCalledTimes(1);
  });

  it('never throws unhandled errors when an individual upstream job fails', async () => {
    const callOrder: string[] = [];
    const { jobs, spies } = createTrackedJobs(callOrder);
    spies.runCoinGeckoPollJob.mockRejectedValueOnce(new Error('CoinGecko 503 transient'));
    spies.runJupiterQuotesJob.mockRejectedValueOnce(new Error('Jupiter timeout'));

    const res = await runScheduledCollectorCycle(
      { executionId: 'vss-exec-err' },
      { db, redis, now: () => baseNowMs, jobs, skipMigrationCache: true },
    );

    expect(res.status).toBe('completed');
    expect(res.errors.some((e) => e.includes('CoinGecko 503 transient'))).toBe(true);
    expect(res.errors.some((e) => e.includes('Jupiter timeout'))).toBe(true);
    // Matrix build still ran cleanly despite single upstream hiccups
    expect(spies.runMatrixBuildJob).toHaveBeenCalledTimes(2);
  });

  it('hydrates expired Redis Jupiter quotes from Turso quote_snapshot ONLY when <= 30 min old in runMatrixBuildJob', async () => {
    const cgDeriv: CachedCoinGeckoDerivatives = {
      updatedAt: baseNowMs,
      derivativesUpdatedAt: baseNowMs,
      midPricesUpdatedAt: baseNowMs,
      derivatives: { fetchedAt: baseNowMs, byAsset: {} },
      midPrices: { fetchedAt: baseNowMs, prices: { SOL: 62.1 }, tokens: {} },
    };
    const hlCtx: CachedHyperliquidCtx = {
      updatedAt: baseNowMs,
      assetCtxsUpdatedAt: baseNowMs,
      predictedFundingsUpdatedAt: baseNowMs,
      l2UpdatedAt: baseNowMs,
      assetCtxs: {},
      predictedFundings: {},
      l2ByAsset: {},
    };
    const hlMeta: CachedHyperliquidMeta = {
      updatedAt: baseNowMs,
      meta: {},
      marginTables: {},
    };
    await setJson(redis, REDIS_KEYS.CG_DERIVATIVES, cgDeriv, REDIS_TTLS_SEC.CG_DERIVATIVES);
    await setJson(redis, REDIS_KEYS.HL_CTX, hlCtx, REDIS_TTLS_SEC.HL_CTX);
    await setJson(redis, REDIS_KEYS.HL_META, hlMeta, REDIS_TTLS_SEC.HL_META);

    // Seed recent Turso quotes (10 min old <= 30 min) for SOL $10k
    const recentTs = baseNowMs - 10 * 60_000;
    // Seed stale Turso quotes (45 min old > 30 min) for SOL $50k
    const staleTs = baseNowMs - (TURSO_QUOTE_FALLBACK_MAX_AGE_MS + 15 * 60_000);

    const tursoRows: QuoteSnapshotRow[] = [
      {
        asset: 'SOL',
        sizeUsd: 10000,
        side: 'buy',
        ts: recentTs,
        inAmount: '10000000000',
        outAmount: '160482498000',
        feeBps: 2,
        router: 'metis',
        midPrice: 62.1,
        costBps: 3.1,
      },
      {
        asset: 'SOL',
        sizeUsd: 10000,
        side: 'sell',
        ts: recentTs,
        inAmount: '160482498000',
        outAmount: '9993500000',
        feeBps: 2,
        router: 'metis',
        midPrice: 62.1,
        costBps: 3.2,
      },
      {
        asset: 'SOL',
        sizeUsd: 50000,
        side: 'buy',
        ts: staleTs,
        inAmount: '50000000000',
        outAmount: '800000000000',
        feeBps: 2,
        router: 'jupiterz',
        midPrice: 62.1,
        costBps: 4.5,
      },
      {
        asset: 'SOL',
        sizeUsd: 50000,
        side: 'sell',
        ts: staleTs,
        inAmount: '800000000000',
        outAmount: '49950000000',
        feeBps: 2,
        router: 'jupiterz',
        midPrice: 62.1,
        costBps: 4.5,
      },
    ];
    await upsertQuoteSnapshots(db, tursoRows);

    // Redis has NO quote keys (simulating expired 180s TTL before Phase-B Jupiter refresh completes)
    expect(await redis.get(jupQuoteKey('SOL', 10000, 'buy'))).toBeNull();

    const buildRes = await runMatrixBuildJob(db, redis, { nowMs: baseNowMs });
    expect(buildRes.acquired).toBe(true);

    // Recent <= 30m Turso quotes hydrated cleanly with exact original timestamp
    // Implied-mid spread: buy $10,000 -> 160.482498 SOL, sell 160.482498 SOL -> $9,993.50 => 6.5021 bps RT
    const sol10k = buildRes.result?.payload.quotes.SOL?.[10000];
    expect(sol10k?.buy?.ts).toBe(recentTs);
    expect(sol10k?.sell?.ts).toBe(recentTs);
    expect(sol10k?.roundTripCostBps).toBeCloseTo(6.5021131868, 6);
    expect(sol10k?.buyLegCostBps).toBeGreaterThanOrEqual(0);
    expect(sol10k?.sellLegCostBps).toBeGreaterThanOrEqual(0);
    expect((sol10k?.buyLegCostBps ?? 0) + (sol10k?.sellLegCostBps ?? 0)).toBeCloseTo(
      sol10k?.roundTripCostBps ?? 0,
      10,
    );
    expect(buildRes.result?.payload.sourceTimestamps?.jupiter).toBe(recentTs);

    // Stale > 30m Turso quotes MUST NOT be hydrated (preserved as null)
    const sol50k = buildRes.result?.payload.quotes.SOL?.[50000];
    expect(sol50k?.buy).toBeNull();
    expect(sol50k?.sell).toBeNull();
    expect(sol50k?.roundTripCostBps).toBeNull();
  });
});
