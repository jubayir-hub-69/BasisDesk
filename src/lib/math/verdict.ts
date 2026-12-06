import type { VerdictLabel } from '@/lib/types';
import { computeFundingApr } from './funding';

export const DEFAULT_MAX_BREAKEVEN_DAYS = 14;
export const DEFAULT_FUNDING_PERCENTILE_THRESHOLD = 95;
export const DEFAULT_OI_CHANGE_24H_THRESHOLD_PCT = 25;

export const BASISDESK_VERDICT_DISCLAIMER =
  'Verdicts are computed exclusively by BasisDesk from public market data, not by CoinGecko, and are for informational purposes only — not financial advice.';

export interface VerdictInput {
  /** Trailing 7-day average hourly funding rate (fraction/hr). Null means insufficient data -> NO CARRY. */
  trailing7dAvgHourlyRate: number | null;
  /** Breakeven days computed from trailing 7-day avg funding rate, or null if non-positive daily funding. */
  breakevenDays: number | null;
  /** Empirical 30-day percentile (0..100) of current funding rate, or null if unavailable. */
  fundingPercentile30d: number | null;
  /** 24-hour open interest change in percentage points (e.g. 28.5 for +28.5%), or null if unavailable. */
  oiChange24hPct: number | null;
  /** Optional override for breakeven threshold in days (default: 14). */
  maxBreakevenDays?: number;
  /** Optional override for 30-day funding percentile squeeze threshold (default: 95). */
  fundingPercentileThreshold?: number;
  /** Optional override for 24-hour OI surge squeeze threshold in pct points (default: 25). */
  oiChangeThresholdPct?: number;
}

export interface VerdictDetails {
  trailing7dAvgHourlyRate: number | null;
  trailing7dAprPct: number | null;
  breakevenDays: number | null;
  maxBreakevenDays: number;
  fundingPercentile30d: number | null;
  fundingPercentileThreshold: number;
  oiChange24hPct: number | null;
  oiChangeThresholdPct: number;
  squeezeReasons: string[];
}

export interface CarryVerdict {
  label: VerdictLabel;
  ruleFired: string;
  details: VerdictDetails;
  computedBy: 'BasisDesk';
  disclaimer: string;
}

function assertFiniteOptional(value: number | null, name: string): void {
  if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) {
    throw new RangeError(`${name} must be a finite number or null, received ${String(value)}`);
  }
}

function assertPositive(value: number, name: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number > 0, received ${String(value)}`);
  }
}

/**
 * Format a numeric value cleanly relative to a threshold so a boundary trigger
 * like `14.01 > 14` never displays ambiguously as `14.0`.
 */
function formatNearThreshold(value: number, threshold: number): string {
  const oneDec = value.toFixed(1);
  if (value > threshold && Number(oneDec) <= threshold) {
    return value.toFixed(2);
  }
  return oneDec;
}

function formatOrdinalPercentile(value: number, threshold: number): string {
  const formatted = formatNearThreshold(value, threshold);
  return `${formatted}th`;
}

function formatSignedPct(value: number, threshold?: number): string {
  const formatted = threshold !== undefined ? formatNearThreshold(value, threshold) : value.toFixed(1);
  return value >= 0 ? `+${formatted}%` : `${formatted}%`;
}

/**
 * Evaluate the deterministic BasisDesk Carry Verdict with strict rule precedence:
 *   1. NO CARRY: trailing 7-day avg hourly rate is null or <= 0
 *   2. SQUEEZE DANGER: (fundingPercentile30d !== null && fundingPercentile30d > 95)
 *                      OR (oiChange24hPct !== null && oiChange24hPct > oiChangeThresholdPct)
 *   3. HIGH FRICTION: breakevenDays === null || breakevenDays > 14
 *   4. VIABLE CARRY: positive 7-day avg funding, breakevenDays <= 14, and no squeeze flag
 */
export function evaluateCarryVerdict(input: VerdictInput): CarryVerdict {
  assertFiniteOptional(input.trailing7dAvgHourlyRate, 'trailing7dAvgHourlyRate');
  assertFiniteOptional(input.breakevenDays, 'breakevenDays');
  assertFiniteOptional(input.fundingPercentile30d, 'fundingPercentile30d');
  assertFiniteOptional(input.oiChange24hPct, 'oiChange24hPct');

  const maxBreakevenDays = input.maxBreakevenDays ?? DEFAULT_MAX_BREAKEVEN_DAYS;
  const fundingPercentileThreshold =
    input.fundingPercentileThreshold ?? DEFAULT_FUNDING_PERCENTILE_THRESHOLD;
  const oiChangeThresholdPct = input.oiChangeThresholdPct ?? DEFAULT_OI_CHANGE_24H_THRESHOLD_PCT;

  assertPositive(maxBreakevenDays, 'maxBreakevenDays');
  assertPositive(fundingPercentileThreshold, 'fundingPercentileThreshold');
  assertPositive(oiChangeThresholdPct, 'oiChangeThresholdPct');

  const trailing7dAprPct =
    input.trailing7dAvgHourlyRate !== null
      ? computeFundingApr(input.trailing7dAvgHourlyRate) * 100
      : null;

  const squeezeReasons: string[] = [];
  if (
    input.fundingPercentile30d !== null &&
    input.fundingPercentile30d > fundingPercentileThreshold
  ) {
    squeezeReasons.push(
      `Current funding at ${formatOrdinalPercentile(input.fundingPercentile30d, fundingPercentileThreshold)} 30d percentile (> ${fundingPercentileThreshold}th)`,
    );
  }
  if (input.oiChange24hPct !== null && input.oiChange24hPct > oiChangeThresholdPct) {
    squeezeReasons.push(
      `24h open interest surged ${formatSignedPct(input.oiChange24hPct, oiChangeThresholdPct)} (> +${oiChangeThresholdPct}%)`,
    );
  }

  const details: VerdictDetails = {
    trailing7dAvgHourlyRate: input.trailing7dAvgHourlyRate,
    trailing7dAprPct,
    breakevenDays: input.breakevenDays,
    maxBreakevenDays,
    fundingPercentile30d: input.fundingPercentile30d,
    fundingPercentileThreshold,
    oiChange24hPct: input.oiChange24hPct,
    oiChangeThresholdPct,
    squeezeReasons,
  };

  // Precedence 1: NO CARRY
  if (input.trailing7dAvgHourlyRate === null) {
    return {
      label: 'NO CARRY',
      ruleFired: '7-day avg funding unavailable (no trailing funding history)',
      details,
      computedBy: 'BasisDesk',
      disclaimer: BASISDESK_VERDICT_DISCLAIMER,
    };
  }

  if (input.trailing7dAvgHourlyRate <= 0) {
    const aprFormatted = `${(trailing7dAprPct ?? 0).toFixed(2)}% APR`;
    return {
      label: 'NO CARRY',
      ruleFired: `7-day avg funding <= 0 (${aprFormatted})`,
      details,
      computedBy: 'BasisDesk',
      disclaimer: BASISDESK_VERDICT_DISCLAIMER,
    };
  }

  // Precedence 2: SQUEEZE DANGER
  if (squeezeReasons.length > 0) {
    return {
      label: 'SQUEEZE DANGER',
      ruleFired: squeezeReasons.join(' and '),
      details,
      computedBy: 'BasisDesk',
      disclaimer: BASISDESK_VERDICT_DISCLAIMER,
    };
  }

  // Precedence 3: HIGH FRICTION
  if (input.breakevenDays === null) {
    return {
      label: 'HIGH FRICTION',
      ruleFired: `Breakeven unavailable (cannot recover friction within ${maxBreakevenDays}-day threshold)`,
      details,
      computedBy: 'BasisDesk',
      disclaimer: BASISDESK_VERDICT_DISCLAIMER,
    };
  }

  if (input.breakevenDays > maxBreakevenDays) {
    const beFormatted = formatNearThreshold(input.breakevenDays, maxBreakevenDays);
    return {
      label: 'HIGH FRICTION',
      ruleFired: `Breakeven ${beFormatted} days exceeds ${maxBreakevenDays}-day threshold`,
      details,
      computedBy: 'BasisDesk',
      disclaimer: BASISDESK_VERDICT_DISCLAIMER,
    };
  }

  // Precedence 4: VIABLE CARRY
  const aprFormatted = `${(trailing7dAprPct ?? 0).toFixed(2)}% APR`;
  const beFormatted = input.breakevenDays.toFixed(1);
  return {
    label: 'VIABLE CARRY',
    ruleFired: `Positive 7d funding (${aprFormatted}), ${beFormatted}d breakeven <= ${maxBreakevenDays}d, no squeeze flag`,
    details,
    computedBy: 'BasisDesk',
    disclaimer: BASISDESK_VERDICT_DISCLAIMER,
  };
}
