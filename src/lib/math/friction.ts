import type { PerpSlippageSource, TradeSide } from '@/lib/types';

export type { PerpSlippageSource };

export const BPS_PER_UNIT = 10_000;

/** Hyperliquid base-tier perpetual taker fee: 0.045% (4.5 bps) one-way. */
export const HYPERLIQUID_TAKER_FEE = 0.00045;

/** Hyperliquid base-tier perpetual maker fee: 0.015% (1.5 bps) one-way. */
export const HYPERLIQUID_MAKER_FEE = 0.00015;

/**
 * Default one-way perpetual slippage assumption: 2 bps (0.02%).
 * Used ONLY when the Hyperliquid L2 order book feed is unavailable (never when
 * an available book fails to fill a larger notional tier — that flags `'insufficient_depth'`).
 */
export const DEFAULT_PERP_SLIPPAGE = 0.0002;

export interface SpotLegQuoteInput {
  side: TradeSide;
  notionalUsd: number;
  /** Decimal input quantity (USDC for 'buy', base token for 'sell'). */
  inAmountDecimal: number;
  /** Decimal output quantity from Jupiter Swap V2 (base token for 'buy', USDC for 'sell'). */
  outAmountDecimal: number;
  /** Reference CoinGecko mid price in USD per base token. */
  midPrice: number;
  /**
   * Optional informational feeBps reported by Jupiter.
   * NEVER added on top of quote cost because Jupiter Swap V2 already deducts its fee inside outAmount.
   */
  reportedJupiterFeeBps?: number | null;
}

export interface SpotLegCostResult {
  side: TradeSide;
  notionalUsd: number;
  referenceValueUsd: number;
  effectiveValueUsd: number;
  costUsd: number;
  costBps: number;
  /** Explicitly documents that Jupiter Swap V2 platform fee is already inside quote output. */
  feeIncludedInQuote: true;
  reportedJupiterFeeBps: number | null;
}

export interface SpotRoundTripFromQuotesResult {
  buyLeg: SpotLegCostResult;
  sellLeg: SpotLegCostResult;
  spotCostUsd: number;
  roundTripBps: number;
  feeIncludedInQuote: true;
}

export interface OrderBookLevel {
  price: number;
  /** Base asset quantity available at this price level. */
  size: number;
}

export interface OrderBookDepthImpactResult {
  /** Exact VWAP slippage in bps if cumulative depth >= notionalUsd, otherwise null. */
  slippageBps: number | null;
  /** Total cumulative USD depth across all supplied levels. */
  availableDepthUsd: number;
  /** Impact in bps at the deepest available level (conservative lower bound when depth is insufficient). */
  worstLevelSlippageBps: number | null;
}

export interface JupiterImpliedMidPairInput {
  notionalUsd: number;
  buyInUsdc: number;
  buyOutTokens: number;
  sellInTokens: number;
  sellOutUsdc: number;
  coingeckoMidPrice?: number | null;
}

export interface JupiterImpliedMidPairResult {
  effectiveBuyPrice: number;
  effectiveSellPrice: number;
  jupiterImpliedMid: number;
  buyCostBps: number;
  buyCostUsd: number;
  sellCostBps: number;
  sellCostUsd: number;
  roundTripCostBps: number;
  roundTripCostUsd: number;
  oracleDivergenceBps: number | null;
}

export interface TotalFrictionInput {
  notionalUsd: number;
  /** Round-trip spot execution cost C_spot in USD (buy + sell legs, Jupiter fee already baked in). */
  spotCostUsd: number;
  /** One-way perpetual fee rate (decimal fraction). Defaults to HYPERLIQUID_TAKER_FEE (0.00045). */
  perpFeeRate?: number;
  /**
   * Optional one-way perpetual slippage rate (decimal fraction) estimated from live L2 order book.
   * When `insufficientDepth` is true, this value (if supplied) acts as a conservative upward floor
   * and `perpSlippageSource` is flagged `'insufficient_depth'` (never silently dropping to 2 bps).
   */
  orderBookSlippageRate?: number | null;
  /** True when live L2 order book did not have enough depth to fill `notionalUsd`. */
  insufficientDepth?: boolean;
  /** Fixed network/transaction cost C_fixed in USD. Defaults to 0. */
  fixedCostUsd?: number;
}

export interface TotalFrictionBreakdown {
  notionalUsd: number;
  spotCostUsd: number;
  perpFeeRate: number;
  perpSlippageRate: number;
  perpFeeUsd: number;
  perpSlippageUsd: number;
  perpTotalUsd: number;
  fixedCostUsd: number;
  totalFrictionUsd: number;
  totalFrictionBps: number;
  perpSlippageSource: PerpSlippageSource;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function assertFinite(value: number, name: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number, received ${String(value)}`);
  }
}

function assertPositive(value: number, name: string): void {
  assertFinite(value, name);
  if (value <= 0) {
    throw new RangeError(`${name} must be > 0, received ${value}`);
  }
}

function assertNonNegative(value: number, name: string): void {
  assertFinite(value, name);
  if (value < 0) {
    throw new RangeError(`${name} must be >= 0, received ${value}`);
  }
}

/**
 * Compute single-leg spot execution cost from a real Jupiter Swap V2 quote
 * compared against the CoinGecko reference mid price.
 *
 * IMPORTANT: Jupiter Swap V2 platform fee is ALREADY reflected in `outAmountDecimal`.
 * Do NOT add `reportedJupiterFeeBps` on top of this cost.
 */
export function computeSpotLegCostFromQuote(input: SpotLegQuoteInput): SpotLegCostResult {
  assertPositive(input.notionalUsd, 'notionalUsd');
  assertPositive(input.inAmountDecimal, 'inAmountDecimal');
  assertNonNegative(input.outAmountDecimal, 'outAmountDecimal');
  assertPositive(input.midPrice, 'midPrice');

  if (input.reportedJupiterFeeBps !== undefined && input.reportedJupiterFeeBps !== null) {
    assertNonNegative(input.reportedJupiterFeeBps, 'reportedJupiterFeeBps');
  }

  let referenceValueUsd: number;
  let effectiveValueUsd: number;
  let costUsd: number;

  if (input.side === 'buy') {
    // USDC -> token
    referenceValueUsd = input.inAmountDecimal;
    effectiveValueUsd = input.outAmountDecimal * input.midPrice;
    costUsd = input.inAmountDecimal - effectiveValueUsd;
  } else {
    // token -> USDC
    referenceValueUsd = input.inAmountDecimal * input.midPrice;
    effectiveValueUsd = input.outAmountDecimal;
    costUsd = referenceValueUsd - input.outAmountDecimal;
  }

  const costBps = (costUsd / referenceValueUsd) * BPS_PER_UNIT;

  return {
    side: input.side,
    notionalUsd: input.notionalUsd,
    referenceValueUsd: normalizeZero(referenceValueUsd),
    effectiveValueUsd: normalizeZero(effectiveValueUsd),
    costUsd: normalizeZero(costUsd),
    costBps: normalizeZero(costBps),
    feeIncludedInQuote: true,
    reportedJupiterFeeBps: input.reportedJupiterFeeBps ?? null,
  };
}

/**
 * Combine buy-leg and sell-leg spot costs into round-trip spot cost C_spot (USD).
 */
export function computeSpotRoundTripCostUsd(buyCostUsd: number, sellCostUsd: number): number {
  assertFinite(buyCostUsd, 'buyCostUsd');
  assertFinite(sellCostUsd, 'sellCostUsd');
  return normalizeZero(buyCostUsd + sellCostUsd);
}

/**
 * Compute round-trip spot cost C_spot (USD) from a round-trip cost in basis points.
 */
export function computeSpotRoundTripFromBps(notionalUsd: number, roundTripBps: number): number {
  assertNonNegative(notionalUsd, 'notionalUsd');
  assertFinite(roundTripBps, 'roundTripBps');
  return normalizeZero(notionalUsd * (roundTripBps / BPS_PER_UNIT));
}

/**
 * Compute both Jupiter legs and aggregate into round-trip spot friction without
 * double-counting Jupiter's built-in Swap V2 fee.
 */
export function computeSpotRoundTripFromQuotes(
  buyQuote: Omit<SpotLegQuoteInput, 'side'>,
  sellQuote: Omit<SpotLegQuoteInput, 'side'>,
): SpotRoundTripFromQuotesResult {
  const buyLeg = computeSpotLegCostFromQuote({ ...buyQuote, side: 'buy' });
  const sellLeg = computeSpotLegCostFromQuote({ ...sellQuote, side: 'sell' });
  const spotCostUsd = computeSpotRoundTripCostUsd(buyLeg.costUsd, sellLeg.costUsd);
  const roundTripBps = normalizeZero(buyLeg.costBps + sellLeg.costBps);

  return {
    buyLeg,
    sellLeg,
    spotCostUsd,
    roundTripBps,
    feeIncludedInQuote: true,
  };
}

/**
 * Compute single-leg buy & sell spot execution costs against Jupiter's own implied mid
 * `P_jupMid = (P_buy + P_sell) / 2` so both legs are strictly non-negative and sum cleanly
 * to the exact round-trip execution spread, while surfacing CoinGecko vs Jupiter price
 * divergence separately as an informational `oracleDivergenceBps` metric.
 */
export function computeJupiterImpliedMidPair(
  input: JupiterImpliedMidPairInput,
): JupiterImpliedMidPairResult {
  assertPositive(input.notionalUsd, 'notionalUsd');
  assertPositive(input.buyInUsdc, 'buyInUsdc');
  assertPositive(input.buyOutTokens, 'buyOutTokens');
  assertPositive(input.sellInTokens, 'sellInTokens');
  assertPositive(input.sellOutUsdc, 'sellOutUsdc');

  const effectiveBuyPrice = input.buyInUsdc / input.buyOutTokens;
  const effectiveSellPrice = input.sellOutUsdc / input.sellInTokens;
  const jupiterImpliedMid = (effectiveBuyPrice + effectiveSellPrice) / 2;

  const rawBuyBps = ((effectiveBuyPrice - jupiterImpliedMid) / jupiterImpliedMid) * BPS_PER_UNIT;
  const rawSellBps = ((jupiterImpliedMid - effectiveSellPrice) / jupiterImpliedMid) * BPS_PER_UNIT;

  const buyCostBps = normalizeZero(Math.max(0, rawBuyBps));
  const sellCostBps = normalizeZero(Math.max(0, rawSellBps));
  const roundTripCostBps = normalizeZero(buyCostBps + sellCostBps);

  const buyCostUsd = computeSpotRoundTripFromBps(input.notionalUsd, buyCostBps);
  const sellCostUsd = computeSpotRoundTripFromBps(input.notionalUsd, sellCostBps);
  const roundTripCostUsd = normalizeZero(buyCostUsd + sellCostUsd);

  const cgMid = input.coingeckoMidPrice;
  const oracleDivergenceBps =
    typeof cgMid === 'number' && Number.isFinite(cgMid) && cgMid > 0
      ? normalizeZero(((jupiterImpliedMid - cgMid) / cgMid) * BPS_PER_UNIT)
      : null;

  return {
    effectiveBuyPrice: normalizeZero(effectiveBuyPrice),
    effectiveSellPrice: normalizeZero(effectiveSellPrice),
    jupiterImpliedMid: normalizeZero(jupiterImpliedMid),
    buyCostBps,
    buyCostUsd,
    sellCostBps,
    sellCostUsd,
    roundTripCostBps,
    roundTripCostUsd,
    oracleDivergenceBps,
  };
}

/**
 * Walk Hyperliquid L2 order book levels and return exact VWAP slippage (when fillable),
 * total cumulative USD depth available on this side, and worst-level impact in bps
 * (providing a conservative lower bound when depth is insufficient to fill `notionalUsd`).
 */
export function estimateOrderBookDepthAndImpact(
  levels: ReadonlyArray<OrderBookLevel>,
  notionalUsd: number,
  midPrice: number,
): OrderBookDepthImpactResult {
  assertPositive(notionalUsd, 'notionalUsd');
  assertPositive(midPrice, 'midPrice');

  if (levels.length === 0) {
    return { slippageBps: null, availableDepthUsd: 0, worstLevelSlippageBps: null };
  }

  let remainingUsd = notionalUsd;
  let totalBaseFilled = 0;
  let totalUsdFilled = 0;
  let availableDepthUsd = 0;
  let worstPrice: number | null = null;

  for (const level of levels) {
    assertPositive(level.price, 'level.price');
    assertNonNegative(level.size, 'level.size');

    if (level.size === 0) {
      continue;
    }

    const levelNotionalUsd = level.price * level.size;
    availableDepthUsd += levelNotionalUsd;
    worstPrice = level.price;

    if (remainingUsd > 0) {
      if (levelNotionalUsd >= remainingUsd) {
        totalBaseFilled += remainingUsd / level.price;
        totalUsdFilled += remainingUsd;
        remainingUsd = 0;
      } else {
        totalBaseFilled += level.size;
        totalUsdFilled += levelNotionalUsd;
        remainingUsd -= levelNotionalUsd;
      }
    }
  }

  const worstLevelSlippageBps =
    worstPrice !== null
      ? normalizeZero((Math.abs(worstPrice - midPrice) / midPrice) * BPS_PER_UNIT)
      : null;

  if (remainingUsd > 1e-9 || totalBaseFilled <= 0) {
    return {
      slippageBps: null,
      availableDepthUsd: normalizeZero(availableDepthUsd),
      worstLevelSlippageBps,
    };
  }

  const vwap = totalUsdFilled / totalBaseFilled;
  const impactBps = (Math.abs(vwap - midPrice) / midPrice) * BPS_PER_UNIT;
  return {
    slippageBps: normalizeZero(impactBps),
    availableDepthUsd: normalizeZero(availableDepthUsd),
    worstLevelSlippageBps,
  };
}

/**
 * Estimate one-way perpetual slippage in basis points by walking Hyperliquid L2 order book levels
 * (best-to-worst order) until `notionalUsd` is filled and comparing execution VWAP to `midPrice`.
 *
 * Returns `null` if the supplied order book levels do not have enough cumulative USD depth
 * to fill `notionalUsd`.
 */
export function estimateOrderBookSlippageBps(
  levels: ReadonlyArray<OrderBookLevel>,
  notionalUsd: number,
  midPrice: number,
): number | null {
  return estimateOrderBookDepthAndImpact(levels, notionalUsd, midPrice).slippageBps;
}

/**
 * Estimate average one-way perpetual slippage as a decimal fraction across both
 * open-short (walking bids) and close-short (walking asks) order book sides.
 * Returns `null` if either side lacks sufficient depth.
 */
export function estimateRoundTripAverageSlippageRate(params: {
  bids: ReadonlyArray<OrderBookLevel>;
  asks: ReadonlyArray<OrderBookLevel>;
  notionalUsd: number;
  midPrice: number;
}): number | null {
  const bidSlippageBps = estimateOrderBookSlippageBps(params.bids, params.notionalUsd, params.midPrice);
  const askSlippageBps = estimateOrderBookSlippageBps(params.asks, params.notionalUsd, params.midPrice);

  if (bidSlippageBps === null || askSlippageBps === null) {
    return null;
  }

  const averageOneWayBps = (bidSlippageBps + askSlippageBps) / 2;
  return normalizeZero(averageOneWayBps / BPS_PER_UNIT);
}

/**
 * Compute total round-trip trade friction:
 *   F = C_spot + 2 * N * (f_taker + s_perp) + C_fixed
 *
 * Returns a fully itemized cost breakdown and explicitly records whether
 * perp slippage came from the 2 bps assumption or from live L2 order-book depth.
 */
export function computeTotalFriction(input: TotalFrictionInput): TotalFrictionBreakdown {
  assertPositive(input.notionalUsd, 'notionalUsd');
  assertFinite(input.spotCostUsd, 'spotCostUsd');

  const perpFeeRate = input.perpFeeRate ?? HYPERLIQUID_TAKER_FEE;
  assertNonNegative(perpFeeRate, 'perpFeeRate');

  const fixedCostUsd = input.fixedCostUsd ?? 0;
  assertNonNegative(fixedCostUsd, 'fixedCostUsd');

  let perpSlippageRate: number;
  let perpSlippageSource: PerpSlippageSource;

  if (input.insufficientDepth) {
    const floorRate =
      input.orderBookSlippageRate !== undefined && input.orderBookSlippageRate !== null
        ? input.orderBookSlippageRate
        : DEFAULT_PERP_SLIPPAGE;
    assertNonNegative(floorRate, 'orderBookSlippageRate');
    perpSlippageRate = Math.max(floorRate, DEFAULT_PERP_SLIPPAGE);
    perpSlippageSource = 'insufficient_depth';
  } else if (input.orderBookSlippageRate !== undefined && input.orderBookSlippageRate !== null) {
    assertNonNegative(input.orderBookSlippageRate, 'orderBookSlippageRate');
    perpSlippageRate = input.orderBookSlippageRate;
    perpSlippageSource = 'orderbook';
  } else {
    perpSlippageRate = DEFAULT_PERP_SLIPPAGE;
    perpSlippageSource = 'assumption_2bps';
  }

  const perpFeeUsd = normalizeZero(2 * input.notionalUsd * perpFeeRate);
  const perpSlippageUsd = normalizeZero(2 * input.notionalUsd * perpSlippageRate);
  const perpTotalUsd = normalizeZero(2 * input.notionalUsd * (perpFeeRate + perpSlippageRate));
  const totalFrictionUsd = normalizeZero(input.spotCostUsd + perpTotalUsd + fixedCostUsd);
  const totalFrictionBps = normalizeZero((totalFrictionUsd / input.notionalUsd) * BPS_PER_UNIT);

  return {
    notionalUsd: input.notionalUsd,
    spotCostUsd: normalizeZero(input.spotCostUsd),
    perpFeeRate,
    perpSlippageRate,
    perpFeeUsd,
    perpSlippageUsd,
    perpTotalUsd,
    fixedCostUsd: normalizeZero(fixedCostUsd),
    totalFrictionUsd,
    totalFrictionBps,
    perpSlippageSource,
  };
}
