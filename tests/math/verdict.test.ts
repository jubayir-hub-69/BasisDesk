import { describe, expect, it } from 'vitest';
import {
  BASISDESK_VERDICT_DISCLAIMER,
  computeCarryMetricsForRate,
  computeSpotRoundTripFromBps,
  computeTotalFriction,
  evaluateCarryVerdict,
} from '@/lib/math';

describe('Step 5 — Verdict Engine (src/lib/math/verdict.ts)', () => {
  const positiveHourlyRate = 0.0000125; // 10.95% APR

  describe('metadata and legal disclaimer requirements', () => {
    it('always marks computedBy = BasisDesk and includes non-CoinGecko, non-advice disclaimer', () => {
      const verdict = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        breakevenDays: 11,
        fundingPercentile30d: 60,
        oiChange24hPct: 5,
      });

      expect(verdict.computedBy).toBe('BasisDesk');
      expect(verdict.disclaimer).toBe(BASISDESK_VERDICT_DISCLAIMER);
      expect(verdict.disclaimer).toMatch(/BasisDesk/i);
      expect(verdict.disclaimer).toMatch(/not by CoinGecko/i);
      expect(verdict.disclaimer).toMatch(/not financial advice/i);
    });
  });

  describe('all 4 verdict rules', () => {
    it('Rule 1 — NO CARRY when trailing 7-day avg hourly rate is negative, zero, or null', () => {
      const negVerdict = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: -0.000004794520547945, // ~ -4.20% APR
        breakevenDays: null,
        fundingPercentile30d: 10,
        oiChange24hPct: 2,
      });
      expect(negVerdict.label).toBe('NO CARRY');
      expect(negVerdict.ruleFired).toContain('7-day avg funding <= 0');
      expect(negVerdict.ruleFired).toContain('-4.20% APR');

      const zeroVerdict = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: 0,
        breakevenDays: null,
        fundingPercentile30d: 50,
        oiChange24hPct: 0,
      });
      expect(zeroVerdict.label).toBe('NO CARRY');
      expect(zeroVerdict.ruleFired).toContain('0.00% APR');

      const nullVerdict = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: null,
        breakevenDays: null,
        fundingPercentile30d: null,
        oiChange24hPct: null,
      });
      expect(nullVerdict.label).toBe('NO CARRY');
      expect(nullVerdict.ruleFired).toContain('unavailable');
    });

    it('Rule 2 — SQUEEZE DANGER when 30d funding percentile > 95 OR 24h OI change > 25%', () => {
      const pctTrigger = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        breakevenDays: 8,
        fundingPercentile30d: 97.4,
        oiChange24hPct: 10,
      });
      expect(pctTrigger.label).toBe('SQUEEZE DANGER');
      expect(pctTrigger.ruleFired).toContain('97.4th');
      expect(pctTrigger.ruleFired).toContain('> 95th');
      expect(pctTrigger.details.squeezeReasons).toHaveLength(1);

      const oiTrigger = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        breakevenDays: 8,
        fundingPercentile30d: 72,
        oiChange24hPct: 31.5,
      });
      expect(oiTrigger.label).toBe('SQUEEZE DANGER');
      expect(oiTrigger.ruleFired).toContain('+31.5%');
      expect(oiTrigger.ruleFired).toContain('> +25%');
      expect(oiTrigger.details.squeezeReasons).toHaveLength(1);

      const bothTrigger = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        breakevenDays: 8,
        fundingPercentile30d: 98.2,
        oiChange24hPct: 40.0,
      });
      expect(bothTrigger.label).toBe('SQUEEZE DANGER');
      expect(bothTrigger.details.squeezeReasons).toHaveLength(2);
      expect(bothTrigger.ruleFired).toContain('98.2th');
      expect(bothTrigger.ruleFired).toContain('+40.0%');
    });

    it('Rule 3 — HIGH FRICTION when breakevenDays > 14 or null', () => {
      const highFriction = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        breakevenDays: 18.4,
        fundingPercentile30d: 65,
        oiChange24hPct: 8,
      });
      expect(highFriction.label).toBe('HIGH FRICTION');
      expect(highFriction.ruleFired).toBe('Breakeven 18.4 days exceeds 14-day threshold');

      const nullBreakeven = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        breakevenDays: null,
        fundingPercentile30d: 65,
        oiChange24hPct: 8,
      });
      expect(nullBreakeven.label).toBe('HIGH FRICTION');
      expect(nullBreakeven.ruleFired).toContain('Breakeven unavailable');
    });

    it('Rule 4 — VIABLE CARRY when 7d avg funding > 0, breakevenDays <= 14, and no squeeze flag', () => {
      const viable = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        breakevenDays: 11.0,
        fundingPercentile30d: 75,
        oiChange24hPct: 12,
      });
      expect(viable.label).toBe('VIABLE CARRY');
      expect(viable.ruleFired).toBe(
        'Positive 7d funding (10.95% APR), 11.0d breakeven <= 14d, no squeeze flag',
      );

      // Also viable when optional squeeze metrics are null (not triggered)
      const viableWithNullRiskMetrics = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        breakevenDays: 11.0,
        fundingPercentile30d: null,
        oiChange24hPct: null,
      });
      expect(viableWithNullRiskMetrics.label).toBe('VIABLE CARRY');
    });
  });

  describe('exact boundary conditions', () => {
    it('treats breakeven 14.0 days as VIABLE CARRY and 14.01 days as HIGH FRICTION', () => {
      const atBoundary = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        breakevenDays: 14.0,
        fundingPercentile30d: 95.0,
        oiChange24hPct: 25.0,
      });
      expect(atBoundary.label).toBe('VIABLE CARRY');

      const aboveBoundary = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        breakevenDays: 14.01,
        fundingPercentile30d: 95.0,
        oiChange24hPct: 25.0,
      });
      expect(aboveBoundary.label).toBe('HIGH FRICTION');
      // Ensures formatting shows 14.01 rather than confusingly rounding to 14.0
      expect(aboveBoundary.ruleFired).toContain('14.01 days');
    });

    it('treats 95.0 percentile as safe and 95.1 percentile as SQUEEZE DANGER', () => {
      const at95 = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        breakevenDays: 10,
        fundingPercentile30d: 95.0,
        oiChange24hPct: 25.0,
      });
      expect(at95.label).toBe('VIABLE CARRY');

      const at95Point1 = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        breakevenDays: 10,
        fundingPercentile30d: 95.1,
        oiChange24hPct: 10.0,
      });
      expect(at95Point1.label).toBe('SQUEEZE DANGER');
      expect(at95Point1.ruleFired).toContain('95.1th');
    });

    it('treats +25.0% OI change as safe and +25.01% OI change as SQUEEZE DANGER (respects custom threshold)', () => {
      const at25 = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        breakevenDays: 10,
        fundingPercentile30d: 50,
        oiChange24hPct: 25.0,
      });
      expect(at25.label).toBe('VIABLE CARRY');

      const above25 = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        breakevenDays: 10,
        fundingPercentile30d: 50,
        oiChange24hPct: 25.01,
      });
      expect(above25.label).toBe('SQUEEZE DANGER');
      expect(above25.ruleFired).toContain('+25.01%');

      const customThreshold = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        breakevenDays: 10,
        fundingPercentile30d: 50,
        oiChange24hPct: 18,
        oiChangeThresholdPct: 15,
      });
      expect(customThreshold.label).toBe('SQUEEZE DANGER');
    });
  });

  describe('strict rule precedence', () => {
    it('NO CARRY overrides SQUEEZE DANGER and HIGH FRICTION', () => {
      const verdict = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: -0.00001,
        breakevenDays: 30,
        fundingPercentile30d: 99.5,
        oiChange24hPct: 60,
      });
      expect(verdict.label).toBe('NO CARRY');
    });

    it('SQUEEZE DANGER overrides HIGH FRICTION when funding is positive', () => {
      const verdict = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        breakevenDays: 28,
        fundingPercentile30d: 96.2,
        oiChange24hPct: 5,
      });
      expect(verdict.label).toBe('SQUEEZE DANGER');
    });
  });

  describe('end-to-end Worked Example pipeline', () => {
    it('evaluates Worked Example (N=10000, L=2, h=0.0000125, 20bps spot RT) as VIABLE CARRY', () => {
      const spotCostUsd = computeSpotRoundTripFromBps(10_000, 20);
      const friction = computeTotalFriction({ notionalUsd: 10_000, spotCostUsd });
      const carry = computeCarryMetricsForRate({
        notionalUsd: 10_000,
        leverage: 2,
        hourlyRate: 0.0000125,
        totalFrictionUsd: friction.totalFrictionUsd,
      });

      const verdict = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: carry.hourlyRate,
        breakevenDays: carry.breakevenDays,
        fundingPercentile30d: 68,
        oiChange24hPct: 4.5,
      });

      expect(verdict.label).toBe('VIABLE CARRY');
      expect(verdict.ruleFired).toBe(
        'Positive 7d funding (10.95% APR), 11.0d breakeven <= 14d, no squeeze flag',
      );
      expect(verdict.computedBy).toBe('BasisDesk');
    });
  });

  describe('Sprint 1 risk gates (horizon, live flip, hurdle rate, low liquidity, spot risk gate)', () => {
    it('gates breakeven exceeding a 7-day holding horizon out of VIABLE CARRY', () => {
      const verdict = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        breakevenDays: 11.0,
        horizonDays: 7,
        fundingPercentile30d: 60,
        oiChange24hPct: 5,
      });

      expect(verdict.label).toBe('HIGH FRICTION');
      expect(verdict.ruleFired).toContain('7-day hold horizon');
    });

    it('flags CAUTION · FLIPPING when 7d avg is positive but live funding rate is <= 0', () => {
      const verdict = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        currentHourlyRate: -0.00000292,
        breakevenDays: 8.5,
        horizonDays: 30,
        fundingPercentile30d: 45,
        oiChange24hPct: 3,
      });

      expect(verdict.label).toBe('CAUTION · FLIPPING');
      expect(verdict.ruleFired).toContain('Live funding flipped negative');
    });

    it('gates trades whose annualized RoC falls below the USDC hurdle rate', () => {
      const verdict = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        currentHourlyRate: positiveHourlyRate,
        breakevenDays: 10.0,
        horizonDays: 30,
        annualizedRoc: 0.015, // 1.50% < 4.0% USDC hurdle
        minAnnualizedRocPct: 4.0,
        fundingPercentile30d: 50,
        oiChange24hPct: 2,
      });

      expect(verdict.label).toBe('HIGH FRICTION');
      expect(verdict.ruleFired).toContain('below 4.0% USDC hurdle');
    });

    it('flags LOW LIQUIDITY when Hyperliquid L2 orderbook cannot fill requested notional', () => {
      const verdict = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        currentHourlyRate: positiveHourlyRate,
        breakevenDays: 9.0,
        fundingPercentile30d: 50,
        oiChange24hPct: 2,
        insufficientPerpDepth: true,
        availablePerpDepthUsd: 18_400,
        notionalUsd: 50_000,
      });

      expect(verdict.label).toBe('LOW LIQUIDITY');
      expect(verdict.ruleFired).toContain('Insufficient Hyperliquid L2 depth');
      expect(verdict.ruleFired).toContain('$18,400');
    });

    it('flags SPOT RISK GATE ahead of LOW LIQUIDITY and HIGH FRICTION', () => {
      const verdict = evaluateCarryVerdict({
        trailing7dAvgHourlyRate: positiveHourlyRate,
        currentHourlyRate: positiveHourlyRate,
        breakevenDays: 5.0,
        fundingPercentile30d: 50,
        oiChange24hPct: 2,
        spotRiskReasons: ['Active freeze authority', 'GT Score 42.0 < 60'],
      });

      expect(verdict.label).toBe('SPOT RISK GATE');
      expect(verdict.ruleFired).toContain('Active freeze authority');
      expect(verdict.ruleFired).toContain('GT Score 42.0 < 60');
    });
  });
});
