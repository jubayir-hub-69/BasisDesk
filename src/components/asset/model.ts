import { ASSET_REGISTRY, USDC_DECIMALS } from '@/lib/assets';
import {
  BPS_PER_UNIT,
  computeCarryAnalysis,
  computeSpotRoundTripCostUsd,
  computeSpotRoundTripFromBps,
  computeTotalFriction,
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
  midPrice: number;
  ts: number;
}

export interface Scenario {
  symbol: AssetSymbol;
  sizeUsd: StandardSizeUsd;
  leverage: number;
  horizonDays: number;
  fixedCostUsd: number;
  buyLeg: SpotLegDetail | null;
  sellLeg: SpotLegDetail | null;
  spotCostUsd: number | null;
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
    costBps: row.costBps,
    costUsd: computeSpotRoundTripFromBps(sizeUsd, row.costBps),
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
}

/**
 * Recompute friction, carry and verdict for the selected desk controls using the
 * exact same `@/lib/math` functions the collector uses. Nothing is invented: a
 * missing Jupiter leg yields `friction = null` and an explicit rule message.
 */
export function buildScenario(input: ScenarioInput): Scenario {
  const { detail, sizeUsd, leverage, horizonDays, fixedCostUsd } = input;
  const symbol = detail.symbol;
  const asset = detail.asset;
  const pair = detail.quotes[sizeUsd];
  const hl = detail.venues.hyperliquid;

  const buyLeg = buildLeg(symbol, sizeUsd, pair?.buy, 'buy');
  const sellLeg = buildLeg(symbol, sizeUsd, pair?.sell, 'sell');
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
  // Prefer exact per-size slippage source; fall back to asset-level flag or non-2bps check for legacy snapshots.
  const isOrderbook =
    explicitSizeSource !== undefined
      ? explicitSizeSource === 'orderbook'
      : asset?.perpSlippageSource === 'orderbook' ||
        (perpSlippageBps !== null && Math.abs(perpSlippageBps - 2) > 1e-9);
  const orderBookSlippageRate =
    isOrderbook && perpSlippageBps !== null ? perpSlippageBps / BPS_PER_UNIT : null;

  const safeFixed = isNum(fixedCostUsd) && fixedCostUsd >= 0 ? fixedCostUsd : 0;

  const friction =
    spotCostUsd !== null
      ? computeTotalFriction({
          notionalUsd: sizeUsd,
          spotCostUsd,
          orderBookSlippageRate,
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
  });

  const ruleFired =
    friction === null && verdict.label === 'HIGH FRICTION'
      ? 'Spot quote unavailable (cannot compute friction or breakeven)'
      : verdict.ruleFired;

  return {
    symbol,
    sizeUsd,
    leverage,
    horizonDays,
    fixedCostUsd: safeFixed,
    buyLeg,
    sellLeg,
    spotCostUsd,
    perpSlippageBps,
    perpSlippageSource: isOrderbook ? 'orderbook' : 'assumption_2bps',
    friction,
    carry,
    verdict,
    ruleFired,
  };
}
