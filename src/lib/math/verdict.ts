import type { VerdictLabel } from '@/lib/types';
import { computeFundingApr } from './funding';

export const DEFAULT_MAX_BREAKEVEN_DAYS = 14;
export const DEFAULT_FUNDING_PERCENTILE_THRESHOLD = 95;
export const DEFAULT_OI_CHANGE_24H_THRESHOLD_PCT = 25;
export const DEFAULT_HURDLE_RATE_PCT = 4.0;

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
  /** Optional live current hourly funding rate; if <= 0 while 7d avg > 0, flags CAUTION · FLIPPING. */
  currentHourlyRate?: number | null;
  /** Optional user-selected holding horizon in days (caps effective breakeven threshold to <= horizonDays). */
  horizonDays?: number;
  /** Optional annualized return on total capital as a decimal fraction (e.g. 0.085 for 8.5%). */
  annualizedRoc?: number | null;
  /** Optional minimum risk-free hurdle rate in percentage points (e.g. 4.0 for 4.0% USDC benchmark). */
  minAnnualizedRocPct?: number | null;
  /** True when live Hyperliquid L2 orderbook cannot fill the requested notional size. */
  insufficientPerpDepth?: boolean;
  /** Available Hyperliquid L2 orderbook USD depth (for transparent ruleFired messaging). */
  availablePerpDepthUsd?: number | null;
  /** Requested notional USD (for transparent LOW LIQUIDITY ruleFired messaging). */
  notionalUsd?: number | null;
  /** Optional CoinGecko on-chain spot safety gate failures (active mint/freeze, low GT score, high concentration). */
  spotRiskReasons?: readonly string[];
  /** Optional override for breakeven threshold in days (default: min(14, horizonDays)). */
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
 *   2. SQUEEZE DANGER: (fundingPercentile30d > 95) OR (oiChange24hPct > +25%)
 *   3. SPOT RISK GATE: on-chain spot safety gate failed (active mint/freeze, GT score < 60, top-10 ex-LP > 60%)
 *   4. LOW LIQUIDITY: live Hyperliquid L2 orderbook cannot fill requested notional size
 *   5. HIGH FRICTION: breakevenDays === null || breakevenDays > min(14, horizonDays)
 *                     OR (minAnnualizedRocPct set && annualizedRoc < hurdle)
 *   6. CAUTION · FLIPPING: trailing 7d avg > 0 but live current funding rate <= 0
 *   7. VIABLE CARRY: positive 7d & live funding, fillable depth, breakeven <= horizon & 14d, no risk flags
 */
export function evaluateCarryVerdict(input: VerdictInput): CarryVerdict {
  assertFiniteOptional(input.trailing7dAvgHourlyRate, 'trailing7dAvgHourlyRate');
  assertFiniteOptional(input.breakevenDays, 'breakevenDays');
  assertFiniteOptional(input.fundingPercentile30d, 'fundingPercentile30d');
  assertFiniteOptional(input.oiChange24hPct, 'oiChange24hPct');
  if (input.currentHourlyRate !== undefined) {
    assertFiniteOptional(input.currentHourlyRate, 'currentHourlyRate');
  }
  if (input.annualizedRoc !== undefined) {
    assertFiniteOptional(input.annualizedRoc, 'annualizedRoc');
  }
  if (input.minAnnualizedRocPct !== undefined && input.minAnnualizedRocPct !== null) {
    if (
      typeof input.minAnnualizedRocPct !== 'number' ||
      !Number.isFinite(input.minAnnualizedRocPct) ||
      input.minAnnualizedRocPct < 0
    ) {
      throw new RangeError(
        `minAnnualizedRocPct must be a finite number >= 0, received ${String(input.minAnnualizedRocPct)}`,
      );
    }
  }
  if (input.horizonDays !== undefined) {
    assertPositive(input.horizonDays, 'horizonDays');
  }

  const defaultThreshold =
    input.horizonDays !== undefined
      ? Math.min(DEFAULT_MAX_BREAKEVEN_DAYS, input.horizonDays)
      : DEFAULT_MAX_BREAKEVEN_DAYS;
  const maxBreakevenDays =
    input.maxBreakevenDays !== undefined
      ? input.horizonDays !== undefined
        ? Math.min(input.maxBreakevenDays, input.horizonDays)
        : input.maxBreakevenDays
      : defaultThreshold;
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

  // Precedence 3: SPOT RISK GATE (CoinGecko on-chain contract / concentration safety)
  const spotRiskReasons = (input.spotRiskReasons ?? []).filter((r) => r.trim().length > 0);
  if (spotRiskReasons.length > 0) {
    return {
      label: 'SPOT RISK GATE',
      ruleFired: spotRiskReasons.join('; '),
      details,
      computedBy: 'BasisDesk',
      disclaimer: BASISDESK_VERDICT_DISCLAIMER,
    };
  }

  // Precedence 4: LOW LIQUIDITY (thin Hyperliquid L2 orderbook cannot fill notional)
  if (input.insufficientPerpDepth) {
    const depthNote =
      typeof input.availablePerpDepthUsd === 'number' &&
      Number.isFinite(input.availablePerpDepthUsd)
        ? ` ($${Math.round(input.availablePerpDepthUsd).toLocaleString('en-US')} book depth` +
          (typeof input.notionalUsd === 'number' && Number.isFinite(input.notionalUsd)
            ? ` < $${Math.round(input.notionalUsd).toLocaleString('en-US')} notional)`
            : ')')
        : '';
    return {
      label: 'LOW LIQUIDITY',
      ruleFired: `Insufficient Hyperliquid L2 depth to fill notional${depthNote}`,
      details,
      computedBy: 'BasisDesk',
      disclaimer: BASISDESK_VERDICT_DISCLAIMER,
    };
  }

  // Precedence 5: HIGH FRICTION (breakeven > min(14, horizonDays) or below risk-free hurdle)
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
    const limitLabel =
      input.horizonDays !== undefined && input.horizonDays < DEFAULT_MAX_BREAKEVEN_DAYS
        ? `${maxBreakevenDays}-day hold horizon`
        : `${maxBreakevenDays}-day threshold`;
    return {
      label: 'HIGH FRICTION',
      ruleFired: `Breakeven ${beFormatted} days exceeds ${limitLabel}`,
      details,
      computedBy: 'BasisDesk',
      disclaimer: BASISDESK_VERDICT_DISCLAIMER,
    };
  }

  if (
    input.minAnnualizedRocPct !== undefined &&
    input.minAnnualizedRocPct !== null &&
    input.minAnnualizedRocPct > 0 &&
    input.annualizedRoc !== undefined &&
    input.annualizedRoc !== null
  ) {
    const rocPct = input.annualizedRoc * 100;
    if (rocPct < input.minAnnualizedRocPct) {
      return {
        label: 'HIGH FRICTION',
        ruleFired: `Annualized RoC (${rocPct.toFixed(2)}%) is below ${input.minAnnualizedRocPct.toFixed(1)}% USDC hurdle`,
        details,
        computedBy: 'BasisDesk',
        disclaimer: BASISDESK_VERDICT_DISCLAIMER,
      };
    }
  }

  // Precedence 6: CAUTION · FLIPPING (positive 7d average, but live funding rate flipped <= 0)
  if (
    input.currentHourlyRate !== undefined &&
    input.currentHourlyRate !== null &&
    input.currentHourlyRate <= 0
  ) {
    const liveAprPct = computeFundingApr(input.currentHourlyRate) * 100;
    const avgAprFormatted = `${(trailing7dAprPct ?? 0).toFixed(2)}% APR`;
    return {
      label: 'CAUTION · FLIPPING',
      ruleFired: `Live funding flipped negative (${liveAprPct.toFixed(2)}% APR) vs +${avgAprFormatted} 7d avg`,
      details,
      computedBy: 'BasisDesk',
      disclaimer: BASISDESK_VERDICT_DISCLAIMER,
    };
  }

  // Precedence 7: VIABLE CARRY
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
