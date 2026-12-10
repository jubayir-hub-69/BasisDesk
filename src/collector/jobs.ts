import { ASSET_REGISTRY } from '@/lib/assets';
import {
  fetchCoinGeckoDerivatives,
  fetchCoinGeckoPacificaDerivatives,
  fetchCoinGeckoSolanaMegafilter,
  fetchCoinGeckoSolanaMidPrices,
  fetchCoinGeckoSpotSafety,
  fetchCoinGeckoUnderlyings,
  fetchHyperliquidFundingHistory,
  fetchHyperliquidL2Book,
  fetchHyperliquidMetaAndAssetCtxs,
  fetchHyperliquidPredictedFundings,
  fetchJupiterCarryQuote,
  type CachedWsPricesPayload,
  type CoinGeckoDerivativesResult,
  type CoinGeckoSolanaMegafilterResult,
  type CoinGeckoSolanaMidPricesResult,
  type CoinGeckoUnderlyingsResult,
  type HyperliquidAssetCtxSnapshot as HlClientAssetCtxSnapshot,
  type HyperliquidAssetMeta,
  type HyperliquidPredictedVenueFunding,
  type JupiterRedisClient,
} from '@/lib/clients';
import {
  computeFundingPercentile30d,
  computeTrailingFundingAverage,
  getLatestFunding,
  getLatestQuote,
  insertPaperFundingIdempotent,
  listOpenPaperPositions,
  saveMatrixSnapshot,
  upsertFundingSnapshots,
  upsertQuoteSnapshots,
  type DbClient,
} from '@/lib/db';
import { computeFundingApr } from '@/lib/math';
import {
  cgSafetyKey,
  funding7dKey,
  getJson,
  getJsonBatch,
  jupQuoteKey,
  pctKey,
  REDIS_KEYS,
  REDIS_TTLS_SEC,
  setJson,
  withSingleFlightLock,
  type RedisJsonClient,
  type RedisLedgerClient,
  type RedisLockClient,
  type SingleFlightResult,
} from '@/lib/redis';
import {
  ALL_TRACKED_ASSETS,
  ASSETS,
  STANDARD_SIZES_USD,
  type AssetSymbol,
  type FundingSnapshotRow,
  type MarginTier,
  type MatrixSnapshotPayload,
  type PaperFundingRow,
  type QuoteSnapshotRow,
  type SpotSafetySnapshot,
  type StandardSizeUsd,
  type TradeSide,
  type VenueId,
} from '@/lib/types';
import {
  buildCarryMatrixPayload,
  type AssetIdentityMeta,
  type BuildCarryMatrixInput,
  type CachedPercentileSnapshot,
  type CachedTrailing7dVenueSummary,
  type CoinGeckoDerivativeVenueSnapshot,
  type CoinGeckoUnderlyingAssetSnapshot,
  type HyperliquidAssetCtxSnapshot as BuilderHlAssetCtxSnapshot,
  type HyperliquidAssetMetaSnapshot,
  type QuotePairInput,
} from './matrix-builder';

export type CollectorRedisClient = RedisJsonClient &
  RedisLockClient &
  RedisLedgerClient &
  JupiterRedisClient;

export const HOUR_MS = 3_600_000;
export const SEVEN_DAYS_MS = 7 * 24 * HOUR_MS;
export const THIRTY_DAYS_MS = 30 * 24 * HOUR_MS;
export const BACKFILL_MIN_ROWS_30D = 650;
export const TURSO_QUOTE_FALLBACK_MAX_AGE_MS = 30 * 60 * 1000; // 30 minutes

export const LOCK_TTLS_MS = {
  FUNDING_BACKFILL: 120_000,
  HL_SETTLED_SYNC: 45_000,
  COINGECKO_POLL: 30_000,
  HYPERLIQUID_POLL: 45_000,
  JUPITER_QUOTES: 180_000,
  PERCENTILE_30D: 45_000,
  TRAILING_7D_FUNDING: 45_000,
  SPOT_SAFETY: 90_000,
  MATRIX_BUILD: 30_000,
  TURSO_SNAPSHOTS: 30_000,
  PAPER_FUNDING_ACCRUAL: 60_000,
} as const;

export const JOB_LOCK_KEYS = {
  FUNDING_BACKFILL: 'funding-backfill',
  HL_SETTLED_SYNC: 'hl-settled-sync',
  COINGECKO_POLL: 'coingecko-poll',
  HYPERLIQUID_POLL: 'hyperliquid-poll',
  JUPITER_QUOTES: 'jupiter-quotes',
  PERCENTILE_30D: 'percentile-30d',
  TRAILING_7D_FUNDING: 'trailing-7d-funding',
  SPOT_SAFETY: 'spot-safety',
  MATRIX_BUILD: 'matrix-build',
  TURSO_SNAPSHOTS: 'turso-snapshots',
  PAPER_FUNDING_ACCRUAL: 'paper-funding-accrual',
} as const;

export interface CachedCoinGeckoDerivatives {
  updatedAt: number;
  derivativesUpdatedAt: number | null;
  midPricesUpdatedAt: number | null;
  derivatives: CoinGeckoDerivativesResult | null;
  midPrices: CoinGeckoSolanaMidPricesResult | null;
}

export interface CachedCoinGeckoUnderlyings {
  updatedAt: number;
  underlyings: CoinGeckoUnderlyingsResult;
}

export interface CachedCoinGeckoMegafilter {
  updatedAt: number;
  megafilter: CoinGeckoSolanaMegafilterResult;
}

export interface SpotSafetyJobResult {
  fetched: AssetSymbol[];
  skipped: AssetSymbol[];
  errors: string[];
}

export interface CachedHyperliquidL2Summary {
  asset: AssetSymbol;
  bookTime: number;
  fetchedAt: number;
  spreadBps: number | null;
  slippageRateBySize: Record<StandardSizeUsd, number | null>;
  slippageBpsBySize: Record<StandardSizeUsd, number | null>;
  insufficientDepthBySize?: Record<StandardSizeUsd, boolean>;
  conservativeSlippageRateBySize?: Record<StandardSizeUsd, number | null>;
  availableDepthUsd?: number | null;
}

export interface CachedHyperliquidCtx {
  updatedAt: number;
  assetCtxsUpdatedAt: number | null;
  predictedFundingsUpdatedAt: number | null;
  l2UpdatedAt: number | null;
  assetCtxs: Partial<Record<AssetSymbol, HlClientAssetCtxSnapshot>>;
  predictedFundings: Partial<
    Record<AssetSymbol, Partial<Record<VenueId, HyperliquidPredictedVenueFunding>>>
  >;
  l2ByAsset: Partial<Record<AssetSymbol, CachedHyperliquidL2Summary>>;
}

export interface CachedHyperliquidMeta {
  updatedAt: number;
  meta: Partial<Record<AssetSymbol, HyperliquidAssetMeta>>;
  marginTables: Record<number, MarginTier[]>;
}

export interface CachedPercentileRecord extends CachedPercentileSnapshot {
  asset: AssetSymbol;
  percentile: number | null;
  sampleCount: number;
  currentHourlyRate: number;
  windowFromTs: number;
  windowToTs: number;
  updatedAt: number;
}

export interface CachedTrailing7dVenueAverage extends CachedTrailing7dVenueSummary {
  averageHourlyRate: number | null;
  averageApr: number | null;
  sampleCount: number;
}

export interface CachedTrailing7dRecord {
  asset: AssetSymbol;
  venues: Record<VenueId, CachedTrailing7dVenueAverage>;
  windowFromTs: number;
  windowToTs: number;
  updatedAt: number;
}

export interface BackfillAssetResult {
  asset: AssetSymbol;
  existingCount30d: number;
  fetchedRows: number;
  upsertedRows: number;
  mode: 'full_30d' | 'incremental' | 'skipped' | 'error';
  error?: string;
}

export interface FundingBackfillJobResult {
  assets: BackfillAssetResult[];
  totalUpsertedRows: number;
  errors: string[];
}

export interface HyperliquidSettledSyncJobResult {
  lookbackHours: number;
  upsertedByAsset: Partial<Record<AssetSymbol, number>>;
  totalUpsertedRows: number;
  errors: string[];
}

export interface CoinGeckoPollJobResult {
  derivativesAssets: number;
  underlyingsAssets: number;
  midPricesAssets: number;
  errors: string[];
}

export interface HyperliquidPollJobResult {
  assetCtxCount: number;
  predictedFundingAssets: number;
  l2BookAssets: number;
  metaRefreshed: boolean;
  errors: string[];
}

export interface JupiterQuotesJobResult {
  attempted: number;
  succeeded: number;
  failed: number;
  skippedNoMidPrice: number;
  errors: string[];
}

export interface Percentile30dJobResult {
  computed: Partial<Record<AssetSymbol, { percentile: number | null; sampleCount: number }>>;
  skipped: AssetSymbol[];
  errors: string[];
}

export interface Trailing7dFundingJobResult {
  computed: Partial<
    Record<AssetSymbol, Record<VenueId, { averageHourlyRate: number | null; sampleCount: number }>>
  >;
  skipped: AssetSymbol[];
  errors: string[];
}

export interface MatrixBuildJobResult {
  payload: MatrixSnapshotPayload;
  populatedAssets: number;
  completeQuotePairs: number;
  totalVerdicts: number;
}

export interface TursoSnapshotsJobResult {
  fundingRowsWritten: number;
  quoteRowsWritten: number;
}

export interface PaperFundingAccrualJobResult {
  openPositions: number;
  assetsQueried: number;
  fundingRowsCandidate: number;
  fundingRowsInserted: number;
  errors: string[];
}

const QUOTE_SIDES: readonly TradeSide[] = ['buy', 'sell'];
const TRACKED_VENUES: readonly VenueId[] = ['hyperliquid', 'binance', 'bybit', 'pacifica'];

function isValidCachedTrailing7dRecord(
  value: CachedTrailing7dRecord | null | undefined,
): value is CachedTrailing7dRecord {
  if (!value || typeof value !== 'object' || !value.venues || typeof value.venues !== 'object') {
    return false;
  }
  return (
    typeof value.updatedAt === 'number' &&
    Number.isFinite(value.updatedAt) &&
    value.updatedAt > 0
  );
}

function hasAnyTrailing7dSamples(record: CachedTrailing7dRecord): boolean {
  return TRACKED_VENUES.some((venue) => {
    const entry = record.venues[venue];
    return (
      typeof entry?.sampleCount === 'number' &&
      Number.isFinite(entry.sampleCount) &&
      entry.sampleCount > 0
    );
  });
}

async function computeAssetTrailing7dRecord(
  db: DbClient,
  asset: AssetSymbol,
  nowMs: number,
): Promise<CachedTrailing7dRecord> {
  const windowFromTs = nowMs - SEVEN_DAYS_MS;
  const [hlAvg, binAvg, bybitAvg, pacificaAvg] = await Promise.all(
    TRACKED_VENUES.map((venue) =>
      computeTrailingFundingAverage(db, asset, venue, windowFromTs, nowMs),
    ),
  );

  const toEntry = (
    res: { averageHourlyRate: number | null; sampleCount: number },
  ): CachedTrailing7dVenueAverage => ({
    averageHourlyRate: res.averageHourlyRate,
    averageApr:
      res.averageHourlyRate !== null ? computeFundingApr(res.averageHourlyRate) : null,
    sampleCount: res.sampleCount,
  });

  return {
    asset,
    venues: {
      hyperliquid: toEntry(hlAvg!),
      binance: toEntry(binAvg!),
      bybit: toEntry(bybitAvg!),
      pacifica: toEntry(pacificaAvg!),
    },
    windowFromTs,
    windowToTs: nowMs,
    updatedAt: nowMs,
  };
}

function formatError(err: unknown): string {
  if (err instanceof Error) {
    return `${err.name}: ${err.message}`;
  }
  return String(err);
}

function maxValidTimestamp(values: ReadonlyArray<number | null | undefined>): number | null {
  let latest: number | null = null;
  for (const val of values) {
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      if (latest === null || val > latest) {
        latest = val;
      }
    }
  }
  return latest;
}

function buildAssetIdentityMap(): Partial<Record<AssetSymbol, AssetIdentityMeta>> {
  const map: Partial<Record<AssetSymbol, AssetIdentityMeta>> = {};
  for (const symbol of ASSETS) {
    const cfg = ASSET_REGISTRY[symbol];
    map[symbol] = {
      hyperliquidCoin: cfg.hyperliquidCoin,
      hyperliquidPriceScale: cfg.hyperliquidPriceScale,
    };
  }
  return map;
}

/**
 * Canonicalize a Hyperliquid hourly settlement timestamp (which carries ~10–150ms
 * post-hour block jitter, e.g. `17:00:00.064Z`) to the exact top-of-hour boundary
 * (`Math.round(ts / HOUR_MS) * HOUR_MS`) for `funding_snapshot` deduplication.
 */
export function canonicalizeHyperliquidHourTs(ts: number): number {
  return Math.round(ts / HOUR_MS) * HOUR_MS;
}

/**
 * Canonicalize and deduplicate Hyperliquid hourly `funding_snapshot` rows onto
 * exact top-of-hour boundaries (`ts % 3_600_000 === 0`), sorted ascending.
 */
export function canonicalizeHyperliquidFundingRows(
  rows: readonly FundingSnapshotRow[],
): FundingSnapshotRow[] {
  const byHour = new Map<number, FundingSnapshotRow>();
  for (const row of rows) {
    if (!Number.isFinite(row.ts) || row.ts < 0) {
      continue;
    }
    const canonicalTs = canonicalizeHyperliquidHourTs(row.ts);
    byHour.set(canonicalTs, {
      ...row,
      ts: canonicalTs,
    });
  }
  return [...byHour.values()].sort((a, b) => a.ts - b.ts);
}

// ---------------------------------------------------------------------------
// 1. Funding Backfill Job (30-day Hyperliquid funding history -> Turso)
// ---------------------------------------------------------------------------

/**
 * Ensures at least 30 days (~720 hourly prints) of settled Hyperliquid funding
 * history exist in Turso `funding_snapshot` for every canonical asset.
 *
 * - Canonicalizes `funding_snapshot` timestamps to exact top-of-hour
 *   (`Math.round(row.ts / HOUR_MS) * HOUR_MS`) so settled prints and any
 *   fallback snapshots share a single unambiguous PK per hour.
 * - Safe & idempotent on restart (`INSERT OR REPLACE` on `(asset, venue, ts)`).
 * - If fewer than 650 rows exist in the trailing 30d window, backfills the full 30 days.
 * - If >= 650 rows exist but the latest canonical hour is behind the current hour,
 *   tops up incrementally with exact settled prints.
 */
export async function runFundingBackfillJob(
  db: DbClient,
  redis: CollectorRedisClient,
  options?: { nowMs?: number },
): Promise<SingleFlightResult<FundingBackfillJobResult>> {
  return withSingleFlightLock(
    redis,
    JOB_LOCK_KEYS.FUNDING_BACKFILL,
    async () => {
      const nowMs = options?.nowMs ?? Date.now();
      const windowStartMs = nowMs - THIRTY_DAYS_MS;
      const currentHourBucket = Math.floor(nowMs / HOUR_MS) * HOUR_MS;

      const assetResults: BackfillAssetResult[] = [];
      const errors: string[] = [];
      let totalUpsertedRows = 0;

      for (const asset of ASSETS) {
        try {
          const countRes = await db.execute({
            sql: `SELECT COUNT(*) AS cnt
                  FROM funding_snapshot
                  WHERE asset = ? AND venue = 'hyperliquid' AND ts >= ? AND ts <= ?`,
            args: [asset, windowStartMs, nowMs],
          });
          const existingCount30d = Number(countRes.rows[0]?.cnt ?? 0);

          if (existingCount30d < BACKFILL_MIN_ROWS_30D) {
            const rawRows = await fetchHyperliquidFundingHistory(asset, windowStartMs, nowMs, redis);
            const canonicalRows = canonicalizeHyperliquidFundingRows(rawRows);
            const upsertedRows = await upsertFundingSnapshots(db, canonicalRows);
            totalUpsertedRows += upsertedRows;
            assetResults.push({
              asset,
              existingCount30d,
              fetchedRows: canonicalRows.length,
              upsertedRows,
              mode: 'full_30d',
            });
            continue;
          }

          const latest = await getLatestFunding(db, asset, 'hyperliquid');
          const latestHourBucket = latest ? canonicalizeHyperliquidHourTs(latest.ts) : 0;
          if (!latest || latestHourBucket < currentHourBucket) {
            const fetchFromMs = latest ? latestHourBucket + 1 : windowStartMs;
            const rawRows = await fetchHyperliquidFundingHistory(asset, fetchFromMs, nowMs, redis);
            const canonicalRows = canonicalizeHyperliquidFundingRows(rawRows);
            const upsertedRows = await upsertFundingSnapshots(db, canonicalRows);
            totalUpsertedRows += upsertedRows;
            assetResults.push({
              asset,
              existingCount30d,
              fetchedRows: canonicalRows.length,
              upsertedRows,
              mode: 'incremental',
            });
            continue;
          }

          assetResults.push({
            asset,
            existingCount30d,
            fetchedRows: 0,
            upsertedRows: 0,
            mode: 'skipped',
          });
        } catch (err) {
          const msg = `${asset}: ${formatError(err)}`;
          errors.push(msg);
          assetResults.push({
            asset,
            existingCount30d: 0,
            fetchedRows: 0,
            upsertedRows: 0,
            mode: 'error',
            error: msg,
          });
        }
      }

      return {
        assets: assetResults,
        totalUpsertedRows,
        errors,
      };
    },
    LOCK_TTLS_MS.FUNDING_BACKFILL,
  );
}

/**
 * Hourly incremental sync of settled Hyperliquid `fundingHistory` prints
 * (default lookback: 3 hours) canonicalized onto exact top-of-hour PKs.
 * Ensures continuous daemon mode always records authoritative settled HL rates
 * and replaces any temporary intra-hour fallback row cleanly without duplicates.
 */
export async function runHyperliquidSettledSyncJob(
  db: DbClient,
  redis: CollectorRedisClient,
  options?: { nowMs?: number; lookbackHours?: number },
): Promise<SingleFlightResult<HyperliquidSettledSyncJobResult>> {
  return withSingleFlightLock(
    redis,
    JOB_LOCK_KEYS.HL_SETTLED_SYNC,
    async () => {
      const nowMs = options?.nowMs ?? Date.now();
      const lookbackHours =
        options?.lookbackHours !== undefined &&
        Number.isFinite(options.lookbackHours) &&
        options.lookbackHours > 0
          ? options.lookbackHours
          : 3;
      const fromMs = nowMs - lookbackHours * HOUR_MS;

      const upsertedByAsset: Partial<Record<AssetSymbol, number>> = {};
      const errors: string[] = [];
      let totalUpsertedRows = 0;

      for (const asset of ASSETS) {
        try {
          const rawRows = await fetchHyperliquidFundingHistory(asset, fromMs, nowMs, redis);
          const canonicalRows = canonicalizeHyperliquidFundingRows(rawRows);
          const upserted = await upsertFundingSnapshots(db, canonicalRows);
          upsertedByAsset[asset] = upserted;
          totalUpsertedRows += upserted;
        } catch (err) {
          errors.push(`${asset}: ${formatError(err)}`);
        }
      }

      return {
        lookbackHours,
        upsertedByAsset,
        totalUpsertedRows,
        errors,
      };
    },
    LOCK_TTLS_MS.HL_SETTLED_SYNC,
  );
}

// ---------------------------------------------------------------------------
// 2. CoinGecko Pro Poll Job (derivatives, underlyings, Solana mid prices)
// ---------------------------------------------------------------------------

/**
 * Polls CoinGecko Pro derivatives (Hyperliquid + Binance Futures), underlyings
 * (`per_page=250`), and Solana on-chain spot mid prices, caching results in
 * `cg:derivatives` (60s) and `cg:underlyings` (60s).
 */
export async function runCoinGeckoPollJob(
  redis: CollectorRedisClient,
  options?: { nowMs?: number },
): Promise<SingleFlightResult<CoinGeckoPollJobResult>> {
  return withSingleFlightLock(
    redis,
    JOB_LOCK_KEYS.COINGECKO_POLL,
    async () => {
      const nowMs = options?.nowMs ?? Date.now();
      const errors: string[] = [];

      const existingMegafilter = await getJson<CachedCoinGeckoMegafilter>(
        redis,
        REDIS_KEYS.CG_MEGAFILTER,
      ).catch(() => null);

      const [derivativesRes, underlyingsRes, midPricesRes, pacificaRes, megafilterRes] =
        await Promise.allSettled([
          fetchCoinGeckoDerivatives(redis),
          fetchCoinGeckoUnderlyings(redis),
          fetchCoinGeckoSolanaMidPrices(redis),
          fetchCoinGeckoPacificaDerivatives(redis),
          existingMegafilter === null
            ? fetchCoinGeckoSolanaMegafilter(redis)
            : Promise.resolve(null),
        ]);

      let derivatives: CoinGeckoDerivativesResult | null = null;
      let underlyings: CoinGeckoUnderlyingsResult | null = null;
      let midPrices: CoinGeckoSolanaMidPricesResult | null = null;

      if (derivativesRes.status === 'fulfilled') {
        derivatives = derivativesRes.value;
      } else {
        errors.push(`derivatives: ${formatError(derivativesRes.reason)}`);
      }

      if (pacificaRes.status === 'fulfilled' && pacificaRes.value) {
        const pacByAsset = pacificaRes.value;
        if (!derivatives) {
          derivatives = { fetchedAt: nowMs, byAsset: {} };
        }
        for (const [assetKey, snap] of Object.entries(pacByAsset)) {
          if (!snap) continue;
          const sym = assetKey as AssetSymbol;
          const entry = derivatives.byAsset[sym] ?? {};
          entry.pacifica = snap;
          derivatives.byAsset[sym] = entry;
        }
      }

      if (megafilterRes.status === 'fulfilled' && megafilterRes.value) {
        const megaPayload: CachedCoinGeckoMegafilter = {
          updatedAt: megafilterRes.value.fetchedAt || nowMs,
          megafilter: megafilterRes.value,
        };
        await setJson(
          redis,
          REDIS_KEYS.CG_MEGAFILTER,
          megaPayload,
          REDIS_TTLS_SEC.CG_MEGAFILTER,
        ).catch(() => undefined);
      }

      if (underlyingsRes.status === 'fulfilled') {
        underlyings = underlyingsRes.value;
      } else {
        errors.push(`underlyings: ${formatError(underlyingsRes.reason)}`);
      }

      if (midPricesRes.status === 'fulfilled') {
        midPrices = midPricesRes.value;
      } else {
        errors.push(`midPrices: ${formatError(midPricesRes.reason)}`);
      }

      if (derivatives !== null || midPrices !== null) {
        const existing =
          derivatives === null || midPrices === null
            ? await getJson<CachedCoinGeckoDerivatives>(redis, REDIS_KEYS.CG_DERIVATIVES).catch(
                () => null,
              )
            : null;

        const nextDerivatives = derivatives ?? existing?.derivatives ?? null;
        const nextMidPrices = midPrices ?? existing?.midPrices ?? null;

        const payload: CachedCoinGeckoDerivatives = {
          updatedAt: nowMs,
          derivativesUpdatedAt:
            derivatives !== null
              ? derivatives.fetchedAt
              : (existing?.derivativesUpdatedAt ?? null),
          midPricesUpdatedAt:
            midPrices !== null ? midPrices.fetchedAt : (existing?.midPricesUpdatedAt ?? null),
          derivatives: nextDerivatives,
          midPrices: nextMidPrices,
        };

        await setJson(redis, REDIS_KEYS.CG_DERIVATIVES, payload, REDIS_TTLS_SEC.CG_DERIVATIVES);
      }

      if (underlyings !== null) {
        const payload: CachedCoinGeckoUnderlyings = {
          updatedAt: underlyings.fetchedAt || nowMs,
          underlyings,
        };
        await setJson(redis, REDIS_KEYS.CG_UNDERLYINGS, payload, REDIS_TTLS_SEC.CG_UNDERLYINGS);
      }

      return {
        derivativesAssets: derivatives ? Object.keys(derivatives.byAsset).length : 0,
        underlyingsAssets: underlyings ? Object.keys(underlyings.byAsset).length : 0,
        midPricesAssets: midPrices ? Object.keys(midPrices.prices).length : 0,
        errors,
      };
    },
    LOCK_TTLS_MS.COINGECKO_POLL,
  );
}

// ---------------------------------------------------------------------------
// 3. Hyperliquid Poll Job (metaAndAssetCtxs, predictedFundings, L2 books)
// ---------------------------------------------------------------------------

/**
 * Polls Hyperliquid `metaAndAssetCtxs`, `predictedFundings`, and `l2Book` for
 * all 4 assets, writing `hl:ctx` (60s) and refreshing `hl:meta` (3600s) when
 * `refreshMeta` is requested or `hl:meta` is absent.
 */
export async function runHyperliquidPollJob(
  redis: CollectorRedisClient,
  options?: { refreshMeta?: boolean; nowMs?: number },
): Promise<SingleFlightResult<HyperliquidPollJobResult>> {
  return withSingleFlightLock(
    redis,
    JOB_LOCK_KEYS.HYPERLIQUID_POLL,
    async () => {
      const nowMs = options?.nowMs ?? Date.now();
      const errors: string[] = [];

      const [metaCtxRes, predictedRes, l2Results] = await Promise.all([
        fetchHyperliquidMetaAndAssetCtxs(redis).then(
          (value) => ({ ok: true as const, value }),
          (reason: unknown) => ({ ok: false as const, reason }),
        ),
        fetchHyperliquidPredictedFundings(redis).then(
          (value) => ({ ok: true as const, value }),
          (reason: unknown) => ({ ok: false as const, reason }),
        ),
        Promise.allSettled(ASSETS.map((asset) => fetchHyperliquidL2Book(asset, redis))),
      ]);

      const l2ByAsset: Partial<Record<AssetSymbol, CachedHyperliquidL2Summary>> = {};
      let l2UpdatedAt: number | null = null;

      for (let i = 0; i < ASSETS.length; i += 1) {
        const asset = ASSETS[i]!;
        const settled = l2Results[i]!;
        if (settled.status === 'fulfilled') {
          const snap = settled.value;
          l2ByAsset[asset] = {
            asset: snap.asset,
            bookTime: snap.bookTime,
            fetchedAt: snap.fetchedAt,
            spreadBps: snap.spreadBps,
            slippageRateBySize: snap.slippageRateBySize,
            slippageBpsBySize: snap.slippageBpsBySize,
            insufficientDepthBySize: snap.insufficientDepthBySize,
            conservativeSlippageRateBySize: snap.conservativeSlippageRateBySize,
            availableDepthUsd: snap.availableDepthUsd,
          };
          l2UpdatedAt = maxValidTimestamp([l2UpdatedAt, snap.fetchedAt]);
        } else {
          errors.push(`l2Book(${asset}): ${formatError(settled.reason)}`);
        }
      }

      if (!metaCtxRes.ok) {
        errors.push(`metaAndAssetCtxs: ${formatError(metaCtxRes.reason)}`);
      }
      if (!predictedRes.ok) {
        errors.push(`predictedFundings: ${formatError(predictedRes.reason)}`);
      }

      const l2Count = Object.keys(l2ByAsset).length;
      const hasAnyCtxData = metaCtxRes.ok || predictedRes.ok || l2Count > 0;

      if (hasAnyCtxData) {
        const existingCtx =
          !metaCtxRes.ok || !predictedRes.ok || l2Count < ASSETS.length
            ? await getJson<CachedHyperliquidCtx>(redis, REDIS_KEYS.HL_CTX).catch(() => null)
            : null;

        const mergedL2: Partial<Record<AssetSymbol, CachedHyperliquidL2Summary>> = {
          ...(existingCtx?.l2ByAsset ?? {}),
          ...l2ByAsset,
        };

        const ctxPayload: CachedHyperliquidCtx = {
          updatedAt: nowMs,
          assetCtxsUpdatedAt: metaCtxRes.ok
            ? metaCtxRes.value.fetchedAt
            : (existingCtx?.assetCtxsUpdatedAt ?? null),
          predictedFundingsUpdatedAt: predictedRes.ok
            ? predictedRes.value.fetchedAt
            : (existingCtx?.predictedFundingsUpdatedAt ?? null),
          l2UpdatedAt: l2UpdatedAt ?? existingCtx?.l2UpdatedAt ?? null,
          assetCtxs: metaCtxRes.ok ? metaCtxRes.value.assetCtxs : (existingCtx?.assetCtxs ?? {}),
          predictedFundings: predictedRes.ok
            ? predictedRes.value.byAsset
            : (existingCtx?.predictedFundings ?? {}),
          l2ByAsset: mergedL2,
        };

        await setJson(redis, REDIS_KEYS.HL_CTX, ctxPayload, REDIS_TTLS_SEC.HL_CTX);
      }

      let metaRefreshed = false;
      if (metaCtxRes.ok) {
        const shouldRefreshMeta =
          options?.refreshMeta === true ||
          (await getJson<CachedHyperliquidMeta>(redis, REDIS_KEYS.HL_META).catch(() => null)) ===
            null;

        if (shouldRefreshMeta) {
          const metaPayload: CachedHyperliquidMeta = {
            updatedAt: metaCtxRes.value.fetchedAt || nowMs,
            meta: metaCtxRes.value.meta,
            marginTables: metaCtxRes.value.marginTables,
          };
          await setJson(redis, REDIS_KEYS.HL_META, metaPayload, REDIS_TTLS_SEC.HL_META);
          metaRefreshed = true;
        }
      }

      return {
        assetCtxCount: metaCtxRes.ok ? Object.keys(metaCtxRes.value.assetCtxs).length : 0,
        predictedFundingAssets: predictedRes.ok ? Object.keys(predictedRes.value.byAsset).length : 0,
        l2BookAssets: l2Count,
        metaRefreshed,
        errors,
      };
    },
    LOCK_TTLS_MS.HYPERLIQUID_POLL,
  );
}

// ---------------------------------------------------------------------------
// 4. Jupiter 24-Quote Job (4 assets x 3 sizes x 2 sides at <= 1 RPS)
// ---------------------------------------------------------------------------

/**
 * Fetches all 24 real Jupiter Swap V2 quotes (4 assets × 3 sizes × buy/sell)
 * sequentially through the distributed Redis `rl:jup` token bucket (<= 1 RPS),
 * caching each quote at `jup:quote:{asset}:{sizeUsd}:{side}` (180s TTL).
 *
 * Uses CoinGecko Solana on-chain spot mid prices from Redis `cg:derivatives`;
 * if an asset's mid price is absent, skips that asset without inventing a price.
 */
export async function runJupiterQuotesJob(
  redis: CollectorRedisClient,
): Promise<SingleFlightResult<JupiterQuotesJobResult>> {
  return withSingleFlightLock(
    redis,
    JOB_LOCK_KEYS.JUPITER_QUOTES,
    async () => {
      const cgCache = await getJson<CachedCoinGeckoDerivatives>(
        redis,
        REDIS_KEYS.CG_DERIVATIVES,
      ).catch(() => null);
      const midPrices = cgCache?.midPrices?.prices ?? {};

      let attempted = 0;
      let succeeded = 0;
      let failed = 0;
      let skippedNoMidPrice = 0;
      const errors: string[] = [];

      for (const asset of ASSETS) {
        const midPrice = midPrices[asset];
        if (typeof midPrice !== 'number' || !Number.isFinite(midPrice) || midPrice <= 0) {
          skippedNoMidPrice += STANDARD_SIZES_USD.length * QUOTE_SIDES.length;
          errors.push(`${asset}: missing CoinGecko spot midPrice in Redis; skipped 6 quotes`);
          continue;
        }

        for (const sizeUsd of STANDARD_SIZES_USD) {
          for (const side of QUOTE_SIDES) {
            if (typeof redis.get === 'function') {
              const interactivePriority = await redis
                .get(REDIS_KEYS.RL_JUP_PRIORITY)
                .catch(() => null);
              if (interactivePriority) {
                await new Promise((resolve) => setTimeout(resolve, 1_200));
              }
            }
            attempted += 1;
            try {
              const quote = await fetchJupiterCarryQuote({
                asset,
                sizeUsd,
                side,
                midPrice,
                redis,
              });
              await setJson(
                redis,
                jupQuoteKey(asset, sizeUsd, side),
                quote,
                REDIS_TTLS_SEC.JUP_QUOTE,
              );
              succeeded += 1;
            } catch (err) {
              failed += 1;
              errors.push(`${asset} $${sizeUsd} ${side}: ${formatError(err)}`);
            }
          }
        }
      }

      return {
        attempted,
        succeeded,
        failed,
        skippedNoMidPrice,
        errors,
      };
    },
    LOCK_TTLS_MS.JUPITER_QUOTES,
  );
}

// ---------------------------------------------------------------------------
// 5. 30-Day Empirical Funding Percentile Job (startup if missing + HOURLY)
// ---------------------------------------------------------------------------

/**
 * Computes empirical 30-day Hyperliquid funding percentiles against each asset's
 * current hourly funding rate via Turso PK range query `computeFundingPercentile30d`,
 * caching results at `pct:{asset}` (3600s TTL).
 *
 * Scheduled HOURLY (never every 5 min) to preserve Turso read budget.
 */
export async function runPercentile30dJob(
  db: DbClient,
  redis: CollectorRedisClient,
  options?: { nowMs?: number; onlyIfMissing?: boolean },
): Promise<SingleFlightResult<Percentile30dJobResult>> {
  return withSingleFlightLock(
    redis,
    JOB_LOCK_KEYS.PERCENTILE_30D,
    async () => {
      const nowMs = options?.nowMs ?? Date.now();
      const hlCtx = await getJson<CachedHyperliquidCtx>(redis, REDIS_KEYS.HL_CTX).catch(() => null);

      const computed: Partial<
        Record<AssetSymbol, { percentile: number | null; sampleCount: number }>
      > = {};
      const skipped: AssetSymbol[] = [];
      const errors: string[] = [];

      for (const asset of ASSETS) {
        try {
          if (options?.onlyIfMissing) {
            const existing = await getJson<CachedPercentileRecord>(redis, pctKey(asset)).catch(
              () => null,
            );
            if (existing && existing.percentile !== null && Number.isFinite(existing.percentile)) {
              skipped.push(asset);
              continue;
            }
          }

          let currentHourlyRate: number | null =
            hlCtx?.predictedFundings?.[asset]?.hyperliquid?.hourlyRate ??
            hlCtx?.assetCtxs?.[asset]?.fundingHourlyRate ??
            null;

          if (currentHourlyRate === null || !Number.isFinite(currentHourlyRate)) {
            const latestRow = await getLatestFunding(db, asset, 'hyperliquid');
            currentHourlyRate = latestRow ? latestRow.hourlyRate : null;
          }

          if (currentHourlyRate === null || !Number.isFinite(currentHourlyRate)) {
            skipped.push(asset);
            continue;
          }

          const result = await computeFundingPercentile30d(
            db,
            asset,
            'hyperliquid',
            currentHourlyRate,
            nowMs,
          );

          const record: CachedPercentileRecord = {
            asset,
            percentile: result.percentile,
            sampleCount: result.sampleCount,
            currentHourlyRate,
            windowFromTs: result.windowFromTs,
            windowToTs: result.windowToTs,
            updatedAt: nowMs,
          };

          await setJson(redis, pctKey(asset), record, REDIS_TTLS_SEC.PCT);
          computed[asset] = {
            percentile: result.percentile,
            sampleCount: result.sampleCount,
          };
        } catch (err) {
          errors.push(`${asset}: ${formatError(err)}`);
        }
      }

      return {
        computed,
        skipped,
        errors,
      };
    },
    LOCK_TTLS_MS.PERCENTILE_30D,
  );
}

// ---------------------------------------------------------------------------
// 5b. 7-Day Trailing Cross-Venue Funding Averages Job (startup if missing + HOURLY)
// ---------------------------------------------------------------------------

/**
 * Computes 7-day trailing average hourly funding rates across Hyperliquid, Binance,
 * and Bybit for all 4 assets via indexed Turso PK range aggregations, caching results
 * in Redis at `funding:7d:{asset}` (3600s TTL).
 *
 * Scheduled HOURLY (like `pct:{asset}`) so the 60-second `runMatrixBuildJob` loop
 * reads precomputed 7-day averages from Redis instead of re-scanning all 12 series
 * in Turso every minute.
 */
export async function runTrailing7dFundingJob(
  db: DbClient,
  redis: CollectorRedisClient,
  options?: { nowMs?: number; onlyIfMissing?: boolean },
): Promise<SingleFlightResult<Trailing7dFundingJobResult>> {
  return withSingleFlightLock(
    redis,
    JOB_LOCK_KEYS.TRAILING_7D_FUNDING,
    async () => {
      const nowMs = options?.nowMs ?? Date.now();
      const computed: Trailing7dFundingJobResult['computed'] = {};
      const skipped: AssetSymbol[] = [];
      const errors: string[] = [];

      for (const asset of ASSETS) {
        try {
          if (options?.onlyIfMissing) {
            const existing = await getJson<CachedTrailing7dRecord>(
              redis,
              funding7dKey(asset),
            ).catch(() => null);
            if (isValidCachedTrailing7dRecord(existing) && hasAnyTrailing7dSamples(existing)) {
              skipped.push(asset);
              continue;
            }
          }

          const record = await computeAssetTrailing7dRecord(db, asset, nowMs);
          await setJson(
            redis,
            funding7dKey(asset),
            record,
            hasAnyTrailing7dSamples(record) ? REDIS_TTLS_SEC.FUNDING_7D : 600,
          );

          computed[asset] = {
            hyperliquid: {
              averageHourlyRate: record.venues.hyperliquid.averageHourlyRate,
              sampleCount: record.venues.hyperliquid.sampleCount,
            },
            binance: {
              averageHourlyRate: record.venues.binance.averageHourlyRate,
              sampleCount: record.venues.binance.sampleCount,
            },
            bybit: {
              averageHourlyRate: record.venues.bybit.averageHourlyRate,
              sampleCount: record.venues.bybit.sampleCount,
            },
            pacifica: {
              averageHourlyRate: record.venues.pacifica.averageHourlyRate,
              sampleCount: record.venues.pacifica.sampleCount,
            },
          };
        } catch (err) {
          errors.push(`${asset}: ${formatError(err)}`);
        }
      }

      return {
        computed,
        skipped,
        errors,
      };
    },
    LOCK_TTLS_MS.TRAILING_7D_FUNDING,
  );
}

// ---------------------------------------------------------------------------
// 5c. CoinGecko On-Chain Spot Safety Gate Job (6h cached per Tier-2 asset)
// ---------------------------------------------------------------------------

/**
 * Populates CoinGecko On-Chain Spot Safety Gate + Smart-Money Flow snapshots
 * (`cg:safety:{asset}`, 6-hour Redis TTL) for all Tier-2 deep-quoted assets.
 */
export async function runSpotSafetyJob(
  redis: CollectorRedisClient,
  options?: { onlyIfMissing?: boolean },
): Promise<SingleFlightResult<SpotSafetyJobResult>> {
  return withSingleFlightLock(
    redis,
    JOB_LOCK_KEYS.SPOT_SAFETY,
    async () => {
      const fetched: AssetSymbol[] = [];
      const skipped: AssetSymbol[] = [];
      const errors: string[] = [];

      for (const asset of ASSETS) {
        try {
          if (options?.onlyIfMissing) {
            const existing = await getJson<SpotSafetySnapshot>(redis, cgSafetyKey(asset)).catch(
              () => null,
            );
            if (existing && existing.asset === asset) {
              skipped.push(asset);
              continue;
            }
          }

          const snap = await fetchCoinGeckoSpotSafety(asset, redis, {
            forceRefresh: !options?.onlyIfMissing,
          });
          if (snap) {
            fetched.push(asset);
          } else {
            skipped.push(asset);
          }
        } catch (err) {
          errors.push(`${asset}: ${formatError(err)}`);
        }
      }

      return { fetched, skipped, errors };
    },
    LOCK_TTLS_MS.SPOT_SAFETY,
  );
}

// ---------------------------------------------------------------------------
// 6. Matrix Build Job (Redis + cached 7d/30d -> carry:matrix + Turso fallback)
// ---------------------------------------------------------------------------

/**
 * Reads cached CoinGecko, Hyperliquid (`hl:ctx`, `hl:meta`), 24 Jupiter quotes,
 * `pct:{asset}`, and hourly-cached `funding:7d:{asset}` summaries from Redis ->
 * runs pure `buildCarryMatrixPayload` -> publishes to Redis `carry:matrix` (120s TTL)
 * and persists single-row fallback to Turso `matrix_snapshot`.
 *
 * Performs ZERO Turso `funding_snapshot` scans on the hot 60-second path; only if
 * `funding:7d:{asset}` is absent in Redis does it compute that asset's 7-day average
 * once from Turso and cache it back into Redis (3600s TTL).
 */
export async function runMatrixBuildJob(
  db: DbClient,
  redis: CollectorRedisClient,
  options?: { nowMs?: number },
): Promise<SingleFlightResult<MatrixBuildJobResult>> {
  return withSingleFlightLock(
    redis,
    JOB_LOCK_KEYS.MATRIX_BUILD,
    async () => {
      const nowMs = options?.nowMs ?? Date.now();

      const quoteKeyPlan: Array<{ asset: AssetSymbol; sizeUsd: StandardSizeUsd; side: TradeSide }> =
        [];
      for (const asset of ASSETS) {
        for (const sizeUsd of STANDARD_SIZES_USD) {
          for (const side of QUOTE_SIDES) {
            quoteKeyPlan.push({ asset, sizeUsd, side });
          }
        }
      }

      const quoteKeys = quoteKeyPlan.map(({ asset, sizeUsd, side }) =>
        jupQuoteKey(asset, sizeUsd, side),
      );
      const pctKeys = ASSETS.map((asset) => pctKey(asset));
      const trailing7dKeys = ASSETS.map((asset) => funding7dKey(asset));
      const spotSafetyKeys = ASSETS.map((asset) => cgSafetyKey(asset));

      const coreKeys = [
        REDIS_KEYS.CG_DERIVATIVES,
        REDIS_KEYS.CG_UNDERLYINGS,
        REDIS_KEYS.CG_MEGAFILTER,
        REDIS_KEYS.CG_WS_PRICES,
        REDIS_KEYS.HL_CTX,
        REDIS_KEYS.HL_META,
      ] as const;

      const allBatchKeys = [
        ...coreKeys,
        ...quoteKeys,
        ...pctKeys,
        ...trailing7dKeys,
        ...spotSafetyKeys,
      ];

      const batchValues = await getJsonBatch<unknown>(redis, allBatchKeys).catch(() =>
        allBatchKeys.map(() => null),
      );

      let cursor = 0;
      const cgDerivativesCache = (batchValues[cursor++] ?? null) as CachedCoinGeckoDerivatives | null;
      const cgUnderlyingsCache = (batchValues[cursor++] ?? null) as CachedCoinGeckoUnderlyings | null;
      const cgMegafilterCache = (batchValues[cursor++] ?? null) as CachedCoinGeckoMegafilter | null;
      const cgWsPricesCache = (batchValues[cursor++] ?? null) as CachedWsPricesPayload | null;
      const hlCtxCache = (batchValues[cursor++] ?? null) as CachedHyperliquidCtx | null;
      const hlMetaCache = (batchValues[cursor++] ?? null) as CachedHyperliquidMeta | null;

      const rawQuotes = batchValues.slice(
        cursor,
        cursor + quoteKeys.length,
      ) as Array<QuoteSnapshotRow | null>;
      cursor += quoteKeys.length;

      const rawPercentiles = batchValues.slice(
        cursor,
        cursor + pctKeys.length,
      ) as Array<CachedPercentileRecord | null>;
      cursor += pctKeys.length;

      const rawTrailing7d = batchValues.slice(
        cursor,
        cursor + trailing7dKeys.length,
      ) as Array<CachedTrailing7dRecord | null>;
      cursor += trailing7dKeys.length;

      const rawSpotSafety = batchValues.slice(
        cursor,
        cursor + spotSafetyKeys.length,
      ) as Array<SpotSafetySnapshot | null>;

      // Map cached CoinGecko mid prices across ALL 27 tracked assets, overlaid with live WS G1 ticks
      const spotMidPrices: BuildCarryMatrixInput['spotMidPrices'] = {};
      const cgMidPricesObj = cgDerivativesCache?.midPrices;
      const cgMidTs = cgDerivativesCache?.midPricesUpdatedAt ?? cgMidPricesObj?.fetchedAt ?? null;
      if (cgMidPricesObj?.prices) {
        for (const asset of ALL_TRACKED_ASSETS) {
          const priceUsd = cgMidPricesObj.prices[asset];
          if (typeof priceUsd === 'number' && Number.isFinite(priceUsd) && priceUsd > 0) {
            spotMidPrices[asset] = { priceUsd, updatedAt: cgMidTs };
          }
        }
      }
      if (cgWsPricesCache?.prices) {
        for (const asset of ALL_TRACKED_ASSETS) {
          const wsEntry = cgWsPricesCache.prices[asset];
          if (
            wsEntry &&
            typeof wsEntry.priceUsd === 'number' &&
            Number.isFinite(wsEntry.priceUsd) &&
            wsEntry.priceUsd > 0 &&
            nowMs - wsEntry.updatedAt <= 90_000
          ) {
            spotMidPrices[asset] = { priceUsd: wsEntry.priceUsd, updatedAt: wsEntry.updatedAt };
          }
        }
      }

      // Map cached CoinGecko derivatives (Hyperliquid, Binance, Pacifica)
      const cgDerivatives: BuildCarryMatrixInput['cgDerivatives'] = {};
      const cgDerivByAsset = cgDerivativesCache?.derivatives?.byAsset;
      if (cgDerivByAsset) {
        for (const asset of ALL_TRACKED_ASSETS) {
          const entry = cgDerivByAsset[asset];
          if (!entry) {
            continue;
          }
          const assetMap: Partial<
            Record<'hyperliquid' | 'binance' | 'pacifica', CoinGeckoDerivativeVenueSnapshot>
          > = {};
          for (const venue of ['hyperliquid', 'binance', 'pacifica'] as const) {
            const ticker = entry[venue];
            if (!ticker) {
              continue;
            }
            assetMap[venue] = {
              symbol: ticker.symbol,
              lastPrice: ticker.lastPrice,
              indexPrice: ticker.indexPrice,
              fundingRateFraction: ticker.fundingRatePerPeriod,
              openInterestUsd: ticker.openInterestUsd,
              indexBasisPct: ticker.indexBasisPercentage,
              bidAskSpread: ticker.bidAskSpread,
              volume24hUsd: ticker.h24Volume,
              lastTradedAt: ticker.lastTradedAtMs,
            };
          }
          cgDerivatives[asset] = assetMap;
        }
      }

      // Map cached CoinGecko underlyings across ALL 27 tracked assets
      const cgUnderlyings: BuildCarryMatrixInput['cgUnderlyings'] = {};
      const cgUnderlyingByAsset = cgUnderlyingsCache?.underlyings?.byAsset;
      if (cgUnderlyingByAsset) {
        for (const asset of ALL_TRACKED_ASSETS) {
          const row = cgUnderlyingByAsset[asset];
          if (!row) {
            continue;
          }
          const mapped: CoinGeckoUnderlyingAssetSnapshot = {
            id: row.id,
            currentPrice: row.currentPrice,
            openInterestUsd: row.openInterestUsd,
            oiChange1hPct: row.oiChange1hPct,
            oiChange24hPct: row.oiChange24hPct,
            fundingRatePctPoints: row.rawFundingRatePctPoints,
            totalVolumeUsd: row.totalVolumeUsd,
          };
          cgUnderlyings[asset] = mapped;
        }
      }

      // Map cached CoinGecko Megafilter Solana metrics across ALL 27 tracked assets
      const cgMegafilter: BuildCarryMatrixInput['cgMegafilter'] = {};
      const cgMegaByAsset = cgMegafilterCache?.megafilter?.byAsset;
      if (cgMegaByAsset) {
        for (const asset of ALL_TRACKED_ASSETS) {
          const m = cgMegaByAsset[asset];
          if (m) {
            cgMegafilter[asset] = {
              marketCapUsd: m.marketCapUsd,
              priceChange24hPct: m.priceChange24hPct,
            };
          }
        }
      }

      // Map cached CoinGecko On-Chain Spot Safety Gate snapshots
      const spotSafetyByAsset: BuildCarryMatrixInput['spotSafetyByAsset'] = {};
      for (let i = 0; i < ASSETS.length; i += 1) {
        const asset = ASSETS[i]!;
        const snap = rawSpotSafety[i] ?? null;
        if (snap) {
          spotSafetyByAsset[asset] = snap;
        }
      }

      // Map Hyperliquid meta (marginTiers from hl:meta, with live hl:ctx.assetCtxs.marginTiers backup if hl:meta expired)
      const hlMeta: BuildCarryMatrixInput['hlMeta'] = {};
      for (const asset of ASSETS) {
        const metaEntry = hlMetaCache?.meta?.[asset];
        const ctxEntry = hlCtxCache?.assetCtxs?.[asset];
        const cfg = ASSET_REGISTRY[asset];
        if (metaEntry && Array.isArray(metaEntry.marginTiers) && metaEntry.marginTiers.length > 0) {
          const mapped: HyperliquidAssetMetaSnapshot = {
            hyperliquidCoin: metaEntry.coin,
            hyperliquidPriceScale: metaEntry.priceScale,
            marginTiers: metaEntry.marginTiers,
          };
          hlMeta[asset] = mapped;
        } else if (
          ctxEntry &&
          Array.isArray(ctxEntry.marginTiers) &&
          ctxEntry.marginTiers.length > 0
        ) {
          hlMeta[asset] = {
            hyperliquidCoin: ctxEntry.coin,
            hyperliquidPriceScale: ctxEntry.priceScale,
            marginTiers: ctxEntry.marginTiers,
          };
        } else {
          hlMeta[asset] = {
            hyperliquidCoin: cfg.hyperliquidCoin,
            hyperliquidPriceScale: cfg.hyperliquidPriceScale,
            marginTiers: [],
          };
        }
      }

      // Map Hyperliquid assetCtxs across ALL 27 tracked assets
      const hlAssetCtxs: BuildCarryMatrixInput['hlAssetCtxs'] = {};
      if (hlCtxCache?.assetCtxs) {
        for (const asset of ALL_TRACKED_ASSETS) {
          const ctx = hlCtxCache.assetCtxs[asset];
          if (!ctx) {
            continue;
          }
          const mapped: BuilderHlAssetCtxSnapshot = {
            coin: ctx.coin,
            priceScale: ctx.priceScale,
            markPrice: ctx.markPrice,
            oraclePrice: ctx.oraclePrice,
            midPrice: ctx.midPrice,
            hourlyFundingRate: ctx.fundingHourlyRate,
            openInterestUsd: ctx.openInterestUsd,
            dayNotionalVolumeUsd: ctx.dayNotionalVolumeUsd,
            updatedAt: hlCtxCache.assetCtxsUpdatedAt ?? hlCtxCache.updatedAt,
          };
          hlAssetCtxs[asset] = mapped;
        }
      }

      // Map Hyperliquid L2 slippage rates, insufficient-depth flags, and total depth
      const hlL2SlippageRates: BuildCarryMatrixInput['hlL2SlippageRates'] = {};
      const hlL2InsufficientDepth: BuildCarryMatrixInput['hlL2InsufficientDepth'] = {};
      const hlL2ConservativeSlippageRates: BuildCarryMatrixInput['hlL2ConservativeSlippageRates'] =
        {};
      const hlBookDepthUsd: BuildCarryMatrixInput['hlBookDepthUsd'] = {};
      if (hlCtxCache?.l2ByAsset) {
        for (const asset of ASSETS) {
          const l2 = hlCtxCache.l2ByAsset[asset];
          if (l2?.slippageRateBySize) {
            hlL2SlippageRates[asset] = l2.slippageRateBySize;
          }
          if (l2?.insufficientDepthBySize) {
            hlL2InsufficientDepth[asset] = l2.insufficientDepthBySize;
          }
          if (l2?.conservativeSlippageRateBySize) {
            hlL2ConservativeSlippageRates[asset] = l2.conservativeSlippageRateBySize;
          }
          if (typeof l2?.availableDepthUsd === 'number' && Number.isFinite(l2.availableDepthUsd)) {
            hlBookDepthUsd[asset] = l2.availableDepthUsd;
          }
        }
      }

      // Hydrate any missing Redis quotes (180s TTL expired during fast Phase-A refresh)
      // from recent Turso `quote_snapshot` rows ONLY if <= 30 minutes old (never fabricate!).
      const missingQuoteIndices: number[] = [];
      for (let i = 0; i < quoteKeyPlan.length; i += 1) {
        if (!rawQuotes[i]) {
          missingQuoteIndices.push(i);
        }
      }

      const resolvedQuotes: Array<QuoteSnapshotRow | null> = [...rawQuotes];
      if (missingQuoteIndices.length > 0) {
        const dbFallbacks = await Promise.all(
          missingQuoteIndices.map((idx) => {
            const { asset, sizeUsd, side } = quoteKeyPlan[idx]!;
            return getLatestQuote(db, asset, sizeUsd, side).catch(() => null);
          }),
        );

        for (let j = 0; j < missingQuoteIndices.length; j += 1) {
          const idx = missingQuoteIndices[j]!;
          const dbQuote = dbFallbacks[j] ?? null;
          if (
            dbQuote &&
            Number.isFinite(dbQuote.ts) &&
            dbQuote.ts > 0 &&
            nowMs - dbQuote.ts <= TURSO_QUOTE_FALLBACK_MAX_AGE_MS &&
            dbQuote.ts <= nowMs + 60_000
          ) {
            resolvedQuotes[idx] = dbQuote;
          }
        }
      }

      // Map 24 Jupiter quotes
      const jupiterQuotes: BuildCarryMatrixInput['jupiterQuotes'] = {};
      let latestJupTs: number | null = null;
      for (let i = 0; i < quoteKeyPlan.length; i += 1) {
        const { asset, sizeUsd, side } = quoteKeyPlan[i]!;
        const quote = resolvedQuotes[i] ?? null;
        const assetMap = jupiterQuotes[asset] ?? {};
        const pair: QuotePairInput = assetMap[sizeUsd] ?? { buy: null, sell: null };
        pair[side] = quote;
        assetMap[sizeUsd] = pair;
        jupiterQuotes[asset] = assetMap;
        if (quote && Number.isFinite(quote.ts) && quote.ts > 0) {
          latestJupTs = maxValidTimestamp([latestJupTs, quote.ts]);
        }
      }

      // Self-heal any missing Redis `funding:7d:{asset}` cache entries once from Turso
      // and backfill Redis (3600s TTL) so subsequent 60s builds perform 0 Turso scans.
      const missingTrailing7dIndices: number[] = [];
      for (let i = 0; i < ASSETS.length; i += 1) {
        if (!isValidCachedTrailing7dRecord(rawTrailing7d[i])) {
          missingTrailing7dIndices.push(i);
        }
      }

      const resolvedTrailing7d: Array<CachedTrailing7dRecord | null> = [...rawTrailing7d];
      if (missingTrailing7dIndices.length > 0) {
        const computedFallbacks = await Promise.all(
          missingTrailing7dIndices.map(async (idx) => {
            const asset = ASSETS[idx]!;
            try {
              const record = await computeAssetTrailing7dRecord(db, asset, nowMs);
              if (hasAnyTrailing7dSamples(record)) {
                await setJson(
                  redis,
                  funding7dKey(asset),
                  record,
                  REDIS_TTLS_SEC.FUNDING_7D,
                ).catch(() => undefined);
              }
              return record;
            } catch {
              return null;
            }
          }),
        );
        for (let j = 0; j < missingTrailing7dIndices.length; j += 1) {
          const idx = missingTrailing7dIndices[j]!;
          resolvedTrailing7d[idx] = computedFallbacks[j] ?? null;
        }
      }

      // Map 30d percentiles & cached 7d cross-venue trailing funding averages (HL, Binance, Bybit)
      const percentiles30d: BuildCarryMatrixInput['percentiles30d'] = {};
      const trailing7dAveragesByVenue: BuildCarryMatrixInput['trailing7dAveragesByVenue'] = {};
      let latestPctTs: number | null = null;

      for (let i = 0; i < ASSETS.length; i += 1) {
        const asset = ASSETS[i]!;
        const pct = rawPercentiles[i] ?? null;
        percentiles30d[asset] = pct;
        if (pct) {
          latestPctTs = maxValidTimestamp([latestPctTs, pct.updatedAt, pct.windowToTs]);
        }
        const cached7d = resolvedTrailing7d[i] ?? null;
        if (cached7d) {
          trailing7dAveragesByVenue[asset] = cached7d.venues;
        }
      }

      const coingeckoTs = maxValidTimestamp([
        cgDerivativesCache?.midPricesUpdatedAt,
        cgDerivativesCache?.derivativesUpdatedAt,
        cgUnderlyingsCache?.updatedAt,
      ]);
      const hyperliquidTs = maxValidTimestamp([
        hlCtxCache?.assetCtxsUpdatedAt,
        hlCtxCache?.predictedFundingsUpdatedAt,
        hlCtxCache?.l2UpdatedAt,
      ]);

      const payload = buildCarryMatrixPayload({
        nowMs,
        spotMidPrices,
        cgDerivatives,
        cgMegafilter,
        cgUnderlyings,
        spotSafetyByAsset,
        hlMeta,
        hlAssetCtxs,
        hlPredictedFundings: hlCtxCache?.predictedFundings,
        hlL2SlippageRates,
        hlL2InsufficientDepth,
        hlL2ConservativeSlippageRates,
        hlBookDepthUsd,
        jupiterQuotes,
        trailing7dAveragesByVenue,
        percentiles30d,
        assetMetaBySymbol: buildAssetIdentityMap(),
        sourceTimestamps: {
          coingecko: coingeckoTs,
          hyperliquid: hyperliquidTs,
          jupiter: latestJupTs,
          percentile: latestPctTs,
        },
      });

      await setJson(redis, REDIS_KEYS.CARRY_MATRIX, payload, REDIS_TTLS_SEC.CARRY_MATRIX);
      await saveMatrixSnapshot(db, payload.updatedAt, payload);

      let populatedAssets = 0;
      let completeQuotePairs = 0;
      let totalVerdicts = 0;

      for (const asset of ASSETS) {
        const a = payload.assets[asset];
        if (a && a.spotMidPrice !== null && a.perpMarkPrice !== null) {
          populatedAssets += 1;
        }
        for (const sizeUsd of STANDARD_SIZES_USD) {
          const pair = payload.quotes[asset]?.[sizeUsd];
          if (pair?.buy && pair?.sell) {
            completeQuotePairs += 1;
          }
          const levMap = payload.verdicts[asset]?.[sizeUsd];
          if (levMap) {
            totalVerdicts += Object.keys(levMap).length;
          }
        }
      }

      return {
        payload,
        populatedAssets,
        completeQuotePairs,
        totalVerdicts,
      };
    },
    LOCK_TTLS_MS.MATRIX_BUILD,
  );
}

// ---------------------------------------------------------------------------
// 7. Turso Snapshots Job (12 funding rows + up to 24 quote rows every 5 min)
// ---------------------------------------------------------------------------

/**
 * Persists live cross-venue funding snapshots (up to 12 rows: 4 assets × 3 venues)
 * to `funding_snapshot` and cached Jupiter quotes (up to 24 rows) to `quote_snapshot`.
 *
 * For Hyperliquid (`venue = 'hyperliquid'`), checks `getLatestFunding(db, asset, 'hyperliquid')`
 * first: if a row already covers `bucketTs = Math.floor(obsTs / HOUR_MS) * HOUR_MS`
 * (`canonicalizeHyperliquidHourTs(latest.ts) >= bucketTs`), it NEVER inserts a duplicate row
 * or overwrites an already-settled hour's rate with next-hour predicted funding. A fallback
 * HL row at exact `bucketTs` is written only when no row covers `bucketTs` yet.
 */
export async function runTursoSnapshotsJob(
  db: DbClient,
  redis: CollectorRedisClient,
  options?: { nowMs?: number },
): Promise<SingleFlightResult<TursoSnapshotsJobResult>> {
  return withSingleFlightLock(
    redis,
    JOB_LOCK_KEYS.TURSO_SNAPSHOTS,
    async () => {
      const nowMs = options?.nowMs ?? Date.now();
      const quoteKeyPlan: Array<{ asset: AssetSymbol; sizeUsd: StandardSizeUsd; side: TradeSide }> =
        [];
      for (const asset of ASSETS) {
        for (const sizeUsd of STANDARD_SIZES_USD) {
          for (const side of QUOTE_SIDES) {
            quoteKeyPlan.push({ asset, sizeUsd, side });
          }
        }
      }

      const snapBatchKeys = [
        REDIS_KEYS.HL_CTX,
        REDIS_KEYS.CG_DERIVATIVES,
        ...quoteKeyPlan.map(({ asset, sizeUsd, side }) => jupQuoteKey(asset, sizeUsd, side)),
      ];

      const [snapBatchValues, latestHlRows] = await Promise.all([
        getJsonBatch<unknown>(redis, snapBatchKeys).catch(() => snapBatchKeys.map(() => null)),
        Promise.all(
          ASSETS.map((asset) => getLatestFunding(db, asset, 'hyperliquid').catch(() => null)),
        ),
      ]);

      const hlCtxCache = (snapBatchValues[0] ?? null) as CachedHyperliquidCtx | null;
      const cgDerivCache = (snapBatchValues[1] ?? null) as CachedCoinGeckoDerivatives | null;
      const cachedQuotes = snapBatchValues.slice(2) as Array<QuoteSnapshotRow | null>;

      const fundingRows: FundingSnapshotRow[] = [];

      for (let i = 0; i < ASSETS.length; i += 1) {
        const asset = ASSETS[i]!;
        const latestHl = latestHlRows[i] ?? null;
        const predicted = hlCtxCache?.predictedFundings?.[asset];
        const ctx = hlCtxCache?.assetCtxs?.[asset];
        const cgHl = cgDerivCache?.derivatives?.byAsset?.[asset]?.hyperliquid;
        const cgBin = cgDerivCache?.derivatives?.byAsset?.[asset]?.binance;

        // 1. Hyperliquid: only write a fallback row at `bucketTs` when no row covers `bucketTs` yet.
        // Never duplicate or overwrite a settled hour's rate with next-hour predicted funding.
        const hlPred = predicted?.hyperliquid;
        if (
          hlPred &&
          Number.isFinite(hlPred.rawRatePerPeriod) &&
          Number.isFinite(hlPred.intervalHours) &&
          hlPred.intervalHours > 0 &&
          Number.isFinite(hlPred.hourlyRate)
        ) {
          const obsTs = Number.isFinite(hlPred.ts) && hlPred.ts > 0 ? hlPred.ts : nowMs;
          const bucketTs = Math.floor(obsTs / HOUR_MS) * HOUR_MS;
          const alreadyCovered =
            latestHl !== null && canonicalizeHyperliquidHourTs(latestHl.ts) >= bucketTs;

          if (!alreadyCovered) {
            fundingRows.push({
              asset,
              venue: 'hyperliquid',
              ts: bucketTs,
              ratePerPeriod: hlPred.rawRatePerPeriod,
              intervalHours: hlPred.intervalHours,
              hourlyRate: hlPred.hourlyRate,
              openInterestUsd: ctx?.openInterestUsd ?? cgHl?.openInterestUsd ?? null,
            });
          }
        } else if (ctx && Number.isFinite(ctx.fundingHourlyRate)) {
          const obsTs = hlCtxCache?.assetCtxsUpdatedAt ?? nowMs;
          const bucketTs = Math.floor(obsTs / HOUR_MS) * HOUR_MS;
          const alreadyCovered =
            latestHl !== null && canonicalizeHyperliquidHourTs(latestHl.ts) >= bucketTs;

          if (!alreadyCovered) {
            fundingRows.push({
              asset,
              venue: 'hyperliquid',
              ts: bucketTs,
              ratePerPeriod: ctx.fundingHourlyRate,
              intervalHours: 1,
              hourlyRate: ctx.fundingHourlyRate,
              openInterestUsd: ctx.openInterestUsd ?? cgHl?.openInterestUsd ?? null,
            });
          }
        }

        // 2. Binance (live dynamic fundingIntervalHours from predictedFundings)
        const binPred = predicted?.binance;
        if (
          binPred &&
          Number.isFinite(binPred.rawRatePerPeriod) &&
          Number.isFinite(binPred.intervalHours) &&
          binPred.intervalHours > 0 &&
          Number.isFinite(binPred.hourlyRate)
        ) {
          fundingRows.push({
            asset,
            venue: 'binance',
            ts: Number.isFinite(binPred.ts) && binPred.ts > 0 ? binPred.ts : nowMs,
            ratePerPeriod: binPred.rawRatePerPeriod,
            intervalHours: binPred.intervalHours,
            hourlyRate: binPred.hourlyRate,
            openInterestUsd: cgBin?.openInterestUsd ?? null,
          });
        }

        // 3. Bybit (live dynamic fundingIntervalHours from predictedFundings)
        const bybitPred = predicted?.bybit;
        if (
          bybitPred &&
          Number.isFinite(bybitPred.rawRatePerPeriod) &&
          Number.isFinite(bybitPred.intervalHours) &&
          bybitPred.intervalHours > 0 &&
          Number.isFinite(bybitPred.hourlyRate)
        ) {
          fundingRows.push({
            asset,
            venue: 'bybit',
            ts: Number.isFinite(bybitPred.ts) && bybitPred.ts > 0 ? bybitPred.ts : nowMs,
            ratePerPeriod: bybitPred.rawRatePerPeriod,
            intervalHours: bybitPred.intervalHours,
            hourlyRate: bybitPred.hourlyRate,
            openInterestUsd: null,
          });
        }

        // 4. Pacifica (Solana-native perp DEX, 1h interval via CoinGecko Pro)
        const cgPac = cgDerivCache?.derivatives?.byAsset?.[asset]?.pacifica;
        if (cgPac && typeof cgPac.fundingRatePerPeriod === 'number' && Number.isFinite(cgPac.fundingRatePerPeriod)) {
          fundingRows.push({
            asset,
            venue: 'pacifica',
            ts:
              typeof cgPac.lastTradedAtMs === 'number' &&
              Number.isFinite(cgPac.lastTradedAtMs) &&
              cgPac.lastTradedAtMs > 0
                ? cgPac.lastTradedAtMs
                : nowMs,
            ratePerPeriod: cgPac.fundingRatePerPeriod,
            intervalHours: 1,
            hourlyRate: cgPac.fundingRatePerPeriod,
            openInterestUsd: cgPac.openInterestUsd ?? null,
          });
        }
      }

      const quoteRows: QuoteSnapshotRow[] = [];
      for (const quote of cachedQuotes) {
        if (
          quote &&
          typeof quote.inAmount === 'string' &&
          typeof quote.outAmount === 'string' &&
          Number.isFinite(quote.midPrice) &&
          quote.midPrice > 0 &&
          Number.isFinite(quote.costBps) &&
          Number.isFinite(quote.ts) &&
          quote.ts > 0
        ) {
          quoteRows.push(quote);
        }
      }

      const [fundingRowsWritten, quoteRowsWritten] = await Promise.all([
        upsertFundingSnapshots(db, fundingRows),
        upsertQuoteSnapshots(db, quoteRows),
      ]);

      return {
        fundingRowsWritten,
        quoteRowsWritten,
      };
    },
    LOCK_TTLS_MS.TURSO_SNAPSHOTS,
  );
}

// ---------------------------------------------------------------------------
// 8. Paper Blotter Funding Accrual Job (hourly)
// ---------------------------------------------------------------------------

/**
 * Accrues exact settled Hyperliquid hourly funding payments for all open paper
 * positions using `fetchHyperliquidFundingHistory` and idempotent inserts
 * (`INSERT OR IGNORE` on `(position_id, ts)`).
 *
 * Positive hourly rate => short receives positive `amountUsd`;
 * Negative hourly rate => short pays negative `amountUsd`.
 */
export async function runPaperFundingAccrualJob(
  db: DbClient,
  redis: CollectorRedisClient,
  options?: { nowMs?: number },
): Promise<SingleFlightResult<PaperFundingAccrualJobResult>> {
  return withSingleFlightLock(
    redis,
    JOB_LOCK_KEYS.PAPER_FUNDING_ACCRUAL,
    async () => {
      const nowMs = options?.nowMs ?? Date.now();
      const openPositions = await listOpenPaperPositions(db);

      if (openPositions.length === 0) {
        return {
          openPositions: 0,
          assetsQueried: 0,
          fundingRowsCandidate: 0,
          fundingRowsInserted: 0,
          errors: [],
        };
      }

      const positionsByAsset = new Map<AssetSymbol, typeof openPositions>();
      for (const pos of openPositions) {
        const list = positionsByAsset.get(pos.asset) ?? [];
        list.push(pos);
        positionsByAsset.set(pos.asset, list);
      }

      const paperFundingRows: PaperFundingRow[] = [];
      const errors: string[] = [];
      let assetsQueried = 0;

      for (const [asset, positions] of positionsByAsset.entries()) {
        const minOpenedAt = Math.min(...positions.map((p) => p.openedAt));
        if (!Number.isFinite(minOpenedAt) || minOpenedAt > nowMs) {
          continue;
        }

        try {
          assetsQueried += 1;
          const settledHistory = await fetchHyperliquidFundingHistory(
            asset,
            minOpenedAt,
            nowMs,
            redis,
          );

          for (const pos of positions) {
            for (const print of settledHistory) {
              if (print.ts < pos.openedAt || print.ts > nowMs) {
                continue;
              }
              const amountUsd = pos.sizeUsd * print.hourlyRate;
              paperFundingRows.push({
                positionId: pos.id,
                ts: print.ts,
                hourlyRate: print.hourlyRate,
                amountUsd: amountUsd === 0 ? 0 : amountUsd,
              });
            }
          }
        } catch (err) {
          errors.push(`${asset}: ${formatError(err)}`);
        }
      }

      const fundingRowsInserted = await insertPaperFundingIdempotent(db, paperFundingRows);

      return {
        openPositions: openPositions.length,
        assetsQueried,
        fundingRowsCandidate: paperFundingRows.length,
        fundingRowsInserted,
        errors,
      };
    },
    LOCK_TTLS_MS.PAPER_FUNDING_ACCRUAL,
  );
}
