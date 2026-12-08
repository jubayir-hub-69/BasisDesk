import type { FundingSnapshotRow } from '@/lib/types';
import { computeCapitalRequiredUsd } from './carry';
import { DAYS_PER_YEAR, HOURS_PER_DAY } from './funding';

export const BASISDESK_BACKTEST_DISCLAIMER =
  'Historical carry backtests are computed exclusively by BasisDesk from settled Hyperliquid funding prints and current round-trip trading friction, not by CoinGecko. Past funding does not guarantee future returns.';

export interface HistoricalBacktestInput {
  notionalUsd: number;
  leverage: number;
  totalFrictionUsd: number;
  history: readonly FundingSnapshotRow[];
  /** Optional empirical 95th-percentile hourly rate threshold for counting squeeze-regime hours. */
  p95HourlyRate?: number | null;
}

export interface BacktestPoint {
  ts: number;
  hourlyRate: number;
  hourFundingUsd: number;
  cumulativeFundingUsd: number;
  /** Realized net PnL if position were closed at this hour: `cumulativeFundingUsd - totalFrictionUsd`. */
  equityUsd: number;
  /** Peak-to-trough drawdown in USD (`<= 0`) at this hour. */
  drawdownUsd: number;
  aboveP95: boolean;
}

export interface HistoricalBacktestResult {
  notionalUsd: number;
  leverage: number;
  capitalRequiredUsd: number;
  totalFrictionUsd: number;
  hoursSimulated: number;
  daysSimulated: number;
  windowStartTs: number | null;
  windowEndTs: number | null;
  grossFundingUsd: number;
  netPnlUsd: number;
  returnOnCapital: number;
  annualizedRoc: number;
  maxDrawdownUsd: number;
  maxDrawdownPct: number;
  positiveHours: number;
  negativeHours: number;
  zeroHours: number;
  positiveHourWinRatePct: number;
  squeezeHoursCount: number;
  p95HourlyRate: number | null;
  /** Hours from entry until cumulative funding first recovered `totalFrictionUsd`, or `null` if never recovered. */
  historicalBreakevenHours: number | null;
  points: BacktestPoint[];
  computedBy: 'BasisDesk';
  disclaimer: string;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function empiricalP95(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = 0.95 * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
}

/**
 * Pure deterministic 30-day historical carry backtest over real settled Hyperliquid
 * hourly funding prints stored in Turso (`funding_snapshot`).
 *
 * Simulates holding `$notionalUsd` spot + short perp at `leverage`x across every chronological
 * hourly print minus real round-trip Jupiter + Hyperliquid trading friction (`totalFrictionUsd`).
 */
export function runHistoricalCarryBacktest(
  input: HistoricalBacktestInput,
): HistoricalBacktestResult {
  if (!Number.isFinite(input.notionalUsd) || input.notionalUsd <= 0) {
    throw new RangeError(`notionalUsd must be > 0, received ${String(input.notionalUsd)}`);
  }
  if (!Number.isFinite(input.leverage) || input.leverage <= 0) {
    throw new RangeError(`leverage must be > 0, received ${String(input.leverage)}`);
  }
  if (!Number.isFinite(input.totalFrictionUsd) || input.totalFrictionUsd < 0) {
    throw new RangeError(
      `totalFrictionUsd must be >= 0, received ${String(input.totalFrictionUsd)}`,
    );
  }

  const capitalRequiredUsd = computeCapitalRequiredUsd(input.notionalUsd, input.leverage);

  const sorted = [...input.history]
    .filter((row) => Number.isFinite(row.ts) && Number.isFinite(row.hourlyRate))
    .sort((a, b) => a.ts - b.ts);

  if (sorted.length === 0) {
    return {
      notionalUsd: input.notionalUsd,
      leverage: input.leverage,
      capitalRequiredUsd,
      totalFrictionUsd: normalizeZero(input.totalFrictionUsd),
      hoursSimulated: 0,
      daysSimulated: 0,
      windowStartTs: null,
      windowEndTs: null,
      grossFundingUsd: 0,
      netPnlUsd: normalizeZero(-input.totalFrictionUsd),
      returnOnCapital: normalizeZero(-input.totalFrictionUsd / capitalRequiredUsd),
      annualizedRoc: 0,
      maxDrawdownUsd: 0,
      maxDrawdownPct: 0,
      positiveHours: 0,
      negativeHours: 0,
      zeroHours: 0,
      positiveHourWinRatePct: 0,
      squeezeHoursCount: 0,
      p95HourlyRate: null,
      historicalBreakevenHours: null,
      points: [],
      computedBy: 'BasisDesk',
      disclaimer: BASISDESK_BACKTEST_DISCLAIMER,
    };
  }

  const p95Threshold =
    input.p95HourlyRate !== undefined && input.p95HourlyRate !== null && Number.isFinite(input.p95HourlyRate)
      ? input.p95HourlyRate
      : empiricalP95(sorted.map((r) => r.hourlyRate));

  const points: BacktestPoint[] = [];
  let cumulativeFundingUsd = 0;
  let peakEquityUsd = -input.totalFrictionUsd;
  let maxDrawdownUsd = 0;
  let positiveHours = 0;
  let negativeHours = 0;
  let zeroHours = 0;
  let squeezeHoursCount = 0;
  let historicalBreakevenHours: number | null = null;

  for (let i = 0; i < sorted.length; i += 1) {
    const row = sorted[i]!;
    const hourFundingUsd = input.notionalUsd * row.hourlyRate;
    cumulativeFundingUsd += hourFundingUsd;
    const equityUsd = cumulativeFundingUsd - input.totalFrictionUsd;

    if (equityUsd > peakEquityUsd) {
      peakEquityUsd = equityUsd;
    }
    const drawdownUsd = equityUsd - peakEquityUsd; // <= 0
    if (drawdownUsd < maxDrawdownUsd) {
      maxDrawdownUsd = drawdownUsd;
    }

    if (row.hourlyRate > 0) positiveHours += 1;
    else if (row.hourlyRate < 0) negativeHours += 1;
    else zeroHours += 1;

    const aboveP95 = p95Threshold !== null && row.hourlyRate > p95Threshold;
    if (aboveP95) squeezeHoursCount += 1;

    if (historicalBreakevenHours === null && equityUsd >= 0) {
      historicalBreakevenHours = i + 1;
    }

    points.push({
      ts: row.ts,
      hourlyRate: row.hourlyRate,
      hourFundingUsd: normalizeZero(hourFundingUsd),
      cumulativeFundingUsd: normalizeZero(cumulativeFundingUsd),
      equityUsd: normalizeZero(equityUsd),
      drawdownUsd: normalizeZero(drawdownUsd),
      aboveP95,
    });
  }

  const hoursSimulated = sorted.length;
  const daysSimulated = hoursSimulated / HOURS_PER_DAY;
  const grossFundingUsd = normalizeZero(cumulativeFundingUsd);
  const netPnlUsd = normalizeZero(cumulativeFundingUsd - input.totalFrictionUsd);
  const returnOnCapital = normalizeZero(netPnlUsd / capitalRequiredUsd);
  const annualizedRoc =
    daysSimulated > 0 ? normalizeZero(returnOnCapital * (DAYS_PER_YEAR / daysSimulated)) : 0;
  const maxDrawdownPct = normalizeZero((maxDrawdownUsd / capitalRequiredUsd) * 100);
  const positiveHourWinRatePct = normalizeZero((positiveHours / hoursSimulated) * 100);

  return {
    notionalUsd: input.notionalUsd,
    leverage: input.leverage,
    capitalRequiredUsd,
    totalFrictionUsd: normalizeZero(input.totalFrictionUsd),
    hoursSimulated,
    daysSimulated,
    windowStartTs: sorted[0]!.ts,
    windowEndTs: sorted[sorted.length - 1]!.ts,
    grossFundingUsd,
    netPnlUsd,
    returnOnCapital,
    annualizedRoc,
    maxDrawdownUsd: normalizeZero(maxDrawdownUsd),
    maxDrawdownPct,
    positiveHours,
    negativeHours,
    zeroHours,
    positiveHourWinRatePct,
    squeezeHoursCount,
    p95HourlyRate: p95Threshold,
    historicalBreakevenHours,
    points,
    computedBy: 'BasisDesk',
    disclaimer: BASISDESK_BACKTEST_DISCLAIMER,
  };
}
