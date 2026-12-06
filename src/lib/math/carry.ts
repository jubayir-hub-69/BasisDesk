import { computeDailyFundingUsd, computeFundingApr, DAYS_PER_YEAR } from './funding';

export const DEFAULT_HOLDING_HORIZON_DAYS = 30;

export interface CarryRateInput {
  notionalUsd: number;
  leverage: number;
  hourlyRate: number;
  totalFrictionUsd: number;
  /** Holding horizon H in days (defaults to 30). */
  horizonDays?: number;
}

export interface CarryRateMetrics {
  hourlyRate: number;
  dailyFundingUsd: number;
  fundingApr: number;
  /** Breakeven days t_BE = F / D when D > 0, otherwise null (never divides by zero or returns negative). */
  breakevenDays: number | null;
  horizonDays: number;
  /** Gross funding received over horizon H: D * H. */
  grossCarryUsd: number;
  /** Net carry over horizon H after round-trip friction: D * H - F. */
  netCarryUsd: number;
  /** Total capital committed across spot leg and isolated perp margin: K = N + N / L. */
  capitalRequiredUsd: number;
  /** Return on capital over horizon H: Return(H) = Net(H) / K (decimal fraction). */
  returnOnCapital: number;
  /** Annualized return on capital: Return(H) * (365 / H) (decimal fraction). */
  annualizedRoc: number;
}

export interface CarryAnalysisInput {
  notionalUsd: number;
  leverage: number;
  totalFrictionUsd: number;
  /** Trailing 7-day average hourly funding rate (primary basis for metrics and verdicts). */
  trailing7dAvgHourlyRate: number | null;
  /** Current / spot hourly funding rate (shown side-by-side for comparison). */
  currentHourlyRate: number | null;
  /** Holding horizon H in days (defaults to 30). */
  horizonDays?: number;
}

export interface CarryAnalysisResult {
  notionalUsd: number;
  leverage: number;
  horizonDays: number;
  totalFrictionUsd: number;
  capitalRequiredUsd: number;
  /** Primary carry metrics computed from the trailing 7-day average hourly funding rate. */
  trailing7d: CarryRateMetrics | null;
  /** Side-by-side comparison metrics computed from the current hourly funding rate. */
  current: CarryRateMetrics | null;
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

/**
 * Compute total capital required for a delta-neutral spot + isolated short perp carry:
 *   K = N + N / L
 */
export function computeCapitalRequiredUsd(notionalUsd: number, leverage: number): number {
  assertPositive(notionalUsd, 'notionalUsd');
  assertPositive(leverage, 'leverage');
  return normalizeZero(notionalUsd + notionalUsd / leverage);
}

/**
 * Compute breakeven days required for daily funding `D` to recover total round-trip friction `F`:
 *   t_BE = D > 0 ? Math.max(0, F / D) : null
 *
 * Returns `null` whenever `D <= 0` so callers never encounter division-by-zero,
 * Infinity, or misleading negative breakeven days.
 */
export function computeBreakevenDays(totalFrictionUsd: number, dailyFundingUsd: number): number | null {
  assertFinite(totalFrictionUsd, 'totalFrictionUsd');
  assertFinite(dailyFundingUsd, 'dailyFundingUsd');

  if (dailyFundingUsd <= 0) {
    return null;
  }

  return normalizeZero(Math.max(0, totalFrictionUsd / dailyFundingUsd));
}

/**
 * Compute full carry, breakeven, net yield, and return-on-capital metrics for a given hourly rate.
 */
export function computeCarryMetricsForRate(input: CarryRateInput): CarryRateMetrics {
  assertPositive(input.notionalUsd, 'notionalUsd');
  assertPositive(input.leverage, 'leverage');
  assertFinite(input.hourlyRate, 'hourlyRate');
  assertFinite(input.totalFrictionUsd, 'totalFrictionUsd');

  const horizonDays = input.horizonDays ?? DEFAULT_HOLDING_HORIZON_DAYS;
  assertPositive(horizonDays, 'horizonDays');

  const dailyFundingUsd = computeDailyFundingUsd(input.notionalUsd, input.hourlyRate);
  const fundingApr = computeFundingApr(input.hourlyRate);
  const breakevenDays = computeBreakevenDays(input.totalFrictionUsd, dailyFundingUsd);
  const grossCarryUsd = normalizeZero(dailyFundingUsd * horizonDays);
  const netCarryUsd = normalizeZero(grossCarryUsd - input.totalFrictionUsd);
  const capitalRequiredUsd = computeCapitalRequiredUsd(input.notionalUsd, input.leverage);
  const returnOnCapital = normalizeZero(netCarryUsd / capitalRequiredUsd);
  const annualizedRoc = normalizeZero(returnOnCapital * (DAYS_PER_YEAR / horizonDays));

  return {
    hourlyRate: normalizeZero(input.hourlyRate),
    dailyFundingUsd,
    fundingApr,
    breakevenDays,
    horizonDays,
    grossCarryUsd,
    netCarryUsd,
    capitalRequiredUsd,
    returnOnCapital,
    annualizedRoc,
  };
}

/**
 * Compute BasisDesk carry analysis using the trailing 7-day average hourly funding rate
 * for primary metrics & verdict inputs, alongside current-rate comparison metrics side-by-side.
 */
export function computeCarryAnalysis(input: CarryAnalysisInput): CarryAnalysisResult {
  assertPositive(input.notionalUsd, 'notionalUsd');
  assertPositive(input.leverage, 'leverage');
  assertFinite(input.totalFrictionUsd, 'totalFrictionUsd');

  const horizonDays = input.horizonDays ?? DEFAULT_HOLDING_HORIZON_DAYS;
  assertPositive(horizonDays, 'horizonDays');

  const capitalRequiredUsd = computeCapitalRequiredUsd(input.notionalUsd, input.leverage);

  const trailing7d =
    input.trailing7dAvgHourlyRate !== null
      ? computeCarryMetricsForRate({
          notionalUsd: input.notionalUsd,
          leverage: input.leverage,
          hourlyRate: input.trailing7dAvgHourlyRate,
          totalFrictionUsd: input.totalFrictionUsd,
          horizonDays,
        })
      : null;

  const current =
    input.currentHourlyRate !== null
      ? computeCarryMetricsForRate({
          notionalUsd: input.notionalUsd,
          leverage: input.leverage,
          hourlyRate: input.currentHourlyRate,
          totalFrictionUsd: input.totalFrictionUsd,
          horizonDays,
        })
      : null;

  return {
    notionalUsd: input.notionalUsd,
    leverage: input.leverage,
    horizonDays,
    totalFrictionUsd: normalizeZero(input.totalFrictionUsd),
    capitalRequiredUsd,
    trailing7d,
    current,
  };
}
