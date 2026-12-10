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
} from '@/collector/jobs';
import { ASSETS } from '@/lib/types';
import { getDbClient, runMigrations, type DbClient } from '@/lib/db';
import {
  funding7dKey,
  getJson,
  getRedisClient,
  pctKey,
  setJson,
  withSingleFlightLock,
} from '@/lib/redis';

export const CLOUD_COLLECT_LOCK_KEY = 'cloud-collect';
export const CLOUD_COLLECT_LOCK_TTL_MS = 270_000;

export const SCHED_EXEC_KEY_PREFIX = 'sched:exec:';
export const SCHED_EXEC_TTL_SEC = 3600;

export const BG_TS_KEYS = {
  LAST_RUN: 'bg:ts:last_run',
  LAST_JUP: 'bg:ts:last_jup',
  TURSO_SNAP: 'bg:ts:turso_snap',
  HOURLY: 'bg:ts:hourly',
} as const;

export const BG_THRESHOLDS_MS = {
  TRIGGER_AGE_SEC: 300,
  COOLDOWN_MS: 240_000,
  JUPITER_MIN_INTERVAL_MS: 180_000,
  TURSO_SNAP_MIN_INTERVAL_MS: 5 * 60 * 1000,
  HOURLY_MIN_INTERVAL_MS: 55 * 60 * 1000,
  CACHE_REFRESH_GUARD_MS: 35_000,
} as const;

const BG_TS_TTL_SEC = 24 * 3600;

export interface BackgroundCollectorRedisClient extends CollectorRedisClient {
  set(key: string, value: string): Promise<unknown>;
  set(key: string, value: string, mode: 'EX', ttlSec: number): Promise<unknown>;
  set(
    key: string,
    value: string,
    pxToken: 'PX',
    ttlMs: number,
    nxToken: 'NX',
  ): Promise<string | null>;
  set(
    key: string,
    value: string,
    exToken: 'EX',
    ttlSec: number,
    nxToken: 'NX',
  ): Promise<string | null>;
}

export interface ScheduledCollectorMeta {
  executionId?: string;
  scheduledAt?: Date;
}

export interface BackgroundRefreshTriggerOptions {
  stale: boolean;
  ageSeconds: number;
}

export interface BackgroundCollectorJobs {
  runMigrations: typeof runMigrations;
  runCoinGeckoPollJob: typeof runCoinGeckoPollJob;
  runHyperliquidPollJob: typeof runHyperliquidPollJob;
  runJupiterQuotesJob: typeof runJupiterQuotesJob;
  runMatrixBuildJob: typeof runMatrixBuildJob;
  runTursoSnapshotsJob: typeof runTursoSnapshotsJob;
  runHyperliquidSettledSyncJob: typeof runHyperliquidSettledSyncJob;
  runPercentile30dJob: typeof runPercentile30dJob;
  runTrailing7dFundingJob: typeof runTrailing7dFundingJob;
  runSpotSafetyJob: typeof runSpotSafetyJob;
  runPaperFundingAccrualJob: typeof runPaperFundingAccrualJob;
  runFundingBackfillJob: typeof runFundingBackfillJob;
}

export interface BackgroundCollectorDeps {
  db?: DbClient;
  redis?: BackgroundCollectorRedisClient;
  now?: () => number;
  jobs?: Partial<BackgroundCollectorJobs>;
  skipMigrationCache?: boolean;
}

export interface CloudCollectorCycleResult {
  status:
    | 'completed'
    | 'duplicate_execution'
    | 'lock_held'
    | 'fresh_skip'
    | 'cooldown_skip'
    | 'error';
  executionId?: string;
  phaseARan: boolean;
  phaseBRan: boolean;
  tursoSnapshotsRan: boolean;
  hourlyMaintenanceRan: boolean;
  jupiterQuotesSucceeded: number;
  durationMs: number;
  errors: string[];
}

const DEFAULT_JOBS: BackgroundCollectorJobs = {
  runMigrations,
  runCoinGeckoPollJob,
  runHyperliquidPollJob,
  runJupiterQuotesJob,
  runMatrixBuildJob,
  runTursoSnapshotsJob,
  runHyperliquidSettledSyncJob,
  runPercentile30dJob,
  runTrailing7dFundingJob,
  runSpotSafetyJob,
  runPaperFundingAccrualJob,
  runFundingBackfillJob,
};

let migrationReadyPromise: Promise<void> | null = null;

function formatError(err: unknown): string {
  if (err instanceof Error) {
    return `${err.name}: ${err.message}`;
  }
  return String(err);
}

function logInfo(tag: string, message: string): void {
  console.log(`[${new Date().toISOString()}] [bg-collector:${tag}] ${message}`);
}

function logError(tag: string, message: string, err?: unknown): void {
  const detail = err !== undefined ? ` — ${formatError(err)}` : '';
  console.error(`[${new Date().toISOString()}] [bg-collector:${tag}] ERROR: ${message}${detail}`);
}

function resolveJobs(overrides?: Partial<BackgroundCollectorJobs>): BackgroundCollectorJobs {
  return {
    ...DEFAULT_JOBS,
    ...(overrides ?? {}),
  };
}

async function ensureMigrationsReady(
  db: DbClient,
  jobs: BackgroundCollectorJobs,
  skipCache: boolean,
): Promise<void> {
  if (skipCache) {
    await jobs.runMigrations(db);
    return;
  }
  if (!migrationReadyPromise) {
    migrationReadyPromise = jobs
      .runMigrations(db)
      .then(() => undefined)
      .catch((err) => {
        migrationReadyPromise = null;
        throw err;
      });
  }
  await migrationReadyPromise;
}

async function readTimestampMs(
  redis: BackgroundCollectorRedisClient,
  key: string,
): Promise<number | null> {
  try {
    const val = await getJson<unknown>(redis, key);
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      return val;
    }
    if (typeof val === 'string') {
      const parsed = Number(val);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function writeTimestampMs(
  redis: BackgroundCollectorRedisClient,
  key: string,
  tsMs: number,
): Promise<void> {
  try {
    await setJson(redis, key, tsMs, BG_TS_TTL_SEC);
  } catch (err) {
    logError('redis', `Failed to persist timestamp ${key}`, err);
  }
}

async function runPhaseA(
  db: DbClient,
  redis: BackgroundCollectorRedisClient,
  jobs: BackgroundCollectorJobs,
  now: () => number,
  errors: string[],
): Promise<{ pollCompletedAt: number }> {
  const [cgRes, hlRes] = await Promise.allSettled([
    jobs.runCoinGeckoPollJob(redis, { nowMs: now() }),
    jobs.runHyperliquidPollJob(redis, { refreshMeta: false, nowMs: now() }),
  ]);

  if (cgRes.status === 'rejected') {
    errors.push(`coingecko: ${formatError(cgRes.reason)}`);
  } else if (cgRes.value.acquired && cgRes.value.result?.errors.length) {
    errors.push(...cgRes.value.result.errors.map((e) => `coingecko: ${e}`));
  }

  if (hlRes.status === 'rejected') {
    errors.push(`hyperliquid: ${formatError(hlRes.reason)}`);
  } else if (hlRes.value.acquired && hlRes.value.result?.errors.length) {
    errors.push(...hlRes.value.result.errors.map((e) => `hyperliquid: ${e}`));
  }

  const pollCompletedAt = now();

  try {
    await jobs.runMatrixBuildJob(db, redis, { nowMs: now() });
  } catch (err) {
    errors.push(`matrix-phase-a: ${formatError(err)}`);
  }

  return { pollCompletedAt };
}

async function runConditionalTursoAndHourly(
  db: DbClient,
  redis: BackgroundCollectorRedisClient,
  jobs: BackgroundCollectorJobs,
  now: () => number,
  errors: string[],
): Promise<{ tursoSnapshotsRan: boolean; hourlyMaintenanceRan: boolean }> {
  let tursoSnapshotsRan = false;
  let hourlyMaintenanceRan = false;

  const [lastTursoSnap, lastHourly, solPctCache, solFunding7dCache] = await Promise.all([
    readTimestampMs(redis, BG_TS_KEYS.TURSO_SNAP),
    readTimestampMs(redis, BG_TS_KEYS.HOURLY),
    getJson<unknown>(redis, pctKey('SOL')).catch(() => null),
    getJson<unknown>(redis, funding7dKey('SOL')).catch(() => null),
  ]);

  const currentTs = now();
  const shouldRunTursoSnap =
    lastTursoSnap === null || currentTs - lastTursoSnap >= BG_THRESHOLDS_MS.TURSO_SNAP_MIN_INTERVAL_MS;

  if (shouldRunTursoSnap) {
    try {
      const snapRes = await jobs.runTursoSnapshotsJob(db, redis, { nowMs: now() });
      if (snapRes.acquired) {
        tursoSnapshotsRan = true;
        await writeTimestampMs(redis, BG_TS_KEYS.TURSO_SNAP, now());
      }
    } catch (err) {
      errors.push(`turso-snapshots: ${formatError(err)}`);
    }
  }

  const shouldRunHourly =
    lastHourly === null ||
    currentTs - lastHourly >= BG_THRESHOLDS_MS.HOURLY_MIN_INTERVAL_MS ||
    solPctCache === null ||
    solFunding7dCache === null;

  if (shouldRunHourly) {
    hourlyMaintenanceRan = true;
    let hourlyHadFatalError = false;

    try {
      const backfillRes = await jobs.runFundingBackfillJob(db, redis, { nowMs: now() });
      if (backfillRes.acquired && backfillRes.result?.errors.length) {
        errors.push(...backfillRes.result.errors.map((e) => `backfill: ${e}`));
      }
    } catch (err) {
      hourlyHadFatalError = true;
      errors.push(`backfill: ${formatError(err)}`);
    }

    try {
      const syncRes = await jobs.runHyperliquidSettledSyncJob(db, redis, {
        nowMs: now(),
        lookbackHours: 3,
      });
      if (syncRes.acquired && syncRes.result?.errors.length) {
        errors.push(...syncRes.result.errors.map((e) => `hl-settled-sync: ${e}`));
      }
    } catch (err) {
      hourlyHadFatalError = true;
      errors.push(`hl-settled-sync: ${formatError(err)}`);
    }

    try {
      await jobs.runHyperliquidPollJob(redis, { refreshMeta: true, nowMs: now() });
    } catch (err) {
      errors.push(`hl-meta-refresh: ${formatError(err)}`);
    }

    try {
      const pctRes = await jobs.runPercentile30dJob(db, redis, {
        nowMs: now(),
        onlyIfMissing: false,
      });
      if (pctRes.acquired && pctRes.result?.errors.length) {
        errors.push(...pctRes.result.errors.map((e) => `percentile30d: ${e}`));
      }
    } catch (err) {
      hourlyHadFatalError = true;
      errors.push(`percentile30d: ${formatError(err)}`);
    }

    try {
      const avg7dRes = await jobs.runTrailing7dFundingJob(db, redis, {
        nowMs: now(),
        onlyIfMissing: false,
      });
      if (avg7dRes.acquired && avg7dRes.result?.errors.length) {
        errors.push(...avg7dRes.result.errors.map((e) => `trailing7d: ${e}`));
      }
    } catch (err) {
      hourlyHadFatalError = true;
      errors.push(`trailing7d: ${formatError(err)}`);
    }

    try {
      const safetyRes = await jobs.runSpotSafetyJob(redis, { onlyIfMissing: true });
      if (safetyRes.acquired && safetyRes.result?.errors.length) {
        errors.push(...safetyRes.result.errors.slice(0, 3).map((e) => `spot-safety: ${e}`));
      }
    } catch (err) {
      errors.push(`spot-safety: ${formatError(err)}`);
    }

    try {
      const paperRes = await jobs.runPaperFundingAccrualJob(db, redis, { nowMs: now() });
      if (paperRes.acquired && paperRes.result?.errors.length) {
        errors.push(...paperRes.result.errors.map((e) => `paper-accrual: ${e}`));
      }
    } catch (err) {
      errors.push(`paper-accrual: ${formatError(err)}`);
    }

    if (!hourlyHadFatalError) {
      await writeTimestampMs(redis, BG_TS_KEYS.HOURLY, now());
    }
  }

  return { tursoSnapshotsRan, hourlyMaintenanceRan };
}

/**
 * Full 24/7 Vercel Schedules collector cycle:
 * - Deduplicates by `executionId` via Redis `SET sched:exec:<id> 1 EX 3600 NX`.
 * - Guarded by distributed single-flight lock `lock:cloud-collect` (240s TTL).
 * - Phase A: CoinGecko + Hyperliquid poll -> immediate `runMatrixBuildJob` (live Redis `carry:matrix`).
 * - Phase B: 24 Jupiter quotes strictly through `rl:jup` (<= 1 RPS) -> refresh CG/HL if >= 35s elapsed
 *   -> `runMatrixBuildJob` (brand-new Jupiter quotes + Turso fallback) -> conditional 5-min Turso snapshot
 *   -> conditional 55-min (or missing `pct:SOL`) hourly maintenance.
 *
 * Never throws unhandled errors on single upstream hiccups; logs structured summary with zero secrets.
 */
export async function runScheduledCollectorCycle(
  meta?: ScheduledCollectorMeta,
  deps?: BackgroundCollectorDeps,
): Promise<CloudCollectorCycleResult> {
  const now = deps?.now ?? Date.now;
  const startedAt = now();
  const errors: string[] = [];
  const executionId = meta?.executionId?.trim() || undefined;

  try {
    const db = deps?.db ?? getDbClient();
    const redis = deps?.redis ?? (getRedisClient() as BackgroundCollectorRedisClient);
    const jobs = resolveJobs(deps?.jobs);

    // 1. Idempotency deduplication by Vercel Schedules executionId
    if (executionId) {
      const execKey = `${SCHED_EXEC_KEY_PREFIX}${executionId}`;
      const claimed = await redis.set(execKey, '1', 'EX', SCHED_EXEC_TTL_SEC, 'NX');
      if (claimed !== 'OK') {
        logInfo('schedule', `Duplicate executionId=${executionId}; skipping.`);
        return {
          status: 'duplicate_execution',
          executionId,
          phaseARan: false,
          phaseBRan: false,
          tursoSnapshotsRan: false,
          hourlyMaintenanceRan: false,
          jupiterQuotesSucceeded: 0,
          durationMs: Math.max(0, now() - startedAt),
          errors: [],
        };
      }
    }

    // 2. Distributed single-flight lock across all serverless instances
    const lockRes = await withSingleFlightLock(
      redis,
      CLOUD_COLLECT_LOCK_KEY,
      async () => {
        await ensureMigrationsReady(db, jobs, Boolean(deps?.skipMigrationCache || deps?.db));

        // Phase A: CG + HL -> instant fresh carry:matrix
        const { pollCompletedAt } = await runPhaseA(db, redis, jobs, now, errors);

        // Phase B: All 24 Jupiter quotes strictly via rl:jup (<= 1 RPS)
        let jupiterQuotesSucceeded = 0;
        try {
          const jupRes = await jobs.runJupiterQuotesJob(redis);
          if (jupRes.acquired && jupRes.result) {
            jupiterQuotesSucceeded = jupRes.result.succeeded;
            if (jupRes.result.succeeded > 0) {
              await writeTimestampMs(redis, BG_TS_KEYS.LAST_JUP, now());
            }
            if (jupRes.result.errors.length > 0) {
              errors.push(...jupRes.result.errors.slice(0, 5).map((e) => `jupiter: ${e}`));
            }
          }
        } catch (err) {
          errors.push(`jupiter: ${formatError(err)}`);
        }

        // Freshness guard: keep 60s TTL CG + HL warm after ~28-45s Jupiter batch
        if (now() - pollCompletedAt >= BG_THRESHOLDS_MS.CACHE_REFRESH_GUARD_MS) {
          const [cgRefresh, hlRefresh] = await Promise.allSettled([
            jobs.runCoinGeckoPollJob(redis, { nowMs: now() }),
            jobs.runHyperliquidPollJob(redis, { refreshMeta: false, nowMs: now() }),
          ]);
          if (cgRefresh.status === 'rejected') {
            errors.push(`coingecko-refresh: ${formatError(cgRefresh.reason)}`);
          }
          if (hlRefresh.status === 'rejected') {
            errors.push(`hyperliquid-refresh: ${formatError(hlRefresh.reason)}`);
          }
        }

        // Rebuild carry:matrix + Turso matrix_snapshot with fresh Jupiter quotes
        try {
          await jobs.runMatrixBuildJob(db, redis, { nowMs: now() });
        } catch (err) {
          errors.push(`matrix-phase-b: ${formatError(err)}`);
        }

        // Conditional 5-min Turso snapshot + 55-min / missing-pct hourly maintenance
        const { tursoSnapshotsRan, hourlyMaintenanceRan } = await runConditionalTursoAndHourly(
          db,
          redis,
          jobs,
          now,
          errors,
        );

        await writeTimestampMs(redis, BG_TS_KEYS.LAST_RUN, now());

        return {
          jupiterQuotesSucceeded,
          tursoSnapshotsRan,
          hourlyMaintenanceRan,
        };
      },
      CLOUD_COLLECT_LOCK_TTL_MS,
    );

    if (!lockRes.acquired || !lockRes.result) {
      logInfo('schedule', `Skipped executionId=${executionId ?? 'none'} (lock:cloud-collect held).`);
      return {
        status: 'lock_held',
        executionId,
        phaseARan: false,
        phaseBRan: false,
        tursoSnapshotsRan: false,
        hourlyMaintenanceRan: false,
        jupiterQuotesSucceeded: 0,
        durationMs: Math.max(0, now() - startedAt),
        errors,
      };
    }

    const durationMs = Math.max(0, now() - startedAt);
    const scheduledAtIso = meta?.scheduledAt ? meta.scheduledAt.toISOString() : 'manual';
    logInfo(
      'schedule',
      `Completed executionId=${executionId ?? 'none'} scheduledAt=${scheduledAtIso} durationMs=${durationMs} jupQuotes=${lockRes.result.jupiterQuotesSucceeded}/${ASSETS.length * 6} tursoSnap=${lockRes.result.tursoSnapshotsRan} hourly=${lockRes.result.hourlyMaintenanceRan} errors=${errors.length}`,
    );

    return {
      status: 'completed',
      executionId,
      phaseARan: true,
      phaseBRan: true,
      tursoSnapshotsRan: lockRes.result.tursoSnapshotsRan,
      hourlyMaintenanceRan: lockRes.result.hourlyMaintenanceRan,
      jupiterQuotesSucceeded: lockRes.result.jupiterQuotesSucceeded,
      durationMs,
      errors,
    };
  } catch (err) {
    const msg = formatError(err);
    errors.push(msg);
    logError('schedule', `Cycle error (executionId=${executionId ?? 'none'})`, err);
    return {
      status: 'error',
      executionId,
      phaseARan: false,
      phaseBRan: false,
      tursoSnapshotsRan: false,
      hourlyMaintenanceRan: false,
      jupiterQuotesSucceeded: 0,
      durationMs: Math.max(0, now() - startedAt),
      errors,
    };
  }
}

/**
 * Non-blocking stale-while-revalidate background refresh triggered via Next.js `after()`
 * on `/api/matrix` requests:
 * - Only triggers when `opts.stale || opts.ageSeconds >= 300`.
 * - Checks Redis cooldown `bg:ts:last_run` (< 240s ago -> immediate skip).
 * - Guarded by distributed single-flight lock `lock:cloud-collect` (240s TTL) so
 *   1,000 concurrent visitors trigger AT MOST ONE upstream refresh.
 * - Phase A (~2s): CG + HL poll + `runMatrixBuildJob` -> immediately sets `carry:matrix` live.
 * - Phase B (~28s, only if `bg:ts:last_jup` >= 120s old or missing): 24 Jupiter quotes via `rl:jup`
 *   + `runMatrixBuildJob` + conditional 5-min Turso snapshot + conditional hourly maintenance.
 */
export async function triggerBackgroundRefreshIfNeeded(
  opts: BackgroundRefreshTriggerOptions,
  deps?: BackgroundCollectorDeps,
): Promise<CloudCollectorCycleResult> {
  const now = deps?.now ?? Date.now;
  const startedAt = now();
  const errors: string[] = [];

  if (!opts.stale && opts.ageSeconds < BG_THRESHOLDS_MS.TRIGGER_AGE_SEC) {
    return {
      status: 'fresh_skip',
      phaseARan: false,
      phaseBRan: false,
      tursoSnapshotsRan: false,
      hourlyMaintenanceRan: false,
      jupiterQuotesSucceeded: 0,
      durationMs: Math.max(0, now() - startedAt),
      errors: [],
    };
  }

  try {
    const db = deps?.db ?? getDbClient();
    const redis = deps?.redis ?? (getRedisClient() as BackgroundCollectorRedisClient);
    const jobs = resolveJobs(deps?.jobs);

    // Fast cooldown check before lock acquisition
    const preLastRun = await readTimestampMs(redis, BG_TS_KEYS.LAST_RUN);
    if (preLastRun !== null && now() - preLastRun < BG_THRESHOLDS_MS.COOLDOWN_MS) {
      return {
        status: 'cooldown_skip',
        phaseARan: false,
        phaseBRan: false,
        tursoSnapshotsRan: false,
        hourlyMaintenanceRan: false,
        jupiterQuotesSucceeded: 0,
        durationMs: Math.max(0, now() - startedAt),
        errors: [],
      };
    }

    const lockRes = await withSingleFlightLock(
      redis,
      CLOUD_COLLECT_LOCK_KEY,
      async () => {
        // Re-check cooldown inside lock to avoid races between simultaneous callers
        const lockedLastRun = await readTimestampMs(redis, BG_TS_KEYS.LAST_RUN);
        if (lockedLastRun !== null && now() - lockedLastRun < BG_THRESHOLDS_MS.COOLDOWN_MS) {
          return {
            skippedCooldown: true as const,
            phaseBRan: false,
            jupiterQuotesSucceeded: 0,
            tursoSnapshotsRan: false,
            hourlyMaintenanceRan: false,
          };
        }

        await ensureMigrationsReady(db, jobs, Boolean(deps?.skipMigrationCache || deps?.db));

        // Phase A (~2s): CG + HL + immediate matrix rebuild -> carry:matrix live in Redis
        const { pollCompletedAt } = await runPhaseA(db, redis, jobs, now, errors);

        // Phase B (~28s): only if bg:ts:last_jup is missing or >= 120s old
        const lastJupTs = await readTimestampMs(redis, BG_TS_KEYS.LAST_JUP);
        const shouldRunPhaseB =
          lastJupTs === null || now() - lastJupTs >= BG_THRESHOLDS_MS.JUPITER_MIN_INTERVAL_MS;

        let jupiterQuotesSucceeded = 0;
        let tursoSnapshotsRan = false;
        let hourlyMaintenanceRan = false;

        if (shouldRunPhaseB) {
          try {
            const jupRes = await jobs.runJupiterQuotesJob(redis);
            if (jupRes.acquired && jupRes.result) {
              jupiterQuotesSucceeded = jupRes.result.succeeded;
              if (jupRes.result.succeeded > 0) {
                await writeTimestampMs(redis, BG_TS_KEYS.LAST_JUP, now());
              }
              if (jupRes.result.errors.length > 0) {
                errors.push(...jupRes.result.errors.slice(0, 5).map((e) => `jupiter: ${e}`));
              }
            }
          } catch (err) {
            errors.push(`jupiter: ${formatError(err)}`);
          }

          // Freshness guard if 24 Jupiter quotes took >= 35s
          if (now() - pollCompletedAt >= BG_THRESHOLDS_MS.CACHE_REFRESH_GUARD_MS) {
            const [cgRefresh, hlRefresh] = await Promise.allSettled([
              jobs.runCoinGeckoPollJob(redis, { nowMs: now() }),
              jobs.runHyperliquidPollJob(redis, { refreshMeta: false, nowMs: now() }),
            ]);
            if (cgRefresh.status === 'rejected') {
              errors.push(`coingecko-refresh: ${formatError(cgRefresh.reason)}`);
            }
            if (hlRefresh.status === 'rejected') {
              errors.push(`hyperliquid-refresh: ${formatError(hlRefresh.reason)}`);
            }
          }

          try {
            await jobs.runMatrixBuildJob(db, redis, { nowMs: now() });
          } catch (err) {
            errors.push(`matrix-phase-b: ${formatError(err)}`);
          }

          const maintenance = await runConditionalTursoAndHourly(db, redis, jobs, now, errors);
          tursoSnapshotsRan = maintenance.tursoSnapshotsRan;
          hourlyMaintenanceRan = maintenance.hourlyMaintenanceRan;
        }

        await writeTimestampMs(redis, BG_TS_KEYS.LAST_RUN, now());

        return {
          skippedCooldown: false as const,
          phaseBRan: shouldRunPhaseB,
          jupiterQuotesSucceeded,
          tursoSnapshotsRan,
          hourlyMaintenanceRan,
        };
      },
      CLOUD_COLLECT_LOCK_TTL_MS,
    );

    if (!lockRes.acquired || !lockRes.result) {
      return {
        status: 'lock_held',
        phaseARan: false,
        phaseBRan: false,
        tursoSnapshotsRan: false,
        hourlyMaintenanceRan: false,
        jupiterQuotesSucceeded: 0,
        durationMs: Math.max(0, now() - startedAt),
        errors,
      };
    }

    if (lockRes.result.skippedCooldown) {
      return {
        status: 'cooldown_skip',
        phaseARan: false,
        phaseBRan: false,
        tursoSnapshotsRan: false,
        hourlyMaintenanceRan: false,
        jupiterQuotesSucceeded: 0,
        durationMs: Math.max(0, now() - startedAt),
        errors,
      };
    }

    const durationMs = Math.max(0, now() - startedAt);
    logInfo(
      'swr',
      `Completed stale=${opts.stale} ageSec=${opts.ageSeconds} durationMs=${durationMs} phaseB=${lockRes.result.phaseBRan} jupQuotes=${lockRes.result.jupiterQuotesSucceeded}/${ASSETS.length * 6} tursoSnap=${lockRes.result.tursoSnapshotsRan} hourly=${lockRes.result.hourlyMaintenanceRan} errors=${errors.length}`,
    );

    return {
      status: 'completed',
      phaseARan: true,
      phaseBRan: lockRes.result.phaseBRan,
      tursoSnapshotsRan: lockRes.result.tursoSnapshotsRan,
      hourlyMaintenanceRan: lockRes.result.hourlyMaintenanceRan,
      jupiterQuotesSucceeded: lockRes.result.jupiterQuotesSucceeded,
      durationMs,
      errors,
    };
  } catch (err) {
    const msg = formatError(err);
    errors.push(msg);
    logError('swr', 'Background refresh failed', err);
    return {
      status: 'error',
      phaseARan: false,
      phaseBRan: false,
      tursoSnapshotsRan: false,
      hourlyMaintenanceRan: false,
      jupiterQuotesSucceeded: 0,
      durationMs: Math.max(0, now() - startedAt),
      errors,
    };
  }
}
