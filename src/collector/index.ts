import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CoinGeckoSpotWsClient } from '@/lib/clients';
import { closeDbClient, getDbClient, runMigrations, type DbClient } from '@/lib/db';
import { getServerEnv, requireEnvKey } from '@/lib/env';
import { closeRedisClient, getRedisClient, pingRedis } from '@/lib/redis';
import { ASSETS, type MatrixSnapshotPayload } from '@/lib/types';
import {
  runCoinGeckoPollJob,
  runFundingBackfillJob,
  runHyperliquidPollJob,
  runHyperliquidSettledSyncJob,
  runJupiterQuotesJob,
  runMatrixBuildJob,
  runPaperFundingAccrualJob,
  runPercentile30dJob,
  runSpotSafetyJob,
  runTrailing7dFundingJob,
  runTursoSnapshotsJob,
  type CollectorRedisClient,
} from './jobs';

export const COLLECTOR_INTERVALS_MS = {
  COINGECKO_POLL: 60_000,
  HYPERLIQUID_POLL: 60_000,
  MATRIX_BUILD: 60_000,
  JUPITER_QUOTES: 180_000,
  TURSO_SNAPSHOTS: 300_000,
  HOURLY_MAINTENANCE: 3_600_000,
} as const;

const CACHE_REFRESH_GUARD_MS = 35_000;

function formatError(err: unknown): string {
  if (err instanceof Error) {
    return `${err.name}: ${err.message}`;
  }
  return String(err);
}

function formatIso(ts: number | null | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) {
    return 'null';
  }
  return new Date(ts).toISOString();
}

function formatNumber(val: number | null | undefined, digits = 2): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    return 'null';
  }
  return val.toFixed(digits);
}

function logInfo(tag: string, message: string): void {
  console.log(`[${new Date().toISOString()}] [collector:${tag}] ${message}`);
}

function logError(tag: string, message: string, err?: unknown): void {
  const detail = err !== undefined ? ` — ${formatError(err)}` : '';
  console.error(`[${new Date().toISOString()}] [collector:${tag}] ERROR: ${message}${detail}`);
}

function printMatrixSummary(payload: MatrixSnapshotPayload): void {
  const ts = payload.sourceTimestamps;
  logInfo(
    'summary',
    `Matrix updatedAt=${formatIso(payload.updatedAt)} | sources: cg=${formatIso(ts?.coingecko)}, hl=${formatIso(ts?.hyperliquid)}, jup=${formatIso(ts?.jupiter)}, pct=${formatIso(ts?.percentile)}`,
  );

  for (const symbol of ASSETS) {
    const asset = payload.assets[symbol];
    const hlVenue = payload.venues[symbol]?.hyperliquid;
    const q10k = payload.quotes[symbol]?.[10000];
    const v10k2x = payload.verdicts[symbol]?.[10000]?.[2];

    const spotStr = asset?.spotMidPrice !== null && asset?.spotMidPrice !== undefined
      ? asset.spotMidPrice < 0.01
        ? asset.spotMidPrice.toExponential(4)
        : asset.spotMidPrice.toFixed(4)
      : 'null';
    const markStr = asset?.perpMarkPrice !== null && asset?.perpMarkPrice !== undefined
      ? asset.perpMarkPrice < 0.01
        ? asset.perpMarkPrice.toExponential(4)
        : asset.perpMarkPrice.toFixed(4)
      : 'null';
    const apr7dStr =
      hlVenue?.trailing7dApr !== null && hlVenue?.trailing7dApr !== undefined
        ? `${(hlVenue.trailing7dApr * 100).toFixed(2)}%`
        : 'null';
    const aprCurStr =
      hlVenue?.current?.apr !== null && hlVenue?.current?.apr !== undefined
        ? `${(hlVenue.current.apr * 100).toFixed(2)}%`
        : 'null';

    const beStr =
      v10k2x?.breakevenDays !== null && v10k2x?.breakevenDays !== undefined
        ? `${v10k2x.breakevenDays.toFixed(1)}d`
        : 'N/A';
    const liqStr =
      v10k2x?.liquidationRisePct !== null && v10k2x?.liquidationRisePct !== undefined
        ? `+${v10k2x.liquidationRisePct.toFixed(1)}%`
        : 'N/A';

    logInfo(
      'summary',
      `  ${symbol.padEnd(4)} | spot=$${spotStr} mark=$${markStr} basis=${formatNumber(asset?.basisBps, 1)}bps | 7dAPR=${apr7dStr} (n=${hlVenue?.trailing7dSampleCount ?? 0}) curAPR=${aprCurStr} pct30d=${formatNumber(asset?.fundingPercentile30d, 1)} oi24h=${formatNumber(asset?.oiChange24hPct, 1)}% | $10k RT=${formatNumber(q10k?.roundTripCostBps, 2)}bps | $10k 2x=${v10k2x?.label ?? 'N/A'} (BE=${beStr}, liq=${liqStr})`,
    );
  }
}

export interface FullCycleOptions {
  /** When true, skips 30d percentile recomputation if `pct:{asset}` is already cached in Redis. */
  percentileOnlyIfMissing?: boolean;
}

export interface FullCycleSummary {
  durationMs: number;
  backfillUpsertedRows: number;
  jupiterQuotesSucceeded: number;
  jupiterQuotesAttempted: number;
  populatedAssets: number;
  completeQuotePairs: number;
  totalVerdicts: number;
  tursoFundingRowsWritten: number;
  tursoQuoteRowsWritten: number;
  paperFundingInserted: number;
  matrixPayload: MatrixSnapshotPayload | null;
}

/**
 * Executes one complete live BasisDesk collector cycle in strict dependency order:
 *   1. 30-day Hyperliquid funding backfill -> Turso
 *   2. CoinGecko Pro poll + Hyperliquid poll (with meta refresh) -> Redis
 *   3. Jupiter 24 quotes (<= 1 RPS via `rl:jup`) -> Redis
 *      (if quotes took >= 35s, refreshes 60s-TTL CG + HL caches before building matrix)
 *   4. 30-day funding percentiles -> Redis `pct:{asset}`
 *   5. Carry Matrix build -> Redis `carry:matrix` + Turso `matrix_snapshot`
 *   6. Turso snapshots (`funding_snapshot` + `quote_snapshot`)
 *   7. Paper blotter settled funding accrual -> Turso `paper_funding`
 */
export async function runFullCollectorCycle(
  db: DbClient,
  redis: CollectorRedisClient,
  options?: FullCycleOptions,
): Promise<FullCycleSummary> {
  const cycleStartMs = Date.now();
  logInfo('cycle', 'Starting full collector cycle...');

  // Step 1: 30-day Hyperliquid funding backfill
  let backfillUpsertedRows = 0;
  try {
    const backfill = await runFundingBackfillJob(db, redis);
    if (backfill.acquired && backfill.result) {
      backfillUpsertedRows = backfill.result.totalUpsertedRows;
      const modeSummary = backfill.result.assets
        .map((a) => `${a.asset}:${a.mode}(+${a.upsertedRows})`)
        .join(', ');
      logInfo('backfill', `Completed: ${modeSummary}`);
      if (backfill.result.errors.length > 0) {
        logError('backfill', backfill.result.errors.join(' | '));
      }
    } else {
      logInfo('backfill', 'Skipped (lock held by another collector instance)');
    }
  } catch (err) {
    logError('backfill', 'Job failed', err);
  }

  // Step 2: CoinGecko poll + Hyperliquid poll (with meta refresh) in parallel
  const pollStartMs = Date.now();
  const [cgRes, hlRes] = await Promise.allSettled([
    runCoinGeckoPollJob(redis),
    runHyperliquidPollJob(redis, { refreshMeta: true }),
  ]);

  if (cgRes.status === 'fulfilled') {
    const r = cgRes.value;
    if (r.acquired && r.result) {
      logInfo(
        'coingecko',
        `Cached midPrices=${r.result.midPricesAssets}/27, derivatives=${r.result.derivativesAssets}, underlyings=${r.result.underlyingsAssets}`,
      );
      if (r.result.errors.length > 0) {
        logError('coingecko', r.result.errors.join(' | '));
      }
    }
  } else {
    logError('coingecko', 'Job failed', cgRes.reason);
  }

  if (hlRes.status === 'fulfilled') {
    const r = hlRes.value;
    if (r.acquired && r.result) {
      logInfo(
        'hyperliquid',
        `Cached assetCtxs=${r.result.assetCtxCount}, predictedFundings=${r.result.predictedFundingAssets}, l2Books=${r.result.l2BookAssets}/${ASSETS.length}, metaRefreshed=${r.result.metaRefreshed}`,
      );
      if (r.result.errors.length > 0) {
        logError('hyperliquid', r.result.errors.join(' | '));
      }
    }
  } else {
    logError('hyperliquid', 'Job failed', hlRes.reason);
  }

  // Step 3: Jupiter 24 quotes (<= 1 RPS via distributed Redis rl:jup)
  let jupiterQuotesSucceeded = 0;
  let jupiterQuotesAttempted = 0;
  try {
    const jupRes = await runJupiterQuotesJob(redis);
    if (jupRes.acquired && jupRes.result) {
      jupiterQuotesSucceeded = jupRes.result.succeeded;
      jupiterQuotesAttempted = jupRes.result.attempted;
      logInfo(
        'jupiter',
        `Quotes succeeded=${jupRes.result.succeeded}/${jupRes.result.attempted} (failed=${jupRes.result.failed}, skippedNoMidPrice=${jupRes.result.skippedNoMidPrice})`,
      );
      if (jupRes.result.errors.length > 0) {
        logError('jupiter', jupRes.result.errors.slice(0, 5).join(' | '));
      }
    } else {
      logInfo('jupiter', 'Skipped (lock held by another collector instance)');
    }
  } catch (err) {
    logError('jupiter', 'Job failed', err);
  }

  // Freshness guard: 24 Jupiter quotes at 1 RPS + TLS can take ~35–50s, nearing the 60s TTL
  // on `cg:derivatives`, `cg:underlyings`, and `hl:ctx`. Refresh CG + HL if needed before matrix build.
  if (Date.now() - pollStartMs >= CACHE_REFRESH_GUARD_MS) {
    logInfo('cycle', 'Refreshing 60s CG + HL caches after Jupiter quote batch...');
    const [cgRefresh, hlRefresh] = await Promise.allSettled([
      runCoinGeckoPollJob(redis),
      runHyperliquidPollJob(redis, { refreshMeta: false }),
    ]);
    if (cgRefresh.status === 'rejected') {
      logError('coingecko', 'Refresh failed', cgRefresh.reason);
    }
    if (hlRefresh.status === 'rejected') {
      logError('hyperliquid', 'Refresh failed', hlRefresh.reason);
    }
  }

  // Step 4: 30-day empirical funding percentiles + 7-day cross-venue trailing averages -> Redis
  try {
    const pctRes = await runPercentile30dJob(db, redis, {
      onlyIfMissing: options?.percentileOnlyIfMissing ?? false,
    });
    if (pctRes.acquired && pctRes.result) {
      const pctSummary = ASSETS.map((a) => {
        const entry = pctRes.result?.computed[a];
        if (!entry) {
          return `${a}:skipped`;
        }
        return `${a}:${formatNumber(entry.percentile, 1)}th(n=${entry.sampleCount})`;
      }).join(', ');
      logInfo('percentile30d', `Completed: ${pctSummary}`);
      if (pctRes.result.errors.length > 0) {
        logError('percentile30d', pctRes.result.errors.join(' | '));
      }
    }
  } catch (err) {
    logError('percentile30d', 'Job failed', err);
  }

  try {
    const avg7dRes = await runTrailing7dFundingJob(db, redis, {
      onlyIfMissing: options?.percentileOnlyIfMissing ?? false,
    });
    if (avg7dRes.acquired && avg7dRes.result) {
      const avgSummary = ASSETS.map((a) => {
        const entry = avg7dRes.result?.computed[a];
        if (!entry) {
          return `${a}:skipped`;
        }
        return `${a}:hl(n=${entry.hyperliquid.sampleCount}),bin(n=${entry.binance.sampleCount}),bybit(n=${entry.bybit.sampleCount})`;
      }).join(', ');
      logInfo('trailing7d', `Completed: ${avgSummary}`);
      if (avg7dRes.result.errors.length > 0) {
        logError('trailing7d', avg7dRes.result.errors.join(' | '));
      }
    }
  } catch (err) {
    logError('trailing7d', 'Job failed', err);
  }

  // Step 4c: CoinGecko On-Chain Spot Safety Gate + Smart-Money Flow (6h TTL)
  try {
    const safetyRes = await runSpotSafetyJob(redis, { onlyIfMissing: true });
    if (safetyRes.acquired && safetyRes.result) {
      logInfo(
        'spot-safety',
        `Completed: fetched=${safetyRes.result.fetched.length}, cached=${safetyRes.result.skipped.length}`,
      );
      if (safetyRes.result.errors.length > 0) {
        logError('spot-safety', safetyRes.result.errors.slice(0, 5).join(' | '));
      }
    }
  } catch (err) {
    logError('spot-safety', 'Job failed', err);
  }

  // Step 5: Build Carry Matrix -> Redis `carry:matrix` + Turso `matrix_snapshot`
  let populatedAssets = 0;
  let completeQuotePairs = 0;
  let totalVerdicts = 0;
  let matrixPayload: MatrixSnapshotPayload | null = null;
  try {
    const matrixRes = await runMatrixBuildJob(db, redis);
    if (matrixRes.acquired && matrixRes.result) {
      populatedAssets = matrixRes.result.populatedAssets;
      completeQuotePairs = matrixRes.result.completeQuotePairs;
      totalVerdicts = matrixRes.result.totalVerdicts;
      matrixPayload = matrixRes.result.payload;
      logInfo(
        'matrix',
        `Published carry:matrix + Turso snapshot (assets=${populatedAssets}/${ASSETS.length}, quotePairs=${completeQuotePairs}/${ASSETS.length * 3}, verdicts=${totalVerdicts}, scanner=${matrixPayload.longTailScanner?.length ?? 0})`,
      );
      printMatrixSummary(matrixPayload);
    }
  } catch (err) {
    logError('matrix', 'Job failed', err);
  }

  // Step 6: Persist 12 funding rows + up to 24 quote rows to Turso
  let tursoFundingRowsWritten = 0;
  let tursoQuoteRowsWritten = 0;
  try {
    const snapRes = await runTursoSnapshotsJob(db, redis);
    if (snapRes.acquired && snapRes.result) {
      tursoFundingRowsWritten = snapRes.result.fundingRowsWritten;
      tursoQuoteRowsWritten = snapRes.result.quoteRowsWritten;
      logInfo(
        'turso-snapshots',
        `Upserted fundingRows=${tursoFundingRowsWritten}, quoteRows=${tursoQuoteRowsWritten}`,
      );
    }
  } catch (err) {
    logError('turso-snapshots', 'Job failed', err);
  }

  // Step 7: Paper blotter settled funding accrual
  let paperFundingInserted = 0;
  try {
    const paperRes = await runPaperFundingAccrualJob(db, redis);
    if (paperRes.acquired && paperRes.result) {
      paperFundingInserted = paperRes.result.fundingRowsInserted;
      logInfo(
        'paper-accrual',
        `Open positions=${paperRes.result.openPositions}, assetsQueried=${paperRes.result.assetsQueried}, inserted=${paperFundingInserted}`,
      );
      if (paperRes.result.errors.length > 0) {
        logError('paper-accrual', paperRes.result.errors.join(' | '));
      }
    }
  } catch (err) {
    logError('paper-accrual', 'Job failed', err);
  }

  const durationMs = Date.now() - cycleStartMs;
  logInfo('cycle', `Full cycle finished in ${(durationMs / 1000).toFixed(2)}s`);

  return {
    durationMs,
    backfillUpsertedRows,
    jupiterQuotesSucceeded,
    jupiterQuotesAttempted,
    populatedAssets,
    completeQuotePairs,
    totalVerdicts,
    tursoFundingRowsWritten,
    tursoQuoteRowsWritten,
    paperFundingInserted,
    matrixPayload,
  };
}

function scheduleSafeInterval(
  name: string,
  intervalMs: number,
  fn: () => Promise<void>,
  isShuttingDown: () => boolean,
): ReturnType<typeof setInterval> {
  let running = false;

  return setInterval(() => {
    if (isShuttingDown() || running) {
      return;
    }
    running = true;
    void (async () => {
      try {
        await fn();
      } catch (err) {
        logError(name, 'Unhandled timer error', err);
      } finally {
        running = false;
      }
    })();
  }, intervalMs);
}

async function initializeCollectorRuntime(): Promise<{
  db: DbClient;
  redis: CollectorRedisClient;
}> {
  // Validate server env and fail fast on missing critical credentials (never logs secret values)
  getServerEnv();
  requireEnvKey('COINGECKO_API_KEY');
  requireEnvKey('TURSO_DATABASE_URL');

  const db = getDbClient();
  const migration = await runMigrations(db);
  logInfo('startup', `Database migrations ready (${migration.statementsExecuted} statements)`);

  const redis = getRedisClient();
  const redisAlive = await pingRedis(redis, 10_000);
  if (!redisAlive) {
    throw new Error('Redis PING failed during collector startup');
  }
  logInfo('startup', 'Redis connection verified (PONG)');

  return { db, redis };
}

async function shutdownRuntime(): Promise<void> {
  await closeRedisClient();
  closeDbClient();
}

/**
 * Starts the BasisDesk Collector in either `--once` mode or continuous daemon mode.
 */
export async function runCollectorCli(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const runOnce = argv.includes('--once');
  const { db, redis } = await initializeCollectorRuntime();

  if (runOnce) {
    try {
      const summary = await runFullCollectorCycle(db, redis, {
        percentileOnlyIfMissing: false,
      });

      if (summary.matrixPayload === null) {
        throw new Error('Matrix build did not produce a snapshot payload during --once run');
      }
    } finally {
      await shutdownRuntime();
      logInfo('shutdown', 'Closed Redis and Turso connections cleanly.');
    }
    return;
  }

  // Continuous daemon mode
  let shuttingDown = false;
  const timers: Array<ReturnType<typeof setInterval>> = [];
  const cgWs = new CoinGeckoSpotWsClient({
    redis,
    onLog: (msg) => logInfo('coingecko-ws', msg),
    onError: (msg) => logError('coingecko-ws', msg),
  });
  cgWs.start();

  const handleShutdownSignal = (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logInfo('shutdown', `Received ${signal}; clearing ${timers.length} timers and shutting down...`);
    for (const timer of timers) {
      clearInterval(timer);
    }
    void cgWs
      .stop()
      .catch(() => undefined)
      .then(() => shutdownRuntime())
      .then(() => {
        logInfo('shutdown', 'Clean shutdown complete.');
        process.exit(0);
      })
      .catch((err) => {
        logError('shutdown', 'Error closing connections', err);
        process.exit(1);
      });
  };

  process.once('SIGINT', () => handleShutdownSignal('SIGINT'));
  process.once('SIGTERM', () => handleShutdownSignal('SIGTERM'));

  // Run initial full cycle immediately (percentiles skipped only if already cached)
  await runFullCollectorCycle(db, redis, { percentileOnlyIfMissing: true });

  if (shuttingDown) {
    return;
  }

  // Schedule recurring timers
  timers.push(
    scheduleSafeInterval(
      'coingecko',
      COLLECTOR_INTERVALS_MS.COINGECKO_POLL,
      async () => {
        const res = await runCoinGeckoPollJob(redis);
        if (res.acquired && res.result && res.result.errors.length > 0) {
          logError('coingecko', res.result.errors.join(' | '));
        }
      },
      () => shuttingDown,
    ),
  );

  timers.push(
    scheduleSafeInterval(
      'hyperliquid',
      COLLECTOR_INTERVALS_MS.HYPERLIQUID_POLL,
      async () => {
        const res = await runHyperliquidPollJob(redis, { refreshMeta: false });
        if (res.acquired && res.result && res.result.errors.length > 0) {
          logError('hyperliquid', res.result.errors.join(' | '));
        }
      },
      () => shuttingDown,
    ),
  );

  timers.push(
    scheduleSafeInterval(
      'matrix',
      COLLECTOR_INTERVALS_MS.MATRIX_BUILD,
      async () => {
        const res = await runMatrixBuildJob(db, redis);
        if (res.acquired && res.result) {
          logInfo(
            'matrix',
            `Rebuilt carry:matrix (assets=${res.result.populatedAssets}/${ASSETS.length}, quotePairs=${res.result.completeQuotePairs}/${ASSETS.length * 3})`,
          );
        }
      },
      () => shuttingDown,
    ),
  );

  timers.push(
    scheduleSafeInterval(
      'jupiter',
      COLLECTOR_INTERVALS_MS.JUPITER_QUOTES,
      async () => {
        const res = await runJupiterQuotesJob(redis);
        if (res.acquired && res.result) {
          logInfo(
            'jupiter',
            `Quotes succeeded=${res.result.succeeded}/${res.result.attempted} (failed=${res.result.failed})`,
          );
          if (res.result.errors.length > 0) {
            logError('jupiter', res.result.errors.slice(0, 5).join(' | '));
          }
        }
      },
      () => shuttingDown,
    ),
  );

  timers.push(
    scheduleSafeInterval(
      'turso-snapshots',
      COLLECTOR_INTERVALS_MS.TURSO_SNAPSHOTS,
      async () => {
        const res = await runTursoSnapshotsJob(db, redis);
        if (res.acquired && res.result) {
          logInfo(
            'turso-snapshots',
            `Upserted fundingRows=${res.result.fundingRowsWritten}, quoteRows=${res.result.quoteRowsWritten}`,
          );
        }
      },
      () => shuttingDown,
    ),
  );

  timers.push(
    scheduleSafeInterval(
      'hourly-maintenance',
      COLLECTOR_INTERVALS_MS.HOURLY_MAINTENANCE,
      async () => {
        try {
          const hlMetaRes = await runHyperliquidPollJob(redis, { refreshMeta: true });
          if (hlMetaRes.acquired && hlMetaRes.result) {
            logInfo('hourly-maintenance', `HL meta refreshed=${hlMetaRes.result.metaRefreshed}`);
          }
        } catch (err) {
          logError('hourly-maintenance', 'HL meta refresh failed', err);
        }

        try {
          const settledSyncRes = await runHyperliquidSettledSyncJob(db, redis, {
            lookbackHours: 3,
          });
          if (settledSyncRes.acquired && settledSyncRes.result) {
            logInfo(
              'hourly-maintenance',
              `HL settled sync upserted=${settledSyncRes.result.totalUpsertedRows} (lookback=${settledSyncRes.result.lookbackHours}h)`,
            );
            if (settledSyncRes.result.errors.length > 0) {
              logError(
                'hourly-maintenance',
                `hl-settled-sync: ${settledSyncRes.result.errors.join(' | ')}`,
              );
            }
          }
        } catch (err) {
          logError('hourly-maintenance', 'HL settled funding sync failed', err);
        }

        try {
          const pctRes = await runPercentile30dJob(db, redis, { onlyIfMissing: false });
          if (pctRes.acquired && pctRes.result && pctRes.result.errors.length > 0) {
            logError('hourly-maintenance', `percentile30d: ${pctRes.result.errors.join(' | ')}`);
          }
        } catch (err) {
          logError('hourly-maintenance', '30d percentile job failed', err);
        }

        try {
          const avg7dRes = await runTrailing7dFundingJob(db, redis, { onlyIfMissing: false });
          if (avg7dRes.acquired && avg7dRes.result && avg7dRes.result.errors.length > 0) {
            logError('hourly-maintenance', `trailing7d: ${avg7dRes.result.errors.join(' | ')}`);
          }
        } catch (err) {
          logError('hourly-maintenance', '7d trailing average job failed', err);
        }

        try {
          const safetyRes = await runSpotSafetyJob(redis, { onlyIfMissing: true });
          if (safetyRes.acquired && safetyRes.result && safetyRes.result.errors.length > 0) {
            logError('hourly-maintenance', `spot-safety: ${safetyRes.result.errors.join(' | ')}`);
          }
        } catch (err) {
          logError('hourly-maintenance', 'Spot safety job failed', err);
        }

        try {
          const paperRes = await runPaperFundingAccrualJob(db, redis);
          if (paperRes.acquired && paperRes.result) {
            logInfo(
              'hourly-maintenance',
              `Paper accrual: open=${paperRes.result.openPositions}, inserted=${paperRes.result.fundingRowsInserted}`,
            );
          }
        } catch (err) {
          logError('hourly-maintenance', 'Paper funding accrual failed', err);
        }
      },
      () => shuttingDown,
    ),
  );

  logInfo(
    'daemon',
    `Collector daemon active (CG/HL/Matrix=60s, Jupiter=180s, TursoSnapshots=300s, HourlyMaintenance=3600s, CoinGecko WS G1 active).`,
  );
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    const currentFile = path.resolve(fileURLToPath(import.meta.url));
    const entryFile = path.resolve(entry);
    if (process.platform === 'win32') {
      return currentFile.toLowerCase() === entryFile.toLowerCase();
    }
    return currentFile === entryFile;
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  runCollectorCli().catch(async (err: unknown) => {
    logError('fatal', 'Collector terminated with fatal error', err);
    await shutdownRuntime().catch(() => undefined);
    process.exit(1);
  });
}
