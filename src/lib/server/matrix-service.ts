import {
  getDbClient,
  getFundingRange,
  getLatestMatrixSnapshot,
  getLatestQuote,
  type DbClient,
} from '@/lib/db';
import {
  computeSpotRoundTripFromBps,
  computeStressTable,
  DEFAULT_PRICE_SHOCKS,
  resolveMaintenanceMarginRate,
  type StressTableRow,
} from '@/lib/math';
import {
  getJson,
  getRedisClient,
  pctKey,
  recordCacheTelemetry,
  REDIS_KEYS,
  type RedisJsonClient,
} from '@/lib/redis';
import {
  ASSETS,
  STANDARD_LEVERAGES,
  STANDARD_SIZES_USD,
  type AssetSymbol,
  type FundingSnapshotRow,
  type LeverageTier,
  type MatrixAssetSnapshot,
  type MatrixQuotePairSnapshot,
  type MatrixSnapshotPayload,
  type MatrixVenueSnapshot,
  type MatrixVerdictSnapshot,
  type QuoteSnapshotRow,
  type StandardSizeUsd,
  type VenueId,
} from '@/lib/types';

export const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export type MatrixDataSource = 'redis' | 'turso_fallback';

export interface LoadMatrixOptions {
  redis?: RedisJsonClient | null;
  db?: DbClient | null;
  nowMs?: number;
}

export interface LoadedMatrixResult {
  payload: MatrixSnapshotPayload & { dataSource: MatrixDataSource };
  stale: boolean;
  dataSource: MatrixDataSource;
  ageSeconds: number;
}

export interface LoadAssetDetailOptions {
  symbol: AssetSymbol;
  redis?: RedisJsonClient | null;
  db?: DbClient | null;
  nowMs?: number;
}

export interface CachedPercentilePayload {
  percentile: number | null;
  sampleCount: number | null;
  windowFromTs: number | null;
  windowToTs: number | null;
}

export interface AssetDetailPayload {
  symbol: AssetSymbol;
  asset: MatrixAssetSnapshot | null;
  quotes: Partial<Record<StandardSizeUsd, MatrixQuotePairSnapshot>>;
  venues: Partial<Record<VenueId, MatrixVenueSnapshot>>;
  verdicts: Partial<
    Record<StandardSizeUsd, Partial<Record<LeverageTier, MatrixVerdictSnapshot>>>
  >;
  stressBySize: Partial<Record<StandardSizeUsd, StressTableRow[]>>;
  fundingHistory30d: FundingSnapshotRow[];
  updatedAt: number;
  ageSeconds: number;
  stale: boolean;
  dataSource: MatrixDataSource;
  sourceTimestamps?: MatrixSnapshotPayload['sourceTimestamps'];
  percentileCache?: CachedPercentilePayload | null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Compute non-negative snapshot age in integer seconds.
 */
export function computeAgeSeconds(updatedAt: number, nowMs: number = Date.now()): number {
  if (!Number.isFinite(updatedAt) || updatedAt <= 0 || !Number.isFinite(nowMs)) {
    return 0;
  }
  return Math.max(0, Math.floor((nowMs - updatedAt) / 1000));
}

/**
 * Validate raw input against supported canonical assets (`SOL`, `JUP`, `BONK`, `WIF`)
 * case-insensitively.
 */
export function normalizeAssetSymbol(raw: string): AssetSymbol | null {
  const normalized = raw.trim().toUpperCase();
  return (ASSETS as readonly string[]).includes(normalized)
    ? (normalized as AssetSymbol)
    : null;
}

/**
 * Runtime guard validating that a deserialized object satisfies the core
 * `MatrixSnapshotPayload` structure.
 */
export function isValidMatrixSnapshotPayload(
  value: unknown,
): value is MatrixSnapshotPayload {
  if (!isPlainRecord(value)) {
    return false;
  }

  if (
    typeof value.updatedAt !== 'number' ||
    !Number.isFinite(value.updatedAt) ||
    value.updatedAt <= 0
  ) {
    return false;
  }

  return (
    isPlainRecord(value.assets) &&
    isPlainRecord(value.quotes) &&
    isPlainRecord(value.venues) &&
    isPlainRecord(value.verdicts)
  );
}

function resolveOptionalRedisClient(
  explicit: RedisJsonClient | null | undefined,
): RedisJsonClient | null {
  if (explicit !== undefined) {
    return explicit;
  }
  try {
    return getRedisClient();
  } catch {
    return null;
  }
}

function resolveOptionalDbClient(explicit: DbClient | null | undefined): DbClient | null {
  if (explicit !== undefined) {
    return explicit;
  }
  try {
    return getDbClient();
  } catch {
    return null;
  }
}

function parseCachedPercentile(raw: unknown): CachedPercentilePayload | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return {
      percentile: raw,
      sampleCount: null,
      windowFromTs: null,
      windowToTs: null,
    };
  }

  if (!isPlainRecord(raw)) {
    return null;
  }

  const percentile =
    typeof raw.percentile === 'number' && Number.isFinite(raw.percentile)
      ? raw.percentile
      : null;
  const sampleCount =
    typeof raw.sampleCount === 'number' && Number.isFinite(raw.sampleCount)
      ? raw.sampleCount
      : null;
  const windowFromTs =
    typeof raw.windowFromTs === 'number' && Number.isFinite(raw.windowFromTs)
      ? raw.windowFromTs
      : null;
  const windowToTs =
    typeof raw.windowToTs === 'number' && Number.isFinite(raw.windowToTs)
      ? raw.windowToTs
      : null;

  if (percentile === null && sampleCount === null) {
    return null;
  }

  return {
    percentile,
    sampleCount,
    windowFromTs,
    windowToTs,
  };
}

function pickNewerQuote(
  primary: QuoteSnapshotRow | null | undefined,
  candidate: QuoteSnapshotRow | null | undefined,
): QuoteSnapshotRow | null {
  if (!primary) {
    return candidate ?? null;
  }
  if (!candidate) {
    return primary;
  }
  return candidate.ts > primary.ts ? candidate : primary;
}

/**
 * Load the precomputed carry matrix strictly from Redis (`carry:matrix`) with
 * automatic single-row Turso fallback (`matrix_snapshot`, id = 1).
 *
 * ZERO upstream API calls are ever made here.
 * Returns `null` when both Redis and Turso are empty (cold start).
 */
export async function loadMatrixWithFallback(
  options: LoadMatrixOptions = {},
): Promise<LoadedMatrixResult | null> {
  const nowMs = options.nowMs ?? Date.now();
  const redisClient = resolveOptionalRedisClient(options.redis);

  // Step 1: Hot path — Redis carry:matrix
  let redisReachable = true;
  if (redisClient) {
    try {
      const cached = await getJson<unknown>(redisClient, REDIS_KEYS.CARRY_MATRIX);
      if (isValidMatrixSnapshotPayload(cached)) {
        await recordCacheTelemetry(redisClient, 'redis_read_hits');
        const ageSeconds = computeAgeSeconds(cached.updatedAt, nowMs);
        const payload: MatrixSnapshotPayload & { dataSource: 'redis' } = {
          ...cached,
          stale: false,
          dataSource: 'redis',
        };
        return {
          payload,
          stale: false,
          dataSource: 'redis',
          ageSeconds,
        };
      }
    } catch {
      redisReachable = false;
      // Redis failure cleanly triggers Turso fallback instead of HTTP 500.
    }
  }

  // Step 2: Cold/outage fallback — single-row primary-key read from Turso
  const dbClient = options.db !== undefined ? options.db : getDbClient();
  if (!dbClient) {
    return null;
  }

  const snapshot = await getLatestMatrixSnapshot(dbClient);
  if (!snapshot || !isValidMatrixSnapshotPayload(snapshot.payload)) {
    return null;
  }

  if (redisClient && redisReachable) {
    await recordCacheTelemetry(redisClient, 'turso_fallbacks');
  }

  const updatedAt =
    Number.isFinite(snapshot.updatedAt) && snapshot.updatedAt > 0
      ? snapshot.updatedAt
      : snapshot.payload.updatedAt;
  const ageSeconds = computeAgeSeconds(updatedAt, nowMs);
  const payload: MatrixSnapshotPayload & { dataSource: 'turso_fallback' } = {
    ...snapshot.payload,
    updatedAt,
    stale: true,
    dataSource: 'turso_fallback',
  };

  return {
    payload,
    stale: true,
    dataSource: 'turso_fallback',
    ageSeconds,
  };
}

/**
 * Compute interactive liquidation stress tables across all 3 standard notional sizes
 * ($1k / $10k / $50k) and leverages (2x / 3x / 5x) at +20% / +40% upward shocks,
 * resolving maintenance margin rate `m` strictly from the asset's live venue `marginTiers`.
 */
export function computeAssetStressBySize(
  asset: MatrixAssetSnapshot | null,
): Partial<Record<StandardSizeUsd, StressTableRow[]>> {
  const stressBySize: Partial<Record<StandardSizeUsd, StressTableRow[]>> = {};

  if (!asset || !Array.isArray(asset.marginTiers) || asset.marginTiers.length === 0) {
    return stressBySize;
  }

  for (const sizeUsd of STANDARD_SIZES_USD) {
    try {
      const maintenanceMarginRate = resolveMaintenanceMarginRate(
        sizeUsd,
        asset.marginTiers,
      );
      stressBySize[sizeUsd] = computeStressTable({
        notionalUsd: sizeUsd,
        maintenanceMarginRate,
        leverages: STANDARD_LEVERAGES,
        shocks: DEFAULT_PRICE_SHOCKS,
      });
    } catch {
      // Skip sizes not covered by valid venue margin tiers; never hardcode m.
    }
  }

  return stressBySize;
}

/**
 * Load full asset detail for `/api/assets/[symbol]`:
 * - Matrix snapshot via `loadMatrixWithFallback`
 * - 30-day Hyperliquid funding history from Turso (`getFundingRange`)
 * - Latest Turso quote fallback when matrix is stale or missing quote legs
 * - Cached 30-day funding percentile (`pct:{symbol}`) if present in Redis
 * - Full interactive stress tables (`2x`, `3x`, `5x` at `+20%`, `+40%`) for all 3 sizes
 *
 * ZERO upstream API calls are ever made here.
 */
export async function loadAssetDetail(
  options: LoadAssetDetailOptions,
): Promise<AssetDetailPayload | null> {
  const nowMs = options.nowMs ?? Date.now();
  const { symbol } = options;

  const matrix = await loadMatrixWithFallback({
    redis: options.redis,
    db: options.db,
    nowMs,
  });

  if (!matrix) {
    return null;
  }

  const redisClient = resolveOptionalRedisClient(options.redis);
  const dbClient = resolveOptionalDbClient(options.db);

  const rawAsset = matrix.payload.assets[symbol] ?? null;
  let asset: MatrixAssetSnapshot | null = rawAsset ? { ...rawAsset } : null;

  const rawVenues = matrix.payload.venues[symbol] ?? {};
  const venues: Partial<Record<VenueId, MatrixVenueSnapshot>> = {};
  for (const [venueKey, venueSnap] of Object.entries(rawVenues)) {
    if (venueSnap) {
      venues[venueKey as VenueId] = { ...venueSnap };
    }
  }

  const rawQuotes = matrix.payload.quotes[symbol] ?? {};
  const quotes: Partial<Record<StandardSizeUsd, MatrixQuotePairSnapshot>> = {};
  for (const sizeUsd of STANDARD_SIZES_USD) {
    const existing = rawQuotes[sizeUsd];
    if (existing) {
      quotes[sizeUsd] = { ...existing };
    }
  }

  const verdicts = matrix.payload.verdicts[symbol] ?? {};

  // Parallel read-only enrichment from Turso (30d HL history + missing/stale quotes)
  // and Redis (`pct:{symbol}`), all safely isolated so secondary failures never break the response.
  const fundingHistoryPromise: Promise<FundingSnapshotRow[]> = dbClient
    ? getFundingRange(dbClient, symbol, 'hyperliquid', nowMs - THIRTY_DAYS_MS, nowMs).catch(
        () => [],
      )
    : Promise.resolve([]);

  const pctCachePromise: Promise<CachedPercentilePayload | null> = redisClient
    ? getJson<unknown>(redisClient, pctKey(symbol))
        .then(parseCachedPercentile)
        .catch(() => null)
    : Promise.resolve(null);

  const sizesNeedingQuoteCheck = dbClient
    ? STANDARD_SIZES_USD.filter((sizeUsd) => {
        const pair = quotes[sizeUsd];
        return matrix.stale || !pair || !pair.buy || !pair.sell;
      })
    : [];

  const tursoQuotePairsPromise = Promise.all(
    sizesNeedingQuoteCheck.map(async (sizeUsd) => {
      if (!dbClient) {
        return { sizeUsd, buy: null, sell: null };
      }
      const [buy, sell] = await Promise.all([
        getLatestQuote(dbClient, symbol, sizeUsd, 'buy').catch(() => null),
        getLatestQuote(dbClient, symbol, sizeUsd, 'sell').catch(() => null),
      ]);
      return { sizeUsd, buy, sell };
    }),
  );

  const [fundingHistory30d, percentileCache, tursoQuotePairs] = await Promise.all([
    fundingHistoryPromise,
    pctCachePromise,
    tursoQuotePairsPromise,
  ]);

  // Hydrate quotes with newer/missing Turso snapshots without inventing data.
  for (const { sizeUsd, buy: dbBuy, sell: dbSell } of tursoQuotePairs) {
    const existing = quotes[sizeUsd];
    const mergedBuy = pickNewerQuote(existing?.buy, dbBuy);
    const mergedSell = pickNewerQuote(existing?.sell, dbSell);

    if (!mergedBuy && !mergedSell) {
      continue;
    }

    const changed =
      mergedBuy !== (existing?.buy ?? null) || mergedSell !== (existing?.sell ?? null);

    if (changed || !existing) {
      const roundTripCostBps =
        mergedBuy && mergedSell ? mergedBuy.costBps + mergedSell.costBps : null;
      const roundTripCostUsd =
        roundTripCostBps !== null
          ? computeSpotRoundTripFromBps(sizeUsd, roundTripCostBps)
          : null;
      const updatedAt =
        mergedBuy && mergedSell
          ? Math.max(mergedBuy.ts, mergedSell.ts)
          : (mergedBuy?.ts ?? mergedSell?.ts ?? null);

      quotes[sizeUsd] = {
        sizeUsd,
        buy: mergedBuy,
        sell: mergedSell,
        roundTripCostBps,
        roundTripCostUsd,
        updatedAt,
      };
    }
  }

  // Hydrate 30-day funding percentile from `pct:{symbol}` if absent on snapshot.
  if (percentileCache && percentileCache.percentile !== null) {
    if (asset && asset.fundingPercentile30d === null) {
      asset = {
        ...asset,
        fundingPercentile30d: percentileCache.percentile,
      };
    }
    if (venues.hyperliquid && venues.hyperliquid.fundingPercentile30d === null) {
      venues.hyperliquid = {
        ...venues.hyperliquid,
        fundingPercentile30d: percentileCache.percentile,
      };
    }
  }

  const stressBySize = computeAssetStressBySize(asset);

  return {
    symbol,
    asset,
    quotes,
    venues,
    verdicts,
    stressBySize,
    fundingHistory30d,
    updatedAt: matrix.payload.updatedAt,
    ageSeconds: matrix.ageSeconds,
    stale: matrix.stale,
    dataSource: matrix.dataSource,
    ...(matrix.payload.sourceTimestamps !== undefined
      ? { sourceTimestamps: matrix.payload.sourceTimestamps }
      : {}),
    percentileCache,
  };
}
