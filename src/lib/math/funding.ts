import type { NormalizedFunding, VenueId } from '@/lib/types';

export const HOURS_PER_DAY = 24;
export const DAYS_PER_YEAR = 365;
export const HOURS_PER_YEAR = HOURS_PER_DAY * DAYS_PER_YEAR;
export const MS_PER_HOUR = 3_600_000;
export const DEFAULT_TRAILING_WINDOW_HOURS = 168; // 7 days
export const COINGECKO_FUNDING_PERCENT_DIVISOR = 100;

/**
 * Default venue funding intervals in hours.
 * Always prefer the live `fundingIntervalHours` returned by the venue API
 * when available, passing it explicitly into `normalizeFundingRate`.
 */
export const DEFAULT_VENUE_FUNDING_INTERVAL_HOURS: Readonly<Record<VenueId, number>> = {
  hyperliquid: 1,
  binance: 8,
  bybit: 8,
  pacifica: 1,
};

export interface NormalizeFundingInput {
  venue: VenueId;
  /** Raw venue funding rate as a fraction per settlement period (e.g. 0.0001 for 0.01%). */
  rawRatePerPeriod: number;
  /** Funding settlement period T in hours (defaults to venue standard if omitted). */
  intervalHours?: number;
  /** Observation timestamp in Unix epoch milliseconds (defaults to Date.now()). */
  ts?: number;
}

export interface NormalizeCoinGeckoFundingInput {
  venue: VenueId;
  /**
   * Raw `funding_rate` from CoinGecko `/derivatives`, expressed in percentage points per venue period
   * (e.g. `-0.000598` means `-0.000598%`, which converts to `-0.00000598` decimal fraction via `/ 100`).
   */
  coingeckoFundingRatePctPoints: number;
  /**
   * Explicit venue funding settlement period T in hours (REQUIRED).
   * Live Day-1 verification confirmed Binance/Bybit use 4h for JUP/kBONK/WIF and 8h for SOL,
   * so callers must pass the venue's verified interval rather than assuming 8h.
   */
  intervalHours: number;
  /** Observation timestamp in Unix epoch milliseconds (defaults to Date.now()). */
  ts?: number;
}

export interface HourlyFundingSnapshot {
  /** Snapshot timestamp in Unix epoch milliseconds. */
  ts: number;
  /** Normalized hourly funding rate (fraction per hour; negative means short pays). */
  hourlyRate: number;
}

export interface TrailingFundingAverageResult {
  /** Exact arithmetic mean hourly rate over snapshots inside the window, or null when empty. */
  averageHourlyRate: number | null;
  /** Exact daily funding rate (averageHourlyRate * 24), or null when empty. */
  averageDailyRate: number | null;
  /** Exact annualized funding APR fraction (averageHourlyRate * 24 * 365), or null when empty. */
  averageApr: number | null;
  /** Number of snapshots included in the trailing window. */
  count: number;
  /** Trailing window length in hours. */
  windowHours: number;
  /** Inclusive window start timestamp (Unix epoch ms). */
  windowStartTs: number;
  /** Inclusive window end timestamp (Unix epoch ms). */
  windowEndTs: number;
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
 * Convert a venue funding rate `r` per settlement period `T` hours to an hourly rate:
 *   h = r / T
 * Negative funding rates preserve sign (short pays long).
 */
export function toHourlyFundingRate(rawRatePerPeriod: number, intervalHours: number): number {
  assertFinite(rawRatePerPeriod, 'rawRatePerPeriod');
  assertPositive(intervalHours, 'intervalHours');
  return normalizeZero(rawRatePerPeriod / intervalHours);
}

/**
 * Compute daily funding in USD received by a short position of notional `N`:
 *   D = N * h * 24
 * Negative hourly rate yields negative USD (short pays).
 */
export function computeDailyFundingUsd(notionalUsd: number, hourlyRate: number): number {
  assertNonNegative(notionalUsd, 'notionalUsd');
  assertFinite(hourlyRate, 'hourlyRate');
  return normalizeZero(notionalUsd * hourlyRate * HOURS_PER_DAY);
}

/**
 * Compute annualized funding APR (as a decimal fraction, e.g. 0.1095 for 10.95%):
 *   APR = h * 24 * 365
 */
export function computeFundingApr(hourlyRate: number): number {
  assertFinite(hourlyRate, 'hourlyRate');
  return normalizeZero(hourlyRate * HOURS_PER_DAY * DAYS_PER_YEAR);
}

/**
 * Normalize a venue funding rate observation to hourly, daily, and APR units.
 * Supports Hyperliquid (1h), Binance (typically 8h), Bybit (typically 8h),
 * or any API-supplied `intervalHours`.
 */
export function normalizeFundingRate(input: NormalizeFundingInput): NormalizedFunding {
  const intervalHours = input.intervalHours ?? DEFAULT_VENUE_FUNDING_INTERVAL_HOURS[input.venue];
  const ts = input.ts ?? Date.now();

  assertFinite(input.rawRatePerPeriod, 'rawRatePerPeriod');
  assertPositive(intervalHours, 'intervalHours');
  assertFinite(ts, 'ts');

  const hourlyRate = toHourlyFundingRate(input.rawRatePerPeriod, intervalHours);
  const dailyRate = normalizeZero(hourlyRate * HOURS_PER_DAY);
  const apr = computeFundingApr(hourlyRate);

  return {
    venue: input.venue,
    rawRatePerPeriod: normalizeZero(input.rawRatePerPeriod),
    intervalHours,
    hourlyRate,
    dailyRate,
    apr,
    ts,
  };
}

/**
 * Convert a CoinGecko `/derivatives` `funding_rate` (reported in percentage points per period)
 * into a decimal fraction per period:
 *   rate_fraction = funding_rate / 100
 */
export function coingeckoFundingRateToFraction(fundingRatePctPoints: number): number {
  assertFinite(fundingRatePctPoints, 'fundingRatePctPoints');
  return normalizeZero(fundingRatePctPoints / COINGECKO_FUNDING_PERCENT_DIVISOR);
}

/**
 * Normalize a CoinGecko `/derivatives` `funding_rate` (percentage points per venue period)
 * into standard hourly, daily, and APR decimal fractions using an explicit `intervalHours`.
 */
export function normalizeCoinGeckoFundingRate(
  input: NormalizeCoinGeckoFundingInput,
): NormalizedFunding {
  const rawRatePerPeriod = coingeckoFundingRateToFraction(input.coingeckoFundingRatePctPoints);
  return normalizeFundingRate({
    venue: input.venue,
    rawRatePerPeriod,
    intervalHours: input.intervalHours,
    ts: input.ts,
  });
}

/**
 * Compute the exact arithmetic mean hourly funding rate over the trailing window
 * `[nowTs - windowHours * 3_600_000, nowTs]` (default 168h = 7 days).
 *
 * Never invents or extrapolates data: when no snapshots fall within the window,
 * returns `{ averageHourlyRate: null, averageDailyRate: null, averageApr: null, count: 0, ... }`.
 */
export function computeTrailingAverageHourlyRate(
  snapshots: ReadonlyArray<HourlyFundingSnapshot>,
  windowHours: number = DEFAULT_TRAILING_WINDOW_HOURS,
  nowTs?: number,
): TrailingFundingAverageResult {
  assertPositive(windowHours, 'windowHours');
  const windowEndTs = nowTs ?? Date.now();
  assertFinite(windowEndTs, 'nowTs');

  const windowStartTs = windowEndTs - windowHours * MS_PER_HOUR;

  // Kahan compensated summation minimizes floating-point drift across 168+ hourly observations.
  let sum = 0;
  let compensation = 0;
  let count = 0;

  for (const snapshot of snapshots) {
    assertFinite(snapshot.ts, 'snapshot.ts');
    assertFinite(snapshot.hourlyRate, 'snapshot.hourlyRate');

    if (snapshot.ts >= windowStartTs && snapshot.ts <= windowEndTs) {
      const y = snapshot.hourlyRate - compensation;
      const t = sum + y;
      compensation = t - sum - y;
      sum = t;
      count += 1;
    }
  }

  if (count === 0) {
    return {
      averageHourlyRate: null,
      averageDailyRate: null,
      averageApr: null,
      count: 0,
      windowHours,
      windowStartTs,
      windowEndTs,
    };
  }

  const averageHourlyRate = normalizeZero(sum / count);
  const averageDailyRate = normalizeZero(averageHourlyRate * HOURS_PER_DAY);
  const averageApr = computeFundingApr(averageHourlyRate);

  return {
    averageHourlyRate,
    averageDailyRate,
    averageApr,
    count,
    windowHours,
    windowStartTs,
    windowEndTs,
  };
}
