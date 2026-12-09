import { ASSET_REGISTRY, isDeepAssetSymbol } from '@/lib/assets';
import type {
  CoinGeckoDerivativeTickerSnapshot,
  HyperliquidPredictedVenueFunding,
} from '@/lib/clients';
import {
  fetchCoinGeckoPacificaDerivatives,
  fetchCoinGeckoSpotSafety,
  fetchHyperliquidFundingHistory,
  fetchHyperliquidL2Book,
  fetchHyperliquidMetaAndAssetCtxs,
  fetchHyperliquidPredictedFundings,
  fetchJupiterCarryQuote,
  type CoinGeckoDerivativesResult,
  type JupiterRedisClient,
} from '@/lib/clients';
import {
  getDbClient,
  getFundingRange,
  getLatestMatrixSnapshot,
  getLatestQuote,
  type DbClient,
} from '@/lib/db';
import {
  BPS_PER_UNIT,
  computeCapitalRequiredUsd,
  computeCarryAnalysis,
  computeFundingApr,
  computeJupiterImpliedMidPair,
  computeShortLiquidationPriceRiseFraction,
  computeSpotRoundTripFromBps,
  computeStressTable,
  computeTotalFriction,
  computeTrailingAverageHourlyRate,
  DEFAULT_PERP_SLIPPAGE,
  DEFAULT_PRICE_SHOCKS,
  DEFAULT_TRAILING_WINDOW_HOURS,
  evaluateCarryVerdict,
  normalizeFundingRate,
  resolveMaintenanceMarginRate,
  type StressTableRow,
} from '@/lib/math';
import {
  cgSafetyKey,
  getJson,
  getRedisClient,
  jupQuoteKey,
  onDemandAssetKey,
  pctKey,
  recordCacheTelemetry,
  REDIS_KEYS,
  REDIS_TTLS_SEC,
  setJson,
  type RedisJsonClient,
  type RedisLedgerClient,
} from '@/lib/redis';
import {
  ALL_TRACKED_ASSETS,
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
  type PerpSlippageSource,
  type QuoteSnapshotRow,
  type SpotSafetySnapshot,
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
  /** Optional size tier for on-demand Tier-1 long-tail Jupiter quoting (defaults to 10000). */
  requestedSizeUsd?: StandardSizeUsd;
  /** When true (API route), allows live on-demand safety gate & Tier-1 long-tail hydration. */
  allowOnDemandFetch?: boolean;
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
  spotSafety?: SpotSafetySnapshot | null;
  isOnDemandTier1?: boolean;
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
 * Validate raw input against all 27 tracked Solana-ecosystem perp assets case-insensitively.
 */
export function normalizeAssetSymbol(raw: string): AssetSymbol | null {
  const normalized = raw.trim().toUpperCase();
  return (ALL_TRACKED_ASSETS as readonly string[]).includes(normalized)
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

  // Tier-1 scanner-only long-tail asset: hydrate live on-demand with Redis caching & rl:jup <= 1 RPS
  if (!isDeepAssetSymbol(symbol) && !matrix.payload.assets[symbol]) {
    if (!options.allowOnDemandFetch) {
      return null;
    }
    return loadOnDemandTier1AssetDetail({
      symbol,
      matrix,
      redis: redisClient,
      nowMs,
      requestedSizeUsd: options.requestedSizeUsd ?? 10000,
    });
  }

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
  // and Redis (`pct:{symbol}`, `cg:safety:{symbol}`), all safely isolated.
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

  const cachedSafetyPromise: Promise<SpotSafetySnapshot | null> =
    matrix.payload.spotSafetyByAsset?.[symbol]
      ? Promise.resolve(matrix.payload.spotSafetyByAsset[symbol] ?? null)
      : redisClient
        ? getJson<SpotSafetySnapshot>(redisClient, cgSafetyKey(symbol)).catch(() => null)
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

  const [fundingHistory30d, percentileCache, spotSafety, tursoQuotePairs] = await Promise.all([
    fundingHistoryPromise,
    pctCachePromise,
    cachedSafetyPromise,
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
    spotSafety,
    isOnDemandTier1: false,
  };
}

/**
 * On-demand live loader for Tier-1 screened long-tail Solana perps not precomputed
 * in the 10-asset Tier-2 background Jupiter loop. Strictly rate-limited via `rl:jup`
 * and cached in Redis (`asset:ondemand:{symbol}`, 180s TTL).
 */
async function loadOnDemandTier1AssetDetail(params: {
  symbol: AssetSymbol;
  matrix: LoadedMatrixResult;
  redis: RedisJsonClient | null;
  nowMs: number;
  requestedSizeUsd: StandardSizeUsd;
}): Promise<AssetDetailPayload | null> {
  const { symbol, matrix, redis, nowMs, requestedSizeUsd } = params;
  const cfg = ASSET_REGISTRY[symbol];
  const cacheKey = onDemandAssetKey(symbol);

  if (redis) {
    const cached = await getJson<AssetDetailPayload>(redis, cacheKey).catch(() => null);
    if (
      cached &&
      cached.symbol === symbol &&
      cached.quotes[requestedSizeUsd]?.buy &&
      cached.quotes[requestedSizeUsd]?.sell
    ) {
      return {
        ...cached,
        ageSeconds: computeAgeSeconds(cached.updatedAt, nowMs),
      };
    }
  }

  const scannerRow = matrix.payload.longTailScanner?.find((row) => row.symbol === symbol) ?? null;
  const ledgerRedis = redis as (RedisJsonClient & Partial<RedisLedgerClient>) | null;

  const ledgerClient =
    ledgerRedis && typeof ledgerRedis.pipeline === 'function'
      ? (ledgerRedis as RedisLedgerClient)
      : null;

  const [hlMetaCtx, l2Book, fundingHistory30d, spotSafety, cachedCgDeriv, cachedHlCtx] =
    await Promise.all([
      fetchHyperliquidMetaAndAssetCtxs(ledgerClient).catch(() => null),
      fetchHyperliquidL2Book(symbol, ledgerClient).catch(() => null),
      fetchHyperliquidFundingHistory(symbol, nowMs - THIRTY_DAYS_MS, nowMs, ledgerClient).catch(
        () => [],
      ),
      fetchCoinGeckoSpotSafety(symbol, ledgerRedis).catch(() => null),
      redis
        ? getJson<{ derivatives?: CoinGeckoDerivativesResult | null }>(
            redis,
            REDIS_KEYS.CG_DERIVATIVES,
          ).catch(() => null)
        : Promise.resolve(null),
      redis
        ? getJson<{
            predictedFundings?: Partial<
              Record<AssetSymbol, Partial<Record<VenueId, HyperliquidPredictedVenueFunding>>>
            >;
          }>(redis, REDIS_KEYS.HL_CTX).catch(() => null)
        : Promise.resolve(null),
    ]);

  // If 60s Redis collector keys expired between cron ticks, lazily fetch predictedFundings (Binance + Bybit)
  // and (only when asset is listed on Pacifica, e.g. TRUMP/PENGU) Pacifica tickers — cached 180s in asset:ondemand:{sym}.
  const cachedByAsset = cachedCgDeriv?.derivatives?.byAsset?.[symbol] ?? null;
  const cachedPredicted = cachedHlCtx?.predictedFundings?.[symbol] ?? null;

  const [livePredicted, livePacifica] = await Promise.all([
    !cachedPredicted
      ? fetchHyperliquidPredictedFundings(ledgerClient)
          .then((res) => res.byAsset[symbol] ?? null)
          .catch(() => null)
      : Promise.resolve(null),
    !cachedByAsset?.pacifica && cfg.coingeckoPacificaSymbol
      ? fetchCoinGeckoPacificaDerivatives(ledgerClient)
          .then((byAsset) => byAsset[symbol] ?? null)
          .catch(() => null)
      : Promise.resolve(null),
  ]);

  const predictedForAsset = cachedPredicted ?? livePredicted;
  const pacTicker: CoinGeckoDerivativeTickerSnapshot | null =
    cachedByAsset?.pacifica ?? livePacifica ?? null;
  const binTicker: CoinGeckoDerivativeTickerSnapshot | null = cachedByAsset?.binance ?? null;

  const hlCtx = hlMetaCtx?.assetCtxs?.[symbol] ?? null;
  const hlMeta = hlMetaCtx?.meta?.[symbol] ?? null;
  const spotMidPrice = scannerRow?.spotMidPrice ?? null;
  const perpMarkPrice = hlCtx?.markPrice ?? scannerRow?.perpMarkPrice ?? null;
  const perpOraclePrice = hlCtx?.oraclePrice ?? null;

  if (spotMidPrice === null && perpMarkPrice === null) {
    return null;
  }

  const basisBps =
    spotMidPrice !== null && perpMarkPrice !== null
      ? ((perpMarkPrice - spotMidPrice) / spotMidPrice) * BPS_PER_UNIT
      : (scannerRow?.basisBps ?? null);

  const marginTiers = hlMeta?.marginTiers ?? hlCtx?.marginTiers ?? [];
  const currentHourlyRate =
    hlCtx?.fundingHourlyRate ??
    (scannerRow?.liveFundingApr != null ? scannerRow.liveFundingApr / (24 * 365) : null);

  const trailing7d = computeTrailingAverageHourlyRate(
    fundingHistory30d,
    DEFAULT_TRAILING_WINDOW_HOURS,
    nowMs,
  );

  // Compute empirical 30d percentile directly from the 30d history prints
  let fundingPercentile30d: number | null = null;
  if (currentHourlyRate !== null && fundingHistory30d.length > 0) {
    let lte = 0;
    for (const row of fundingHistory30d) {
      if (row.hourlyRate <= currentHourlyRate) lte += 1;
    }
    fundingPercentile30d = Number(((lte / fundingHistory30d.length) * 100).toFixed(2));
  }

  const perpSlippageBpsBySize: Partial<Record<StandardSizeUsd, number>> = {};
  const perpSlippageSourceBySize: Partial<Record<StandardSizeUsd, PerpSlippageSource>> = {};
  for (const s of STANDARD_SIZES_USD) {
    const insuff = l2Book?.insufficientDepthBySize[s] ?? false;
    const rate = insuff
      ? (l2Book?.conservativeSlippageRateBySize[s] ?? DEFAULT_PERP_SLIPPAGE)
      : (l2Book?.slippageRateBySize[s] ?? null);
    if (insuff) {
      perpSlippageBpsBySize[s] = Math.max(rate ?? DEFAULT_PERP_SLIPPAGE, DEFAULT_PERP_SLIPPAGE) * BPS_PER_UNIT;
      perpSlippageSourceBySize[s] = 'insufficient_depth';
    } else if (rate !== null) {
      perpSlippageBpsBySize[s] = rate * BPS_PER_UNIT;
      perpSlippageSourceBySize[s] = 'orderbook';
    } else {
      perpSlippageBpsBySize[s] = DEFAULT_PERP_SLIPPAGE * BPS_PER_UNIT;
      perpSlippageSourceBySize[s] = 'assumption_2bps';
    }
  }

  const asset: MatrixAssetSnapshot = {
    symbol,
    spotMidPrice,
    perpMarkPrice,
    perpOraclePrice,
    basisBps,
    openInterestUsd: hlCtx?.openInterestUsd ?? scannerRow?.openInterestUsd ?? null,
    oiChange1hPct: null,
    oiChange24hPct: scannerRow?.oiChange24hPct ?? null,
    fundingPercentile30d,
    marginTiers,
    perpSlippageBpsBySize,
    perpSlippageSourceBySize,
    perpSlippageSource: STANDARD_SIZES_USD.some((s) => perpSlippageSourceBySize[s] === 'insufficient_depth')
      ? 'insufficient_depth'
      : STANDARD_SIZES_USD.every((s) => perpSlippageSourceBySize[s] === 'orderbook')
        ? 'orderbook'
        : 'assumption_2bps',
    perpBookDepthUsd: l2Book?.availableDepthUsd ?? null,
    hyperliquidCoin: cfg.hyperliquidCoin,
    hyperliquidPriceScale: cfg.hyperliquidPriceScale,
    updatedAt: nowMs,
  };

  // On-demand Jupiter V2 quotes strictly through distributed rl:jup for the requested size tier
  const quotes: Partial<Record<StandardSizeUsd, MatrixQuotePairSnapshot>> = {};
  const jupRedis = redis as JupiterRedisClient | null;
  if (spotMidPrice !== null && spotMidPrice > 0 && jupRedis && typeof jupRedis.eval === 'function') {
    for (const s of STANDARD_SIZES_USD) {
      const [cachedBuy, cachedSell] = await Promise.all([
        getJson<QuoteSnapshotRow>(redis!, jupQuoteKey(symbol, s, 'buy')).catch(() => null),
        getJson<QuoteSnapshotRow>(redis!, jupQuoteKey(symbol, s, 'sell')).catch(() => null),
      ]);
      let buy = cachedBuy;
      let sell = cachedSell;

      if (s === requestedSizeUsd && (!buy || !sell)) {
        if (!buy) {
          buy = await fetchJupiterCarryQuote({
            asset: symbol,
            sizeUsd: s,
            side: 'buy',
            midPrice: spotMidPrice,
            redis: jupRedis,
          }).catch(() => null);
          if (buy) {
            await setJson(redis!, jupQuoteKey(symbol, s, 'buy'), buy, REDIS_TTLS_SEC.JUP_QUOTE).catch(
              () => undefined,
            );
          }
        }
        if (!sell) {
          sell = await fetchJupiterCarryQuote({
            asset: symbol,
            sizeUsd: s,
            side: 'sell',
            midPrice: spotMidPrice,
            redis: jupRedis,
          }).catch(() => null);
          if (sell) {
            await setJson(redis!, jupQuoteKey(symbol, s, 'sell'), sell, REDIS_TTLS_SEC.JUP_QUOTE).catch(
              () => undefined,
            );
          }
        }
      }

      if (buy && sell) {
        const buyInUsdc = Number(buy.inAmount) / 1e6;
        const buyOutTokens = Number(buy.outAmount) / 10 ** cfg.decimals;
        const sellInTokens = Number(sell.inAmount) / 10 ** cfg.decimals;
        const sellOutUsdc = Number(sell.outAmount) / 1e6;
        if (buyInUsdc > 0 && buyOutTokens > 0 && sellInTokens > 0 && sellOutUsdc > 0) {
          const imp = computeJupiterImpliedMidPair({
            notionalUsd: s,
            buyInUsdc,
            buyOutTokens,
            sellInTokens,
            sellOutUsdc,
            coingeckoMidPrice: spotMidPrice,
          });
          quotes[s] = {
            sizeUsd: s,
            buy,
            sell,
            roundTripCostBps: imp.roundTripCostBps,
            roundTripCostUsd: imp.roundTripCostUsd,
            buyLegCostBps: imp.buyCostBps,
            sellLegCostBps: imp.sellCostBps,
            jupiterImpliedMid: imp.jupiterImpliedMid,
            oracleDivergenceBps: imp.oracleDivergenceBps,
            updatedAt: Math.max(buy.ts, sell.ts),
          };
        }
      }
    }
  }

  const hlCurrent =
    currentHourlyRate !== null
      ? normalizeFundingRate({
          venue: 'hyperliquid',
          rawRatePerPeriod: currentHourlyRate,
          intervalHours: 1,
          ts: nowMs,
        })
      : null;

  const venues: Partial<Record<VenueId, MatrixVenueSnapshot>> = {
    hyperliquid: {
      venue: 'hyperliquid',
      current: hlCurrent,
      trailing7dHourlyRate: trailing7d.averageHourlyRate,
      trailing7dApr: trailing7d.averageApr,
      trailing7dSampleCount: trailing7d.count,
      openInterestUsd: asset.openInterestUsd,
      oiChange24hPct: asset.oiChange24hPct,
      fundingPercentile30d,
      markPrice: perpMarkPrice,
      oraclePrice: perpOraclePrice,
    },
  };

  // Enrich cross-venue funding (Pacifica, Binance, Bybit) from Redis collector keys or on-demand fallback (cached 180s)
  if (pacTicker && pacTicker.fundingRatePerPeriod !== null) {
    venues.pacifica = {
      venue: 'pacifica',
      current: normalizeFundingRate({
        venue: 'pacifica',
        rawRatePerPeriod: pacTicker.fundingRatePerPeriod,
        intervalHours: 1,
        ts: pacTicker.lastTradedAtMs ?? nowMs,
      }),
      trailing7dHourlyRate: null,
      trailing7dApr: null,
      trailing7dSampleCount: 0,
      openInterestUsd: pacTicker.openInterestUsd,
      oiChange24hPct: null,
      fundingPercentile30d: null,
      markPrice: pacTicker.lastPrice,
      oraclePrice: pacTicker.indexPrice,
    };
  }

  const binPred = predictedForAsset?.binance ?? null;
  if (binPred && Number.isFinite(binPred.hourlyRate)) {
    venues.binance = {
      venue: 'binance',
      current: {
        venue: 'binance',
        rawRatePerPeriod: binPred.rawRatePerPeriod,
        intervalHours: binPred.intervalHours,
        hourlyRate: binPred.hourlyRate,
        dailyRate: binPred.dailyRate,
        apr: binPred.apr,
        ts: binPred.ts,
      },
      trailing7dHourlyRate: null,
      trailing7dApr: null,
      trailing7dSampleCount: 0,
      openInterestUsd: binTicker?.openInterestUsd ?? null,
      oiChange24hPct: null,
      fundingPercentile30d: null,
      markPrice: binTicker?.lastPrice ?? null,
      oraclePrice: binTicker?.indexPrice ?? null,
    };
  } else if (binTicker && binTicker.fundingRatePerPeriod !== null) {
    venues.binance = {
      venue: 'binance',
      current: normalizeFundingRate({
        venue: 'binance',
        rawRatePerPeriod: binTicker.fundingRatePerPeriod,
        intervalHours: 8,
        ts: binTicker.lastTradedAtMs ?? nowMs,
      }),
      trailing7dHourlyRate: null,
      trailing7dApr: null,
      trailing7dSampleCount: 0,
      openInterestUsd: binTicker.openInterestUsd,
      oiChange24hPct: null,
      fundingPercentile30d: null,
      markPrice: binTicker.lastPrice,
      oraclePrice: binTicker.indexPrice,
    };
  }

  const bybPred = predictedForAsset?.bybit ?? null;
  if (bybPred && Number.isFinite(bybPred.hourlyRate)) {
    venues.bybit = {
      venue: 'bybit',
      current: {
        venue: 'bybit',
        rawRatePerPeriod: bybPred.rawRatePerPeriod,
        intervalHours: bybPred.intervalHours,
        hourlyRate: bybPred.hourlyRate,
        dailyRate: bybPred.dailyRate,
        apr: bybPred.apr,
        ts: bybPred.ts,
      },
      trailing7dHourlyRate: null,
      trailing7dApr: null,
      trailing7dSampleCount: 0,
      openInterestUsd: null,
      oiChange24hPct: null,
      fundingPercentile30d: null,
      markPrice: null,
      oraclePrice: null,
    };
  }

  const verdicts: AssetDetailPayload['verdicts'] = {};
  for (const s of STANDARD_SIZES_USD) {
    const pair = quotes[s];
    const insuff = perpSlippageSourceBySize[s] === 'insufficient_depth';
    const slipRate =
      typeof perpSlippageBpsBySize[s] === 'number'
        ? perpSlippageBpsBySize[s]! / BPS_PER_UNIT
        : null;
    const friction =
      pair?.roundTripCostUsd != null
        ? computeTotalFriction({
            notionalUsd: s,
            spotCostUsd: pair.roundTripCostUsd,
            orderBookSlippageRate: slipRate,
            insufficientDepth: insuff,
          })
        : null;

    let mmr: number | null = null;
    if (marginTiers.length > 0) {
      try {
        mmr = resolveMaintenanceMarginRate(s, marginTiers);
      } catch {
        mmr = null;
      }
    }

    const sizeMap: Partial<Record<LeverageTier, MatrixVerdictSnapshot>> = {};
    for (const lev of STANDARD_LEVERAGES) {
      const cap = computeCapitalRequiredUsd(s, lev);
      const liqPct =
        mmr !== null ? computeShortLiquidationPriceRiseFraction(lev, mmr) * 100 : null;
      const carry =
        friction !== null
          ? computeCarryAnalysis({
              notionalUsd: s,
              leverage: lev,
              totalFrictionUsd: friction.totalFrictionUsd,
              trailing7dAvgHourlyRate: trailing7d.averageHourlyRate,
              currentHourlyRate,
            })
          : null;
      const v = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: trailing7d.averageHourlyRate,
        breakevenDays: carry?.trailing7d?.breakevenDays ?? null,
        fundingPercentile30d,
        oiChange24hPct: asset.oiChange24hPct,
        currentHourlyRate,
        insufficientPerpDepth: insuff,
        availablePerpDepthUsd: asset.perpBookDepthUsd ?? null,
        notionalUsd: s,
        spotRiskReasons: spotSafety && !spotSafety.passed ? spotSafety.riskReasons : undefined,
      });
      sizeMap[lev] = {
        sizeUsd: s,
        leverage: lev,
        label: v.label,
        ruleFired: v.ruleFired,
        breakevenDays: carry?.trailing7d?.breakevenDays ?? null,
        net30dUsd: carry?.trailing7d?.netCarryUsd ?? null,
        annualizedRoc: carry?.trailing7d?.annualizedRoc ?? null,
        dailyFundingUsd: carry?.trailing7d?.dailyFundingUsd ?? null,
        totalFrictionUsd: friction?.totalFrictionUsd ?? null,
        liquidationRisePct: liqPct,
        capitalRequiredUsd: cap,
        return30d: carry?.trailing7d?.returnOnCapital ?? null,
        spotCostUsd: friction?.spotCostUsd ?? null,
        perpFeeUsd: friction?.perpFeeUsd ?? null,
        perpSlippageUsd: friction?.perpSlippageUsd ?? null,
        perpSlippageSource: friction?.perpSlippageSource ?? perpSlippageSourceBySize[s],
        currentFundingApr: currentHourlyRate !== null ? computeFundingApr(currentHourlyRate) : null,
        trailing7dFundingApr: trailing7d.averageApr,
        computedBy: v.computedBy,
        disclaimer: v.disclaimer,
      };
    }
    verdicts[s] = sizeMap;
  }

  const payload: AssetDetailPayload = {
    symbol,
    asset,
    quotes,
    venues,
    verdicts,
    stressBySize: computeAssetStressBySize(asset),
    fundingHistory30d,
    updatedAt: nowMs,
    ageSeconds: 0,
    stale: false,
    dataSource: 'redis',
    sourceTimestamps: matrix.payload.sourceTimestamps,
    percentileCache:
      fundingPercentile30d !== null
        ? {
            percentile: fundingPercentile30d,
            sampleCount: fundingHistory30d.length,
            windowFromTs: nowMs - THIRTY_DAYS_MS,
            windowToTs: nowMs,
          }
        : null,
    spotSafety,
    isOnDemandTier1: true,
  };

  if (redis) {
    await setJson(redis, cacheKey, payload, REDIS_TTLS_SEC.ON_DEMAND_ASSET).catch(() => undefined);
  }

  return payload;
}
