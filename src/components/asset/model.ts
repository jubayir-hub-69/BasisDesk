import { ASSET_REGISTRY, USDC_DECIMALS } from '@/lib/assets';
import {
  BPS_PER_UNIT,
  computeCarryAnalysis,
  computeJupiterImpliedMidPair,
  computeSpotRoundTripCostUsd,
  computeSpotRoundTripFromBps,
  computeTotalFriction,
  DEFAULT_HURDLE_RATE_PCT,
  evaluateCarryVerdict,
  type CarryAnalysisResult,
  type CarryVerdict,
  type PerpSlippageSource,
  type TotalFrictionBreakdown,
} from '@/lib/math';
import type { AssetDetailPayload } from '@/lib/server/matrix-service';
import type { AssetSymbol, QuoteSnapshotRow, StandardSizeUsd } from '@/lib/types';
import { isNum, rawAmountToDecimal } from './format';

export type HorizonDays = 7 | 14 | 30 | 90;

export const HORIZONS: readonly HorizonDays[] = [7, 14, 30, 90];

export interface SpotLegDetail {
  side: 'buy' | 'sell';
  /** Decimal quantity + unit symbol for the quote input. */
  inQty: number | null;
  inUnit: string;
  outQty: number | null;
  outUnit: string;
  router: string | null;
  feeBps: number | null;
  costBps: number;
  costUsd: number;
  /** Raw cost vs CoinGecko mid before Jupiter implied-mid normalization (informational). */
  rawCostVsCgMidBps: number;
  midPrice: number;
  ts: number;
}

export interface Scenario {
  symbol: AssetSymbol;
  sizeUsd: StandardSizeUsd;
  leverage: number;
  horizonDays: number;
  fixedCostUsd: number;
  hurdleRatePct: number;
  buyLeg: SpotLegDetail | null;
  sellLeg: SpotLegDetail | null;
  spotCostUsd: number | null;
  /** Jupiter implied spot mid price `(P_buy + P_sell) / 2` when both legs are live. */
  jupiterImpliedMid: number | null;
  /** Informational `(P_jupMid - P_cgMid) / P_cgMid` in bps (never distorts leg shares). */
  oracleDivergenceBps: number | null;
  perpSlippageBps: number | null;
  perpSlippageSource: PerpSlippageSource;
  friction: TotalFrictionBreakdown | null;
  carry: CarryAnalysisResult | null;
  verdict: CarryVerdict;
  /** Overrides verdict.ruleFired when friction could not be computed. */
  ruleFired: string;
}

function buildLeg(
  symbol: AssetSymbol,
  sizeUsd: number,
  row: QuoteSnapshotRow | null | undefined,
  side: 'buy' | 'sell',
): SpotLegDetail | null {
  if (!row) return null;
  const decimals = ASSET_REGISTRY[symbol].decimals;
  const tokenUnit = symbol;
  const usdcQty = (raw: string) => rawAmountToDecimal(raw, USDC_DECIMALS);
  const tokenQty = (raw: string) => rawAmountToDecimal(raw, decimals);
  return {
    side,
    inQty: side === 'buy' ? usdcQty(row.inAmount) : tokenQty(row.inAmount),
    inUnit: side === 'buy' ? 'USDC' : tokenUnit,
    outQty: side === 'buy' ? tokenQty(row.outAmount) : usdcQty(row.outAmount),
    outUnit: side === 'buy' ? tokenUnit : 'USDC',
    router: row.router,
    feeBps: row.feeBps,
    costBps: Math.max(0, row.costBps),
    costUsd: computeSpotRoundTripFromBps(sizeUsd, Math.max(0, row.costBps)),
    rawCostVsCgMidBps: row.costBps,
    midPrice: row.midPrice,
    ts: row.ts,
  };
}

export interface ScenarioInput {
  detail: AssetDetailPayload;
  sizeUsd: StandardSizeUsd;
  leverage: number;
  horizonDays: HorizonDays;
  fixedCostUsd: number;
  hurdleRatePct?: number;
}

/**
 * Recompute friction, carry and verdict for the selected desk controls using the
 * exact same `@/lib/math` functions the collector uses. Nothing is invented: a
 * missing Jupiter leg yields `friction = null` and an explicit rule message.
 */
export function buildScenario(input: ScenarioInput): Scenario {
  const { detail, sizeUsd, leverage, horizonDays, fixedCostUsd } = input;
  const hurdleRatePct = input.hurdleRatePct ?? DEFAULT_HURDLE_RATE_PCT;
  const symbol = detail.symbol;
  const asset = detail.asset;
  const pair = detail.quotes[sizeUsd];
  const hl = detail.venues.hyperliquid;

  let buyLeg = buildLeg(symbol, sizeUsd, pair?.buy, 'buy');
  let sellLeg = buildLeg(symbol, sizeUsd, pair?.sell, 'sell');
  let jupiterImpliedMid: number | null =
    typeof pair?.jupiterImpliedMid === 'number' && Number.isFinite(pair.jupiterImpliedMid)
      ? pair.jupiterImpliedMid
      : null;
  let oracleDivergenceBps: number | null =
    typeof pair?.oracleDivergenceBps === 'number' && Number.isFinite(pair.oracleDivergenceBps)
      ? pair.oracleDivergenceBps
      : null;

  if (buyLeg && sellLeg) {
    const cgRef = asset?.spotMidPrice ?? buyLeg.midPrice;
    const hasExactAmounts =
      buyLeg.inQty !== null &&
      buyLeg.inQty > 0 &&
      buyLeg.outQty !== null &&
      buyLeg.outQty > 0 &&
      sellLeg.inQty !== null &&
      sellLeg.inQty > 0 &&
      sellLeg.outQty !== null &&
      sellLeg.outQty > 0 &&
      Math.abs(buyLeg.inQty - sizeUsd) / sizeUsd < 0.05;

    let appliedImpliedMid = false;
    if (hasExactAmounts) {
      const effBuy = buyLeg.inQty! / buyLeg.outQty!;
      const effSell = sellLeg.outQty! / sellLeg.inQty!;
      const jupMid = (effBuy + effSell) / 2;
      const spreadRatio = jupMid > 0 ? Math.abs(effBuy - effSell) / jupMid : 1;
      const divRatio = cgRef > 0 ? Math.abs(jupMid - cgRef) / cgRef : 1;
      if (spreadRatio < 0.25 && divRatio < 0.25) {
        const res = computeJupiterImpliedMidPair({
          notionalUsd: sizeUsd,
          buyInUsdc: buyLeg.inQty!,
          buyOutTokens: buyLeg.outQty!,
          sellInTokens: sellLeg.inQty!,
          sellOutUsdc: sellLeg.outQty!,
          coingeckoMidPrice: cgRef,
        });
        buyLeg = { ...buyLeg, costBps: res.buyCostBps, costUsd: res.buyCostUsd };
        sellLeg = { ...sellLeg, costBps: res.sellCostBps, costUsd: res.sellCostUsd };
        jupiterImpliedMid = res.jupiterImpliedMid;
        oracleDivergenceBps = res.oracleDivergenceBps;
        appliedImpliedMid = true;
      }
    }

    if (!appliedImpliedMid) {
      if (
        typeof pair?.buyLegCostBps === 'number' &&
        Number.isFinite(pair.buyLegCostBps) &&
        pair.buyLegCostBps >= 0 &&
        typeof pair?.sellLegCostBps === 'number' &&
        Number.isFinite(pair.sellLegCostBps) &&
        pair.sellLegCostBps >= 0
      ) {
        buyLeg = {
          ...buyLeg,
          costBps: pair.buyLegCostBps,
          costUsd: computeSpotRoundTripFromBps(sizeUsd, pair.buyLegCostBps),
        };
        sellLeg = {
          ...sellLeg,
          costBps: pair.sellLegCostBps,
          costUsd: computeSpotRoundTripFromBps(sizeUsd, pair.sellLegCostBps),
        };
      } else {
        const totalBps = Math.max(0, buyLeg.rawCostVsCgMidBps + sellLeg.rawCostVsCgMidBps);
        const halfBps = totalBps / 2;
        if (buyLeg.rawCostVsCgMidBps < 0 || sellLeg.rawCostVsCgMidBps < 0) {
          buyLeg = {
            ...buyLeg,
            costBps: halfBps,
            costUsd: computeSpotRoundTripFromBps(sizeUsd, halfBps),
          };
          sellLeg = {
            ...sellLeg,
            costBps: halfBps,
            costUsd: computeSpotRoundTripFromBps(sizeUsd, halfBps),
          };
        }
      }
    }
  }

  const spotCostUsd =
    buyLeg && sellLeg ? computeSpotRoundTripCostUsd(buyLeg.costUsd, sellLeg.costUsd) : null;

  const slipBps = asset?.perpSlippageBpsBySize?.[sizeUsd];
  const perpSlippageBps = isNum(slipBps) ? slipBps : null;
  const verdictForSize =
    detail.verdicts[sizeUsd]?.[2] ??
    detail.verdicts[sizeUsd]?.[3] ??
    detail.verdicts[sizeUsd]?.[5];
  const explicitSizeSource =
    asset?.perpSlippageSourceBySize?.[sizeUsd] ?? verdictForSize?.perpSlippageSource;
  const isInsufficientDepth = explicitSizeSource === 'insufficient_depth';
  // Prefer exact per-size slippage source; fall back to asset-level flag or non-2bps check for legacy snapshots.
  const isOrderbook =
    !isInsufficientDepth &&
    (explicitSizeSource !== undefined
      ? explicitSizeSource === 'orderbook'
      : asset?.perpSlippageSource === 'orderbook' ||
        (perpSlippageBps !== null && Math.abs(perpSlippageBps - 2) > 1e-9));
  const orderBookSlippageRate =
    (isOrderbook || isInsufficientDepth) && perpSlippageBps !== null
      ? perpSlippageBps / BPS_PER_UNIT
      : null;

  const safeFixed = isNum(fixedCostUsd) && fixedCostUsd >= 0 ? fixedCostUsd : 0;

  const friction =
    spotCostUsd !== null
      ? computeTotalFriction({
          notionalUsd: sizeUsd,
          spotCostUsd,
          orderBookSlippageRate,
          insufficientDepth: isInsufficientDepth,
          fixedCostUsd: safeFixed,
        })
      : null;

  const trailing7dAvgHourlyRate = hl?.trailing7dHourlyRate ?? null;
  const currentHourlyRate = hl?.current?.hourlyRate ?? null;

  const carry =
    friction !== null
      ? computeCarryAnalysis({
          notionalUsd: sizeUsd,
          leverage,
          totalFrictionUsd: friction.totalFrictionUsd,
          trailing7dAvgHourlyRate,
          currentHourlyRate,
          horizonDays,
        })
      : null;

  const verdict = evaluateCarryVerdict({
    trailing7dAvgHourlyRate,
    breakevenDays: carry?.trailing7d?.breakevenDays ?? null,
    fundingPercentile30d: asset?.fundingPercentile30d ?? hl?.fundingPercentile30d ?? null,
    oiChange24hPct: asset?.oiChange24hPct ?? null,
    currentHourlyRate,
    horizonDays,
    annualizedRoc: carry?.trailing7d?.annualizedRoc ?? null,
    minAnnualizedRocPct: hurdleRatePct,
    insufficientPerpDepth: isInsufficientDepth,
    availablePerpDepthUsd: asset?.perpBookDepthUsd ?? null,
    notionalUsd: sizeUsd,
    spotRiskReasons:
      detail.spotSafety && !detail.spotSafety.passed ? detail.spotSafety.riskReasons : undefined,
  });

  const ruleFired =
    friction === null && verdict.label === 'HIGH FRICTION'
      ? 'Spot quote unavailable (cannot compute friction or breakeven)'
      : verdict.ruleFired;

  const resolvedSlippageSource: PerpSlippageSource = isInsufficientDepth
    ? 'insufficient_depth'
    : isOrderbook
      ? 'orderbook'
      : 'assumption_2bps';

  return {
    symbol,
    sizeUsd,
    leverage,
    horizonDays,
    fixedCostUsd: safeFixed,
    hurdleRatePct,
    buyLeg,
    sellLeg,
    spotCostUsd,
    jupiterImpliedMid,
    oracleDivergenceBps,
    perpSlippageBps,
    perpSlippageSource: resolvedSlippageSource,
    friction,
    carry,
    verdict,
    ruleFired,
  };
}
