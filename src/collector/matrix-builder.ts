import { ASSET_REGISTRY, USDC_DECIMALS } from '@/lib/assets';
import {
  BPS_PER_UNIT,
  computeCapitalRequiredUsd,
  computeCarryAnalysis,
  computeDailyFundingUsd,
  computeFundingApr,
  computeJupiterImpliedMidPair,
  computeShortLiquidationPriceRiseFraction,
  computeSpotRoundTripFromBps,
  computeTotalFriction,
  computeTrailingAverageHourlyRate,
  DEFAULT_PERP_SLIPPAGE,
  DEFAULT_TRAILING_WINDOW_HOURS,
  evaluateCarryVerdict,
  normalizeFundingRate,
  resolveMaintenanceMarginRate,
  type PerpSlippageSource,
} from '@/lib/math';
import {
  ALL_TRACKED_ASSETS,
  ASSETS,
  STANDARD_LEVERAGES,
  STANDARD_SIZES_USD,
  type AssetSymbol,
  type FundingSnapshotRow,
  type LeverageTier,
  type LongTailScannerEntry,
  type MarginTier,
  type MatrixAssetSnapshot,
  type MatrixQuotePairSnapshot,
  type MatrixSnapshotPayload,
  type MatrixVenueSnapshot,
  type MatrixVerdictSnapshot,
  type NormalizedFunding,
  type QuoteSnapshotRow,
  type SpotSafetySnapshot,
  type StandardSizeUsd,
  type VenueId,
} from '@/lib/types';

export interface MidPriceSnapshot {
  priceUsd: number;
  updatedAt?: number | null;
}

export interface CoinGeckoDerivativeVenueSnapshot {
  symbol?: string;
  lastPrice: number | null;
  indexPrice: number | null;
  /** Funding rate as a decimal fraction per venue period (already divided by 100). */
  fundingRateFraction: number | null;
  openInterestUsd: number | null;
  indexBasisPct?: number | null;
  bidAskSpread?: number | null;
  volume24hUsd?: number | null;
  lastTradedAt?: number | null;
}

export interface CoinGeckoUnderlyingAssetSnapshot {
  id?: string;
  currentPrice?: number | null;
  openInterestUsd: number | null;
  oiChange1hPct: number | null;
  oiChange24hPct: number | null;
  fundingRatePctPoints?: number | null;
  totalVolumeUsd?: number | null;
}

export interface HyperliquidAssetCtxSnapshot {
  coin?: string;
  priceScale?: number;
  /** Per-1-spot-token USD mark price (already divided by hyperliquidPriceScale). */
  markPrice: number | null;
  /** Per-1-spot-token USD oracle price (already divided by hyperliquidPriceScale). */
  oraclePrice: number | null;
  midPrice?: number | null;
  /** Live 1-hour Hyperliquid funding rate fraction. */
  hourlyFundingRate: number | null;
  /** Open interest in USD (contracts * rawMarkPx). */
  openInterestUsd: number | null;
  dayNotionalVolumeUsd?: number | null;
  updatedAt?: number | null;
}

export interface HyperliquidAssetMetaSnapshot {
  hyperliquidCoin?: string;
  hyperliquidPriceScale?: number;
  marginTiers: MarginTier[];
}

export interface CachedPercentileSnapshot {
  percentile: number | null;
  sampleCount: number;
  windowFromTs?: number | null;
  windowToTs?: number | null;
  currentHourlyRate?: number | null;
  updatedAt?: number | null;
}

export interface CachedTrailing7dVenueSummary {
  averageHourlyRate: number | null;
  averageApr?: number | null;
  sampleCount: number;
}

export interface QuotePairInput {
  buy: QuoteSnapshotRow | null;
  sell: QuoteSnapshotRow | null;
}

export interface AssetIdentityMeta {
  hyperliquidCoin: string;
  hyperliquidPriceScale: number;
}

export interface BuildCarryMatrixInput {
  nowMs?: number;
  /** CoinGecko Solana on-chain spot mid prices per asset. */
  spotMidPrices?: Partial<Record<AssetSymbol, MidPriceSnapshot | number | null>>;
  /** CoinGecko exchange derivatives tickers keyed by asset -> venue. */
  cgDerivatives?: Partial<
    Record<
      AssetSymbol,
      Partial<Record<'hyperliquid' | 'binance' | 'pacifica', CoinGeckoDerivativeVenueSnapshot | null>>
    >
  >;
  /** CoinGecko `/coins/megafilter` Solana token metrics keyed by asset. */
  cgMegafilter?: Partial<
    Record<
      AssetSymbol,
      {
        marketCapUsd: number | null;
        priceChange24hPct: number | null;
      } | null
    >
  >;
  /** CoinGecko `/derivatives/underlyings` metrics keyed by asset. */
  cgUnderlyings?: Partial<Record<AssetSymbol, CoinGeckoUnderlyingAssetSnapshot | null>>;
  /** Cached CoinGecko on-chain spot safety gate snapshots keyed by asset. */
  spotSafetyByAsset?: Partial<Record<AssetSymbol, SpotSafetySnapshot | null>>;
  /** Hyperliquid venue metadata (`marginTiers`) keyed by asset (from `hl:meta`). */
  hlMeta?: Partial<Record<AssetSymbol, HyperliquidAssetMetaSnapshot | null>>;
  /** Hyperliquid live `assetCtxs` keyed by asset (from `hl:ctx`). */
  hlAssetCtxs?: Partial<Record<AssetSymbol, HyperliquidAssetCtxSnapshot | null>>;
  /** Hyperliquid `predictedFundings` keyed by asset -> venue (using live `fundingIntervalHours`). */
  hlPredictedFundings?: Partial<
    Record<AssetSymbol, Partial<Record<VenueId, NormalizedFunding | null>>>
  >;
  /**
   * Live Hyperliquid L2 order-book average one-way slippage rates (decimal fraction)
   * keyed by asset -> sizeUsd. `null` or omitted triggers `assumption_2bps` fallback
   * ONLY when `hlL2InsufficientDepth` is not set for that tier.
   */
  hlL2SlippageRates?: Partial<
    Record<AssetSymbol, Partial<Record<StandardSizeUsd, number | null>>>
  >;
  /** True when live Hyperliquid L2 orderbook could not fill `sizeUsd` notional. */
  hlL2InsufficientDepth?: Partial<
    Record<AssetSymbol, Partial<Record<StandardSizeUsd, boolean>>>
  >;
  /** Conservative upward-bounded one-way slippage floor for insufficient-depth tiers. */
  hlL2ConservativeSlippageRates?: Partial<
    Record<AssetSymbol, Partial<Record<StandardSizeUsd, number | null>>>
  >;
  /** Total available Hyperliquid L2 orderbook USD depth (`min(bidDepth, askDepth)`). */
  hlBookDepthUsd?: Partial<Record<AssetSymbol, number | null>>;
  /** Optional CoinGecko on-chain spot safety gate failures keyed by asset. */
  spotRiskReasonsByAsset?: Partial<Record<AssetSymbol, readonly string[]>>;
  /** Real Jupiter Swap V2 quotes keyed by asset -> sizeUsd -> { buy, sell }. */
  jupiterQuotes?: Partial<
    Record<AssetSymbol, Partial<Record<StandardSizeUsd, QuotePairInput | null>>>
  >;
  /** Turso 7-day trailing Hyperliquid funding history per asset. */
  trailing7dFundingHistory?: Partial<Record<AssetSymbol, ReadonlyArray<FundingSnapshotRow>>>;
  /** Optional per-venue Turso 7-day trailing funding history. */
  trailing7dFundingHistoryByVenue?: Partial<
    Record<AssetSymbol, Partial<Record<VenueId, ReadonlyArray<FundingSnapshotRow>>>>
  >;
  /**
   * Optional precomputed per-venue 7-day trailing funding averages (cached hourly in Redis
   * at `funding:7d:{asset}`). When provided for a venue, avoids re-scanning raw Turso rows
   * on every 60-second matrix build.
   */
  trailing7dAveragesByVenue?: Partial<
    Record<AssetSymbol, Partial<Record<VenueId, CachedTrailing7dVenueSummary | null>>>
  >;
  /** Cached 30-day empirical funding percentiles (`pct:{asset}`). */
  percentiles30d?: Partial<Record<AssetSymbol, CachedPercentileSnapshot | number | null>>;
  /** Optional explicit upstream snapshot timestamps. */
  sourceTimestamps?: {
    coingecko?: number | null;
    hyperliquid?: number | null;
    jupiter?: number | null;
    percentile?: number | null;
  };
  /** Optional asset identity registry metadata (HL coin & price scale). */
  assetMetaBySymbol?: Partial<Record<AssetSymbol, AssetIdentityMeta>>;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? normalizeZero(value) : null;
}

function positiveFiniteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? normalizeZero(value)
    : null;
}

function nonNegativeFiniteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? normalizeZero(value)
    : null;
}

function validTsOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function maxTimestamp(values: ReadonlyArray<number | null | undefined>): number | null {
  let latest: number | null = null;
  for (const val of values) {
    const ts = validTsOrNull(val);
    if (ts !== null && (latest === null || ts > latest)) {
      latest = ts;
    }
  }
  return latest;
}

function extractSpotMidPrice(
  entry: MidPriceSnapshot | number | null | undefined,
): { priceUsd: number | null; updatedAt: number | null } {
  if (entry === null || entry === undefined) {
    return { priceUsd: null, updatedAt: null };
  }
  if (typeof entry === 'number') {
    return { priceUsd: positiveFiniteOrNull(entry), updatedAt: null };
  }
  return {
    priceUsd: positiveFiniteOrNull(entry.priceUsd),
    updatedAt: validTsOrNull(entry.updatedAt),
  };
}

function extractPercentile(
  entry: CachedPercentileSnapshot | number | null | undefined,
): { percentile: number | null; updatedAt: number | null } {
  if (entry === null || entry === undefined) {
    return { percentile: null, updatedAt: null };
  }
  if (typeof entry === 'number') {
    const val = finiteOrNull(entry);
    return {
      percentile: val !== null && val >= 0 && val <= 100 ? val : null,
      updatedAt: null,
    };
  }
  const val = finiteOrNull(entry.percentile);
  return {
    percentile: val !== null && val >= 0 && val <= 100 ? val : null,
    updatedAt: validTsOrNull(entry.updatedAt ?? entry.windowToTs),
  };
}

function isValidNormalizedFunding(value: NormalizedFunding | null | undefined): value is NormalizedFunding {
  if (!value) {
    return false;
  }
  return (
    Number.isFinite(value.rawRatePerPeriod) &&
    Number.isFinite(value.intervalHours) &&
    value.intervalHours > 0 &&
    Number.isFinite(value.hourlyRate) &&
    Number.isFinite(value.dailyRate) &&
    Number.isFinite(value.apr) &&
    Number.isFinite(value.ts) &&
    value.ts > 0
  );
}

function isValidQuoteRow(value: QuoteSnapshotRow | null | undefined): value is QuoteSnapshotRow {
  if (!value) {
    return false;
  }
  return (
    typeof value.inAmount === 'string' &&
    value.inAmount.length > 0 &&
    typeof value.outAmount === 'string' &&
    value.outAmount.length > 0 &&
    Number.isFinite(value.midPrice) &&
    value.midPrice > 0 &&
    Number.isFinite(value.costBps) &&
    Number.isFinite(value.ts) &&
    value.ts > 0
  );
}

function resolveTrailing7dSummary(
  precomputed: CachedTrailing7dVenueSummary | null | undefined,
  historyRows: ReadonlyArray<FundingSnapshotRow>,
  nowMs: number,
): { averageHourlyRate: number | null; averageApr: number | null; count: number } {
  if (precomputed !== undefined && precomputed !== null) {
    const rawCount =
      typeof precomputed.sampleCount === 'number' &&
      Number.isFinite(precomputed.sampleCount) &&
      precomputed.sampleCount > 0
        ? Math.floor(precomputed.sampleCount)
        : 0;
    const averageHourlyRate =
      rawCount > 0 ? finiteOrNull(precomputed.averageHourlyRate) : null;
    if (averageHourlyRate === null) {
      return { averageHourlyRate: null, averageApr: null, count: 0 };
    }
    const averageApr =
      finiteOrNull(precomputed.averageApr) ?? computeFundingApr(averageHourlyRate);
    return {
      averageHourlyRate,
      averageApr,
      count: rawCount,
    };
  }

  const computed = computeTrailingAverageHourlyRate(
    historyRows,
    DEFAULT_TRAILING_WINDOW_HOURS,
    nowMs,
  );
  return {
    averageHourlyRate: computed.averageHourlyRate,
    averageApr: computed.averageApr,
    count: computed.count,
  };
}

function sanitizeMarginTiers(rawTiers: ReadonlyArray<MarginTier> | null | undefined): MarginTier[] {
  if (!rawTiers || rawTiers.length === 0) {
    return [];
  }
  const valid: MarginTier[] = [];
  for (const tier of rawTiers) {
    if (
      Number.isFinite(tier.lowerBoundUsd) &&
      tier.lowerBoundUsd >= 0 &&
      Number.isFinite(tier.maxLeverage) &&
      tier.maxLeverage > 0 &&
      Number.isFinite(tier.maintenanceMarginRate) &&
      tier.maintenanceMarginRate > 0 &&
      tier.maintenanceMarginRate < 1
    ) {
      valid.push({
        lowerBoundUsd: tier.lowerBoundUsd,
        maxLeverage: tier.maxLeverage,
        maintenanceMarginRate: tier.maintenanceMarginRate,
        ...(tier.maintenanceDeductionUsd !== undefined
          ? { maintenanceDeductionUsd: tier.maintenanceDeductionUsd }
          : {}),
      });
    }
  }
  return valid;
}

function resolveQuotePairImpliedMid(params: {
  symbol: AssetSymbol;
  sizeUsd: StandardSizeUsd;
  buy: QuoteSnapshotRow | null;
  sell: QuoteSnapshotRow | null;
  spotMidPrice: number | null;
}): {
  roundTripCostBps: number | null;
  roundTripCostUsd: number | null;
  buyLegCostBps: number | null;
  sellLegCostBps: number | null;
  jupiterImpliedMid: number | null;
  oracleDivergenceBps: number | null;
} {
  const { symbol, sizeUsd, buy, sell, spotMidPrice } = params;
  if (buy === null || sell === null) {
    return {
      roundTripCostBps: null,
      roundTripCostUsd: null,
      buyLegCostBps: null,
      sellLegCostBps: null,
      jupiterImpliedMid: null,
      oracleDivergenceBps: null,
    };
  }

  const tokenDecimals = ASSET_REGISTRY[symbol]?.decimals;
  if (typeof tokenDecimals === 'number') {
    const buyInUsdc = Number(buy.inAmount) / 10 ** USDC_DECIMALS;
    const buyOutTokens = Number(buy.outAmount) / 10 ** tokenDecimals;
    const sellInTokens = Number(sell.inAmount) / 10 ** tokenDecimals;
    const sellOutUsdc = Number(sell.outAmount) / 10 ** USDC_DECIMALS;

    if (
      Number.isFinite(buyInUsdc) &&
      buyInUsdc > 0 &&
      Number.isFinite(buyOutTokens) &&
      buyOutTokens > 0 &&
      Number.isFinite(sellInTokens) &&
      sellInTokens > 0 &&
      Number.isFinite(sellOutUsdc) &&
      sellOutUsdc > 0 &&
      Math.abs(buyInUsdc - sizeUsd) / sizeUsd < 0.05
    ) {
      const effectiveBuyPrice = buyInUsdc / buyOutTokens;
      const effectiveSellPrice = sellOutUsdc / sellInTokens;
      const jupMid = (effectiveBuyPrice + effectiveSellPrice) / 2;
      const refMid = spotMidPrice ?? buy.midPrice;
      const spreadRatio = jupMid > 0 ? Math.abs(effectiveBuyPrice - effectiveSellPrice) / jupMid : 1;
      const midDivergenceRatio = refMid > 0 ? Math.abs(jupMid - refMid) / refMid : 1;

      if (spreadRatio < 0.25 && midDivergenceRatio < 0.25) {
        const pair = computeJupiterImpliedMidPair({
          notionalUsd: sizeUsd,
          buyInUsdc,
          buyOutTokens,
          sellInTokens,
          sellOutUsdc,
          coingeckoMidPrice: spotMidPrice ?? buy.midPrice,
        });
        return {
          roundTripCostBps: pair.roundTripCostBps,
          roundTripCostUsd: pair.roundTripCostUsd,
          buyLegCostBps: pair.buyCostBps,
          sellLegCostBps: pair.sellCostBps,
          jupiterImpliedMid: pair.jupiterImpliedMid,
          oracleDivergenceBps: pair.oracleDivergenceBps,
        };
      }
    }
  }

  // Fallback for quote rows without matching atomic decimal amounts (e.g. legacy snapshots)
  const roundTripCostBps = normalizeZero(buy.costBps + sell.costBps);
  const roundTripCostUsd = computeSpotRoundTripFromBps(sizeUsd, roundTripCostBps);
  let buyLegCostBps: number;
  let sellLegCostBps: number;
  if (buy.costBps >= 0 && sell.costBps >= 0) {
    buyLegCostBps = normalizeZero(buy.costBps);
    sellLegCostBps = normalizeZero(sell.costBps);
  } else {
    const halfSpread = normalizeZero(Math.max(0, roundTripCostBps) / 2);
    buyLegCostBps = halfSpread;
    sellLegCostBps = halfSpread;
  }

  return {
    roundTripCostBps,
    roundTripCostUsd,
    buyLegCostBps,
    sellLegCostBps,
    jupiterImpliedMid: null,
    oracleDivergenceBps: null,
  };
}

/**
 * Pure, deterministic Carry Matrix builder.
 * Combines real cached upstream snapshots (CoinGecko, Hyperliquid, Jupiter, Turso 7d history,
 * and 30d funding percentiles) into a complete `MatrixSnapshotPayload`.
 *
 * ZERO fabricated numbers: missing upstream fields or quotes remain `null` and propagate
 * cleanly through friction, carry, stress, and deterministic BasisDesk verdicts.
 */
export function buildCarryMatrixPayload(input: BuildCarryMatrixInput): MatrixSnapshotPayload {
  const nowMs = validTsOrNull(input.nowMs) ?? Date.now();

  const assets: Partial<Record<AssetSymbol, MatrixAssetSnapshot>> = {};
  const quotes: Partial<
    Record<AssetSymbol, Partial<Record<StandardSizeUsd, MatrixQuotePairSnapshot>>>
  > = {};
  const venues: Partial<Record<AssetSymbol, Partial<Record<VenueId, MatrixVenueSnapshot>>>> = {};
  const verdicts: Partial<
    Record<
      AssetSymbol,
      Partial<Record<StandardSizeUsd, Partial<Record<LeverageTier, MatrixVerdictSnapshot>>>>
    >
  > = {};

  const derivedCgTimestamps: Array<number | null> = [validTsOrNull(input.sourceTimestamps?.coingecko)];
  const derivedHlTimestamps: Array<number | null> = [
    validTsOrNull(input.sourceTimestamps?.hyperliquid),
  ];
  const derivedJupTimestamps: Array<number | null> = [validTsOrNull(input.sourceTimestamps?.jupiter)];
  const derivedPctTimestamps: Array<number | null> = [
    validTsOrNull(input.sourceTimestamps?.percentile),
  ];

  for (const symbol of ASSETS) {
    const { priceUsd: spotMidPrice, updatedAt: spotMidTs } = extractSpotMidPrice(
      input.spotMidPrices?.[symbol],
    );
    derivedCgTimestamps.push(spotMidTs);

    const hlCtx = input.hlAssetCtxs?.[symbol] ?? null;
    const hlMetaAsset = input.hlMeta?.[symbol] ?? null;
    const identityMeta = input.assetMetaBySymbol?.[symbol];
    const cgUnderlying = input.cgUnderlyings?.[symbol] ?? null;
    const cgHl = input.cgDerivatives?.[symbol]?.hyperliquid ?? null;
    const cgBin = input.cgDerivatives?.[symbol]?.binance ?? null;
    const cgPacifica = input.cgDerivatives?.[symbol]?.pacifica ?? null;

    const hlCtxTs = validTsOrNull(hlCtx?.updatedAt);
    derivedHlTimestamps.push(hlCtxTs);

    const perpMarkPrice = positiveFiniteOrNull(hlCtx?.markPrice);
    const perpOraclePrice = positiveFiniteOrNull(hlCtx?.oraclePrice);

    const basisBps =
      spotMidPrice !== null && perpMarkPrice !== null
        ? normalizeZero(((perpMarkPrice - spotMidPrice) / spotMidPrice) * BPS_PER_UNIT)
        : null;

    const hlOpenInterestUsd = nonNegativeFiniteOrNull(hlCtx?.openInterestUsd);
    const cgUnderlyingOpenInterestUsd = nonNegativeFiniteOrNull(cgUnderlying?.openInterestUsd);
    const openInterestUsd = hlOpenInterestUsd ?? cgUnderlyingOpenInterestUsd;
    const oiChange1hPct = finiteOrNull(cgUnderlying?.oiChange1hPct);
    const oiChange24hPct = finiteOrNull(cgUnderlying?.oiChange24hPct);

    const { percentile: fundingPercentile30d, updatedAt: pctTs } = extractPercentile(
      input.percentiles30d?.[symbol],
    );
    derivedPctTimestamps.push(pctTs);

    // Margin tiers strictly from live Hyperliquid meta (`hl:meta`) — NEVER hardcoded.
    const marginTiers = sanitizeMarginTiers(hlMetaAsset?.marginTiers);

    // Live L2 orderbook slippage rates per standard size (or insufficient_depth / explicit 2 bps assumption).
    const orderbookSlippageBySize: Record<StandardSizeUsd, number | null> = {
      1000: nonNegativeFiniteOrNull(input.hlL2SlippageRates?.[symbol]?.[1000]),
      10000: nonNegativeFiniteOrNull(input.hlL2SlippageRates?.[symbol]?.[10000]),
      50000: nonNegativeFiniteOrNull(input.hlL2SlippageRates?.[symbol]?.[50000]),
    };
    const insufficientDepthBySize: Record<StandardSizeUsd, boolean> = {
      1000: Boolean(input.hlL2InsufficientDepth?.[symbol]?.[1000]),
      10000: Boolean(input.hlL2InsufficientDepth?.[symbol]?.[10000]),
      50000: Boolean(input.hlL2InsufficientDepth?.[symbol]?.[50000]),
    };
    const conservativeSlippageBySize: Record<StandardSizeUsd, number | null> = {
      1000: nonNegativeFiniteOrNull(input.hlL2ConservativeSlippageRates?.[symbol]?.[1000]),
      10000: nonNegativeFiniteOrNull(input.hlL2ConservativeSlippageRates?.[symbol]?.[10000]),
      50000: nonNegativeFiniteOrNull(input.hlL2ConservativeSlippageRates?.[symbol]?.[50000]),
    };
    const perpBookDepthUsd = nonNegativeFiniteOrNull(input.hlBookDepthUsd?.[symbol]);

    const perpSlippageBpsBySize: Partial<Record<StandardSizeUsd, number>> = {};
    const perpSlippageSourceBySize: Partial<Record<StandardSizeUsd, PerpSlippageSource>> = {};
    for (const sizeUsd of STANDARD_SIZES_USD) {
      const insufficient = insufficientDepthBySize[sizeUsd];
      const rate = orderbookSlippageBySize[sizeUsd];
      if (insufficient) {
        const conservative = Math.max(
          conservativeSlippageBySize[sizeUsd] ?? DEFAULT_PERP_SLIPPAGE,
          DEFAULT_PERP_SLIPPAGE,
        );
        perpSlippageBpsBySize[sizeUsd] = normalizeZero(conservative * BPS_PER_UNIT);
        perpSlippageSourceBySize[sizeUsd] = 'insufficient_depth';
      } else if (rate !== null) {
        perpSlippageBpsBySize[sizeUsd] = normalizeZero(rate * BPS_PER_UNIT);
        perpSlippageSourceBySize[sizeUsd] = 'orderbook';
      } else {
        perpSlippageBpsBySize[sizeUsd] = normalizeZero(DEFAULT_PERP_SLIPPAGE * BPS_PER_UNIT);
        perpSlippageSourceBySize[sizeUsd] = 'assumption_2bps';
      }
    }

    const assetPerpSlippageSource: PerpSlippageSource = STANDARD_SIZES_USD.some(
      (sizeUsd) => insufficientDepthBySize[sizeUsd],
    )
      ? 'insufficient_depth'
      : STANDARD_SIZES_USD.every((sizeUsd) => orderbookSlippageBySize[sizeUsd] !== null)
        ? 'orderbook'
        : 'assumption_2bps';

    // -----------------------------------------------------------------------
    // Venues: Hyperliquid, Binance, Bybit
    // -----------------------------------------------------------------------
    const predictedForAsset = input.hlPredictedFundings?.[symbol];
    const predictedHl = predictedForAsset?.hyperliquid;
    const predictedBin = predictedForAsset?.binance;
    const predictedBybit = predictedForAsset?.bybit;

    if (isValidNormalizedFunding(predictedHl)) {
      derivedHlTimestamps.push(predictedHl.ts);
    }
    if (isValidNormalizedFunding(predictedBin)) {
      derivedHlTimestamps.push(predictedBin.ts);
    }
    if (isValidNormalizedFunding(predictedBybit)) {
      derivedHlTimestamps.push(predictedBybit.ts);
    }

    let hlCurrentFunding: NormalizedFunding | null = null;
    if (isValidNormalizedFunding(predictedHl)) {
      hlCurrentFunding = predictedHl;
    } else {
      const ctxHourly = finiteOrNull(hlCtx?.hourlyFundingRate);
      if (ctxHourly !== null) {
        hlCurrentFunding = normalizeFundingRate({
          venue: 'hyperliquid',
          rawRatePerPeriod: ctxHourly,
          intervalHours: 1,
          ts: hlCtxTs ?? validTsOrNull(input.sourceTimestamps?.hyperliquid) ?? nowMs,
        });
      } else {
        const cgHlRate = finiteOrNull(cgHl?.fundingRateFraction);
        if (cgHlRate !== null) {
          hlCurrentFunding = normalizeFundingRate({
            venue: 'hyperliquid',
            rawRatePerPeriod: cgHlRate,
            intervalHours: 1,
            ts: validTsOrNull(cgHl?.lastTradedAt) ?? validTsOrNull(input.sourceTimestamps?.coingecko) ?? nowMs,
          });
        }
      }
    }

    const binCurrentFunding: NormalizedFunding | null = isValidNormalizedFunding(predictedBin)
      ? predictedBin
      : null;

    const bybitCurrentFunding: NormalizedFunding | null = isValidNormalizedFunding(predictedBybit)
      ? predictedBybit
      : null;

    const pacificaRate = finiteOrNull(cgPacifica?.fundingRateFraction);
    const pacificaCurrentFunding: NormalizedFunding | null =
      pacificaRate !== null
        ? normalizeFundingRate({
            venue: 'pacifica',
            rawRatePerPeriod: pacificaRate,
            intervalHours: 1,
            ts:
              validTsOrNull(cgPacifica?.lastTradedAt) ??
              validTsOrNull(input.sourceTimestamps?.coingecko) ??
              nowMs,
          })
        : null;

    const hlHistoryRows =
      input.trailing7dFundingHistoryByVenue?.[symbol]?.hyperliquid ??
      input.trailing7dFundingHistory?.[symbol] ??
      [];
    const binHistoryRows = input.trailing7dFundingHistoryByVenue?.[symbol]?.binance ?? [];
    const bybitHistoryRows = input.trailing7dFundingHistoryByVenue?.[symbol]?.bybit ?? [];
    const pacificaHistoryRows = input.trailing7dFundingHistoryByVenue?.[symbol]?.pacifica ?? [];

    const precomputedVenues = input.trailing7dAveragesByVenue?.[symbol];
    const hlTrailing7d = resolveTrailing7dSummary(
      precomputedVenues?.hyperliquid,
      hlHistoryRows,
      nowMs,
    );
    const binTrailing7d = resolveTrailing7dSummary(
      precomputedVenues?.binance,
      binHistoryRows,
      nowMs,
    );
    const bybitTrailing7d = resolveTrailing7dSummary(
      precomputedVenues?.bybit,
      bybitHistoryRows,
      nowMs,
    );
    const pacificaTrailing7d = resolveTrailing7dSummary(
      precomputedVenues?.pacifica,
      pacificaHistoryRows,
      nowMs,
    );

    const hlVenueSnapshot: MatrixVenueSnapshot = {
      venue: 'hyperliquid',
      current: hlCurrentFunding,
      trailing7dHourlyRate: hlTrailing7d.averageHourlyRate,
      trailing7dApr: hlTrailing7d.averageApr,
      trailing7dSampleCount: hlTrailing7d.count,
      openInterestUsd: hlOpenInterestUsd ?? nonNegativeFiniteOrNull(cgHl?.openInterestUsd),
      oiChange24hPct,
      fundingPercentile30d,
      markPrice: perpMarkPrice ?? positiveFiniteOrNull(cgHl?.lastPrice),
      oraclePrice: perpOraclePrice ?? positiveFiniteOrNull(cgHl?.indexPrice),
    };

    const binVenueSnapshot: MatrixVenueSnapshot = {
      venue: 'binance',
      current: binCurrentFunding,
      trailing7dHourlyRate: binTrailing7d.averageHourlyRate,
      trailing7dApr: binTrailing7d.averageApr,
      trailing7dSampleCount: binTrailing7d.count,
      openInterestUsd: nonNegativeFiniteOrNull(cgBin?.openInterestUsd),
      oiChange24hPct: null,
      fundingPercentile30d: null,
      markPrice: positiveFiniteOrNull(cgBin?.lastPrice),
      oraclePrice: positiveFiniteOrNull(cgBin?.indexPrice),
    };

    const bybitVenueSnapshot: MatrixVenueSnapshot = {
      venue: 'bybit',
      current: bybitCurrentFunding,
      trailing7dHourlyRate: bybitTrailing7d.averageHourlyRate,
      trailing7dApr: bybitTrailing7d.averageApr,
      trailing7dSampleCount: bybitTrailing7d.count,
      openInterestUsd: null,
      oiChange24hPct: null,
      fundingPercentile30d: null,
      markPrice: null,
      oraclePrice: null,
    };

    const pacificaVenueSnapshot: MatrixVenueSnapshot | null =
      pacificaCurrentFunding !== null || cgPacifica !== null || pacificaTrailing7d.count > 0
        ? {
            venue: 'pacifica',
            current: pacificaCurrentFunding,
            trailing7dHourlyRate: pacificaTrailing7d.averageHourlyRate,
            trailing7dApr: pacificaTrailing7d.averageApr,
            trailing7dSampleCount: pacificaTrailing7d.count,
            openInterestUsd: nonNegativeFiniteOrNull(cgPacifica?.openInterestUsd),
            oiChange24hPct: null,
            fundingPercentile30d: null,
            markPrice: positiveFiniteOrNull(cgPacifica?.lastPrice),
            oraclePrice: positiveFiniteOrNull(cgPacifica?.indexPrice),
          }
        : null;

    venues[symbol] = {
      hyperliquid: hlVenueSnapshot,
      binance: binVenueSnapshot,
      bybit: bybitVenueSnapshot,
      ...(pacificaVenueSnapshot !== null ? { pacifica: pacificaVenueSnapshot } : {}),
    };

    // -----------------------------------------------------------------------
    // Asset Snapshot
    // -----------------------------------------------------------------------
    const hyperliquidCoin =
      hlMetaAsset?.hyperliquidCoin ?? hlCtx?.coin ?? identityMeta?.hyperliquidCoin;
    const hyperliquidPriceScale =
      hlMetaAsset?.hyperliquidPriceScale ??
      hlCtx?.priceScale ??
      identityMeta?.hyperliquidPriceScale;

    const assetUpdatedAt =
      maxTimestamp([
        hlCtxTs,
        spotMidTs,
        hlCurrentFunding?.ts ?? null,
        validTsOrNull(input.sourceTimestamps?.hyperliquid),
        validTsOrNull(input.sourceTimestamps?.coingecko),
      ]) ?? nowMs;

    assets[symbol] = {
      symbol,
      spotMidPrice,
      perpMarkPrice,
      perpOraclePrice,
      basisBps,
      openInterestUsd,
      oiChange1hPct,
      oiChange24hPct,
      fundingPercentile30d,
      marginTiers,
      perpSlippageBpsBySize,
      perpSlippageSourceBySize,
      perpSlippageSource: assetPerpSlippageSource,
      ...(perpBookDepthUsd !== null ? { perpBookDepthUsd } : {}),
      ...(hyperliquidCoin !== undefined ? { hyperliquidCoin } : {}),
      ...(hyperliquidPriceScale !== undefined ? { hyperliquidPriceScale } : {}),
      updatedAt: assetUpdatedAt,
    };

    // -----------------------------------------------------------------------
    // Quotes ($1k, $10k, $50k) & Verdicts (3 sizes x 3 leverages)
    // -----------------------------------------------------------------------
    const assetQuotes: Partial<Record<StandardSizeUsd, MatrixQuotePairSnapshot>> = {};
    const assetVerdicts: Partial<
      Record<StandardSizeUsd, Partial<Record<LeverageTier, MatrixVerdictSnapshot>>>
    > = {};

    const trailing7dAvgHourlyRate = hlVenueSnapshot.trailing7dHourlyRate;
    const trailing7dFundingApr = hlVenueSnapshot.trailing7dApr;
    const currentHourlyRate = hlVenueSnapshot.current?.hourlyRate ?? null;
    const currentFundingApr = hlVenueSnapshot.current?.apr ?? null;

    const safetySnap = input.spotSafetyByAsset?.[symbol] ?? null;
    const spotRiskReasons =
      input.spotRiskReasonsByAsset?.[symbol] ??
      (safetySnap && !safetySnap.passed ? safetySnap.riskReasons : undefined);

    for (const sizeUsd of STANDARD_SIZES_USD) {
      const pairInput = input.jupiterQuotes?.[symbol]?.[sizeUsd];
      const buy = isValidQuoteRow(pairInput?.buy) ? pairInput.buy : null;
      const sell = isValidQuoteRow(pairInput?.sell) ? pairInput.sell : null;

      const resolvedPair = resolveQuotePairImpliedMid({
        symbol,
        sizeUsd,
        buy,
        sell,
        spotMidPrice,
      });
      const {
        roundTripCostBps,
        roundTripCostUsd,
        buyLegCostBps,
        sellLegCostBps,
        jupiterImpliedMid,
        oracleDivergenceBps,
      } = resolvedPair;
      const pairUpdatedAt =
        buy !== null && sell !== null
          ? Math.max(buy.ts, sell.ts)
          : (buy?.ts ?? sell?.ts ?? null);

      derivedJupTimestamps.push(pairUpdatedAt);

      assetQuotes[sizeUsd] = {
        sizeUsd,
        buy,
        sell,
        roundTripCostBps,
        roundTripCostUsd,
        ...(buyLegCostBps !== null ? { buyLegCostBps } : {}),
        ...(sellLegCostBps !== null ? { sellLegCostBps } : {}),
        ...(jupiterImpliedMid !== null ? { jupiterImpliedMid } : {}),
        ...(oracleDivergenceBps !== null ? { oracleDivergenceBps } : {}),
        updatedAt: pairUpdatedAt,
      };

      let maintenanceMarginRate: number | null = null;
      if (marginTiers.length > 0) {
        try {
          maintenanceMarginRate = resolveMaintenanceMarginRate(sizeUsd, marginTiers);
        } catch {
          maintenanceMarginRate = null;
        }
      }

      const insufficientDepth = insufficientDepthBySize[sizeUsd];
      const orderBookSlippageRate = insufficientDepth
        ? conservativeSlippageBySize[sizeUsd]
        : orderbookSlippageBySize[sizeUsd];
      const friction =
        roundTripCostUsd !== null
          ? computeTotalFriction({
              notionalUsd: sizeUsd,
              spotCostUsd: roundTripCostUsd,
              orderBookSlippageRate,
              insufficientDepth,
            })
          : null;

      const sizeVerdicts: Partial<Record<LeverageTier, MatrixVerdictSnapshot>> = {};

      for (const leverage of STANDARD_LEVERAGES) {
        const capitalRequiredUsd = computeCapitalRequiredUsd(sizeUsd, leverage);
        const liquidationRisePct =
          maintenanceMarginRate !== null
            ? normalizeZero(
                computeShortLiquidationPriceRiseFraction(leverage, maintenanceMarginRate) * 100,
              )
            : null;

        if (friction !== null) {
          const carry = computeCarryAnalysis({
            notionalUsd: sizeUsd,
            leverage,
            totalFrictionUsd: friction.totalFrictionUsd,
            trailing7dAvgHourlyRate,
            currentHourlyRate,
          });

          const primary = carry.trailing7d;
          const breakevenDays = primary?.breakevenDays ?? null;
          const verdict = evaluateCarryVerdict({
            trailing7dAvgHourlyRate,
            breakevenDays,
            fundingPercentile30d,
            oiChange24hPct,
            currentHourlyRate,
            insufficientPerpDepth: insufficientDepth,
            availablePerpDepthUsd: perpBookDepthUsd,
            notionalUsd: sizeUsd,
            spotRiskReasons,
          });

          sizeVerdicts[leverage] = {
            sizeUsd,
            leverage,
            label: verdict.label,
            ruleFired: verdict.ruleFired,
            breakevenDays,
            net30dUsd: primary?.netCarryUsd ?? null,
            annualizedRoc: primary?.annualizedRoc ?? null,
            dailyFundingUsd: primary?.dailyFundingUsd ?? null,
            totalFrictionUsd: friction.totalFrictionUsd,
            liquidationRisePct,
            capitalRequiredUsd,
            return30d: primary?.returnOnCapital ?? null,
            spotCostUsd: friction.spotCostUsd,
            perpFeeUsd: friction.perpFeeUsd,
            perpSlippageUsd: friction.perpSlippageUsd,
            perpSlippageSource: friction.perpSlippageSource,
            currentFundingApr,
            trailing7dFundingApr,
            computedBy: verdict.computedBy,
            disclaimer: verdict.disclaimer,
          };
        } else {
          // Missing buy or sell Jupiter quote: NEVER fabricate friction, breakeven, or net yield.
          const dailyFundingUsd =
            trailing7dAvgHourlyRate !== null
              ? computeDailyFundingUsd(sizeUsd, trailing7dAvgHourlyRate)
              : null;

          const verdict = evaluateCarryVerdict({
            trailing7dAvgHourlyRate,
            breakevenDays: null,
            fundingPercentile30d,
            oiChange24hPct,
            currentHourlyRate,
            insufficientPerpDepth: insufficientDepth,
            availablePerpDepthUsd: perpBookDepthUsd,
            notionalUsd: sizeUsd,
            spotRiskReasons,
          });

          const ruleFired =
            verdict.label === 'HIGH FRICTION'
              ? 'Spot quote unavailable (cannot compute friction or breakeven)'
              : verdict.ruleFired;

          sizeVerdicts[leverage] = {
            sizeUsd,
            leverage,
            label: verdict.label,
            ruleFired,
            breakevenDays: null,
            net30dUsd: null,
            annualizedRoc: null,
            dailyFundingUsd,
            totalFrictionUsd: null,
            liquidationRisePct,
            capitalRequiredUsd,
            return30d: null,
            spotCostUsd: null,
            perpFeeUsd: null,
            perpSlippageUsd: null,
            perpSlippageSource: insufficientDepth
              ? 'insufficient_depth'
              : orderbookSlippageBySize[sizeUsd] !== null
                ? 'orderbook'
                : 'assumption_2bps',
            currentFundingApr,
            trailing7dFundingApr,
            computedBy: verdict.computedBy,
            disclaimer: verdict.disclaimer,
          };
        }
      }

      assetVerdicts[sizeUsd] = sizeVerdicts;
    }

    quotes[symbol] = assetQuotes;
    verdicts[symbol] = assetVerdicts;
  }

  // -------------------------------------------------------------------------
  // Tier-1 + Tier-2 Full Long-Tail Solana Perp Scanner (all 27 verified assets)
  // -------------------------------------------------------------------------
  const spotSafetyByAsset: Partial<Record<AssetSymbol, SpotSafetySnapshot>> = {};
  if (input.spotSafetyByAsset) {
    for (const sym of ALL_TRACKED_ASSETS) {
      const snap = input.spotSafetyByAsset[sym];
      if (snap) {
        spotSafetyByAsset[sym] = snap;
      }
    }
  }

  const deepSet = new Set<AssetSymbol>(ASSETS);
  const longTailScanner: LongTailScannerEntry[] = [];
  for (const sym of ALL_TRACKED_ASSETS) {
    const cfg = ASSET_REGISTRY[sym];
    const { priceUsd: spotMid } = extractSpotMidPrice(input.spotMidPrices?.[sym]);
    const hlCtx = input.hlAssetCtxs?.[sym] ?? null;
    const cgUnd = input.cgUnderlyings?.[sym] ?? null;
    const cgMega = input.cgMegafilter?.[sym] ?? null;
    const hlPred = input.hlPredictedFundings?.[sym]?.hyperliquid ?? null;
    const safety = spotSafetyByAsset[sym] ?? null;
    const deepAsset = assets[sym] ?? null;
    const deepHlVenue = venues[sym]?.hyperliquid ?? null;
    const deepVerdict10k2x = verdicts[sym]?.[10000]?.[2] ?? null;

    const markPrice = positiveFiniteOrNull(hlCtx?.markPrice) ?? deepAsset?.perpMarkPrice ?? null;
    const resolvedSpot = spotMid ?? deepAsset?.spotMidPrice ?? null;
    const basisBps =
      resolvedSpot !== null && markPrice !== null
        ? normalizeZero(((markPrice - resolvedSpot) / resolvedSpot) * BPS_PER_UNIT)
        : (deepAsset?.basisBps ?? null);

    const liveHourly = isValidNormalizedFunding(hlPred)
      ? hlPred.hourlyRate
      : finiteOrNull(hlCtx?.hourlyFundingRate);
    const liveFundingApr =
      deepHlVenue?.current?.apr ??
      (liveHourly !== null ? computeFundingApr(liveHourly) : null);
    const trailing7dFundingApr = deepHlVenue?.trailing7dApr ?? null;
    const openInterestUsd =
      nonNegativeFiniteOrNull(hlCtx?.openInterestUsd) ??
      deepAsset?.openInterestUsd ??
      nonNegativeFiniteOrNull(cgUnd?.openInterestUsd);
    const dayNotionalVolumeUsd = nonNegativeFiniteOrNull(hlCtx?.dayNotionalVolumeUsd);
    const oiChange24hPct = finiteOrNull(cgUnd?.oiChange24hPct) ?? deepAsset?.oiChange24hPct ?? null;

    // Only emit entries that have at least one live market field (zero fabricated rows)
    if (resolvedSpot === null && markPrice === null && liveFundingApr === null) {
      continue;
    }

    longTailScanner.push({
      symbol: sym,
      name: cfg.name,
      tier: cfg.tier,
      solanaMint: cfg.solanaMint,
      hyperliquidCoin: cfg.hyperliquidCoin,
      hyperliquidPriceScale: cfg.hyperliquidPriceScale,
      spotMidPrice: resolvedSpot,
      perpMarkPrice: markPrice,
      basisBps,
      liveFundingApr,
      trailing7dFundingApr,
      openInterestUsd,
      dayNotionalVolumeUsd,
      oiChange24hPct,
      marketCapUsd: finiteOrNull(cgMega?.marketCapUsd),
      priceChange24hPct: finiteOrNull(cgMega?.priceChange24hPct),
      hasDeepQuotes: deepSet.has(sym),
      verdictLabel: deepVerdict10k2x?.label ?? null,
      gtScore: safety?.gtScore ?? null,
      spotRiskFlagged: safety ? !safety.passed : false,
    });
  }

  // Sort scanner: positive live funding first (by OI desc), then negative/neutral by OI desc
  longTailScanner.sort((a, b) => {
    const aPos = (a.liveFundingApr ?? -Infinity) > 0 ? 1 : 0;
    const bPos = (b.liveFundingApr ?? -Infinity) > 0 ? 1 : 0;
    if (aPos !== bPos) return bPos - aPos;
    const aApr = a.liveFundingApr ?? -Infinity;
    const bApr = b.liveFundingApr ?? -Infinity;
    if (Math.abs(aApr - bApr) > 0.005) return bApr - aApr;
    return (b.openInterestUsd ?? 0) - (a.openInterestUsd ?? 0);
  });

  return {
    updatedAt: nowMs,
    stale: false,
    dataSource: 'redis',
    sourceTimestamps: {
      coingecko: maxTimestamp(derivedCgTimestamps),
      hyperliquid: maxTimestamp(derivedHlTimestamps),
      jupiter: maxTimestamp(derivedJupTimestamps),
      percentile: maxTimestamp(derivedPctTimestamps),
    },
    assets,
    quotes,
    venues,
    verdicts,
    ...(longTailScanner.length > 0 ? { longTailScanner } : {}),
    ...(Object.keys(spotSafetyByAsset).length > 0 ? { spotSafetyByAsset } : {}),
  };
}
