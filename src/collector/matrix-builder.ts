import {
  BPS_PER_UNIT,
  computeCapitalRequiredUsd,
  computeCarryAnalysis,
  computeDailyFundingUsd,
  computeFundingApr,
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
  ASSETS,
  STANDARD_LEVERAGES,
  STANDARD_SIZES_USD,
  type AssetSymbol,
  type FundingSnapshotRow,
  type LeverageTier,
  type MarginTier,
  type MatrixAssetSnapshot,
  type MatrixQuotePairSnapshot,
  type MatrixSnapshotPayload,
  type MatrixVenueSnapshot,
  type MatrixVerdictSnapshot,
  type NormalizedFunding,
  type QuoteSnapshotRow,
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
      Partial<Record<'hyperliquid' | 'binance', CoinGeckoDerivativeVenueSnapshot | null>>
    >
  >;
  /** CoinGecko `/derivatives/underlyings` metrics keyed by asset. */
  cgUnderlyings?: Partial<Record<AssetSymbol, CoinGeckoUnderlyingAssetSnapshot | null>>;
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
   * keyed by asset -> sizeUsd. `null` or omitted triggers `assumption_2bps` fallback.
   */
  hlL2SlippageRates?: Partial<
    Record<AssetSymbol, Partial<Record<StandardSizeUsd, number | null>>>
  >;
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

    // Live L2 orderbook slippage rates per standard size (or explicit 2 bps assumption).
    const orderbookSlippageBySize: Record<StandardSizeUsd, number | null> = {
      1000: nonNegativeFiniteOrNull(input.hlL2SlippageRates?.[symbol]?.[1000]),
      10000: nonNegativeFiniteOrNull(input.hlL2SlippageRates?.[symbol]?.[10000]),
      50000: nonNegativeFiniteOrNull(input.hlL2SlippageRates?.[symbol]?.[50000]),
    };

    const perpSlippageBpsBySize: Partial<Record<StandardSizeUsd, number>> = {};
    const perpSlippageSourceBySize: Partial<Record<StandardSizeUsd, PerpSlippageSource>> = {};
    for (const sizeUsd of STANDARD_SIZES_USD) {
      const rate = orderbookSlippageBySize[sizeUsd];
      perpSlippageBpsBySize[sizeUsd] = normalizeZero(
        (rate ?? DEFAULT_PERP_SLIPPAGE) * BPS_PER_UNIT,
      );
      perpSlippageSourceBySize[sizeUsd] = rate !== null ? 'orderbook' : 'assumption_2bps';
    }

    const assetPerpSlippageSource: PerpSlippageSource = STANDARD_SIZES_USD.every(
      (sizeUsd) => orderbookSlippageBySize[sizeUsd] !== null,
    )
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

    const hlHistoryRows =
      input.trailing7dFundingHistoryByVenue?.[symbol]?.hyperliquid ??
      input.trailing7dFundingHistory?.[symbol] ??
      [];
    const binHistoryRows = input.trailing7dFundingHistoryByVenue?.[symbol]?.binance ?? [];
    const bybitHistoryRows = input.trailing7dFundingHistoryByVenue?.[symbol]?.bybit ?? [];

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

    venues[symbol] = {
      hyperliquid: hlVenueSnapshot,
      binance: binVenueSnapshot,
      bybit: bybitVenueSnapshot,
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

    for (const sizeUsd of STANDARD_SIZES_USD) {
      const pairInput = input.jupiterQuotes?.[symbol]?.[sizeUsd];
      const buy = isValidQuoteRow(pairInput?.buy) ? pairInput.buy : null;
      const sell = isValidQuoteRow(pairInput?.sell) ? pairInput.sell : null;

      const roundTripCostBps =
        buy !== null && sell !== null ? normalizeZero(buy.costBps + sell.costBps) : null;
      const roundTripCostUsd =
        roundTripCostBps !== null ? computeSpotRoundTripFromBps(sizeUsd, roundTripCostBps) : null;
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

      const orderBookSlippageRate = orderbookSlippageBySize[sizeUsd];
      const friction =
        roundTripCostUsd !== null
          ? computeTotalFriction({
              notionalUsd: sizeUsd,
              spotCostUsd: roundTripCostUsd,
              orderBookSlippageRate,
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
            perpSlippageSource: orderBookSlippageRate !== null ? 'orderbook' : 'assumption_2bps',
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
  };
}
