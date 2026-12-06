import { describe, expect, it } from 'vitest';
import {
  computeBreakevenDays,
  computeCapitalRequiredUsd,
  computeCarryAnalysis,
  computeCarryMetricsForRate,
  computeSpotRoundTripFromBps,
  computeTotalFriction,
  DEFAULT_PERP_SLIPPAGE,
  HYPERLIQUID_TAKER_FEE,
} from '@/lib/math';

describe('Step 3 — Breakeven, Net Yield & Return on Capital (src/lib/math/carry.ts)', () => {
  describe('Worked Example EXACT match', () => {
    it('matches every worked example output to full precision', () => {
      // Worked Example inputs:
      // N = 10000, L = 2, h = 0.0000125, spot RT = 20 bps ($20),
      // f_taker = 0.00045, s_perp = 0.0002 ($13 perp), C_fixed = 0
      const notionalUsd = 10_000;
      const leverage = 2;
      const hourlyRate = 0.0000125;

      const spotCostUsd = computeSpotRoundTripFromBps(notionalUsd, 20);
      expect(spotCostUsd).toBeCloseTo(20.0, 12);

      const friction = computeTotalFriction({
        notionalUsd,
        spotCostUsd,
        perpFeeRate: HYPERLIQUID_TAKER_FEE,
        orderBookSlippageRate: null, // uses DEFAULT_PERP_SLIPPAGE = 0.0002
        fixedCostUsd: 0,
      });

      expect(friction.perpSlippageRate).toBe(DEFAULT_PERP_SLIPPAGE);
      expect(friction.perpSlippageSource).toBe('assumption_2bps');
      expect(friction.spotCostUsd).toBeCloseTo(20.0, 12);
      expect(friction.perpTotalUsd).toBeCloseTo(13.0, 12);
      expect(friction.totalFrictionUsd).toBeCloseTo(33.0, 12);

      const carry = computeCarryMetricsForRate({
        notionalUsd,
        leverage,
        hourlyRate,
        totalFrictionUsd: friction.totalFrictionUsd,
        horizonDays: 30,
      });

      // D = $3.00
      expect(carry.dailyFundingUsd).toBeCloseTo(3.0, 12);
      // APR = 10.95% (0.1095)
      expect(carry.fundingApr).toBeCloseTo(0.1095, 12);
      // t_BE = 11 days
      expect(carry.breakevenDays).toBeCloseTo(11.0, 12);
      // Net(30) = $57.00
      expect(carry.grossCarryUsd).toBeCloseTo(90.0, 12);
      expect(carry.netCarryUsd).toBeCloseTo(57.0, 12);
      // K = $15,000
      expect(carry.capitalRequiredUsd).toBeCloseTo(15_000, 12);
      // Return(30) = 0.0038 (0.38%)
      expect(carry.returnOnCapital).toBeCloseTo(0.0038, 12);
      // Annualized ROC = 0.0038 * (365 / 30) = 0.0462333333... (~4.62%)
      expect(carry.annualizedRoc).toBeCloseTo(0.0038 * (365 / 30), 12);
      expect(carry.annualizedRoc * 100).toBeCloseTo(4.62, 2);
    });
  });

  describe('non-positive funding and breakeven edge cases', () => {
    it('returns null breakevenDays when daily funding is zero or negative (never NaN/Infinity/negative)', () => {
      expect(computeBreakevenDays(33, 0)).toBeNull();
      expect(computeBreakevenDays(33, -3)).toBeNull();
      expect(computeBreakevenDays(0, 0)).toBeNull();

      const negCarry = computeCarryMetricsForRate({
        notionalUsd: 10_000,
        leverage: 2,
        hourlyRate: -0.0000125,
        totalFrictionUsd: 33,
        horizonDays: 30,
      });

      expect(negCarry.dailyFundingUsd).toBeCloseTo(-3.0, 12);
      expect(negCarry.breakevenDays).toBeNull();
      expect(negCarry.netCarryUsd).toBeCloseTo(-123.0, 12);
      expect(negCarry.returnOnCapital).toBeCloseTo(-123 / 15_000, 12);
    });

    it('clamps breakevenDays at 0 if net friction is zero or negative under positive funding', () => {
      expect(computeBreakevenDays(0, 3)).toBe(0);
      expect(computeBreakevenDays(-2, 3)).toBe(0);
    });
  });

  describe('computeCarryAnalysis (trailing 7-day primary vs current side-by-side)', () => {
    it('computes primary trailing 7d metrics and side-by-side current-rate metrics independently', () => {
      const analysis = computeCarryAnalysis({
        notionalUsd: 10_000,
        leverage: 2,
        totalFrictionUsd: 33,
        trailing7dAvgHourlyRate: 0.0000125, // $3/day, 11d BE
        currentHourlyRate: 0.000025, // $6/day, 5.5d BE
        horizonDays: 30,
      });

      expect(analysis.capitalRequiredUsd).toBe(15_000);
      expect(analysis.trailing7d).not.toBeNull();
      expect(analysis.current).not.toBeNull();

      expect(analysis.trailing7d!.dailyFundingUsd).toBeCloseTo(3.0, 12);
      expect(analysis.trailing7d!.breakevenDays).toBeCloseTo(11.0, 12);
      expect(analysis.trailing7d!.netCarryUsd).toBeCloseTo(57.0, 12);

      expect(analysis.current!.dailyFundingUsd).toBeCloseTo(6.0, 12);
      expect(analysis.current!.breakevenDays).toBeCloseTo(5.5, 12);
      expect(analysis.current!.netCarryUsd).toBeCloseTo(147.0, 12);
    });

    it('returns null trailing7d when 7-day average history is unavailable while still showing current', () => {
      const analysis = computeCarryAnalysis({
        notionalUsd: 10_000,
        leverage: 3,
        totalFrictionUsd: 33,
        trailing7dAvgHourlyRate: null,
        currentHourlyRate: 0.0000125,
      });

      expect(analysis.capitalRequiredUsd).toBeCloseTo(13_333.333333333334, 10);
      expect(analysis.trailing7d).toBeNull();
      expect(analysis.current).not.toBeNull();
      expect(analysis.current!.breakevenDays).toBeCloseTo(11.0, 12);
    });

    it('validates invalid notional, leverage, and horizon inputs', () => {
      expect(() => computeCapitalRequiredUsd(0, 2)).toThrow(RangeError);
      expect(() => computeCapitalRequiredUsd(10_000, 0)).toThrow(RangeError);
      expect(() =>
        computeCarryMetricsForRate({
          notionalUsd: 10_000,
          leverage: 2,
          hourlyRate: 0.00001,
          totalFrictionUsd: 33,
          horizonDays: 0,
        }),
      ).toThrow(RangeError);
    });
  });
});
