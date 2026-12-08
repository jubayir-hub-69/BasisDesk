import { describe, expect, it } from 'vitest';
import {
  COINGECKO_FUNDING_PERCENT_DIVISOR,
  coingeckoFundingRateToFraction,
  computeDailyFundingUsd,
  computeFundingApr,
  computeTrailingAverageHourlyRate,
  DEFAULT_TRAILING_WINDOW_HOURS,
  DEFAULT_VENUE_FUNDING_INTERVAL_HOURS,
  MS_PER_HOUR,
  normalizeCoinGeckoFundingRate,
  normalizeFundingRate,
  toHourlyFundingRate,
} from '@/lib/math';

describe('Step 1 — Funding Normalizer (src/lib/math/funding.ts)', () => {
  describe('toHourlyFundingRate, computeDailyFundingUsd, computeFundingApr', () => {
    it('normalizes 1h Hyperliquid and 8h Binance/Bybit rates to identical hourly/daily/APR values', () => {
      const ts = 1_750_000_000_000;
      const hl = normalizeFundingRate({
        venue: 'hyperliquid',
        rawRatePerPeriod: 0.0000125,
        ts,
      });
      const binance = normalizeFundingRate({
        venue: 'binance',
        rawRatePerPeriod: 0.0001, // 8 * 0.0000125
        ts,
      });
      const bybit = normalizeFundingRate({
        venue: 'bybit',
        rawRatePerPeriod: 0.0001,
        ts,
      });

      expect(hl.intervalHours).toBe(1);
      expect(binance.intervalHours).toBe(8);
      expect(bybit.intervalHours).toBe(8);

      for (const normalized of [hl, binance, bybit]) {
        expect(normalized.hourlyRate).toBeCloseTo(0.0000125, 12);
        expect(normalized.dailyRate).toBeCloseTo(0.0003, 12);
        expect(normalized.apr).toBeCloseTo(0.1095, 12);
        expect(normalized.ts).toBe(ts);
      }

      expect(computeDailyFundingUsd(10_000, hl.hourlyRate)).toBeCloseTo(3.0, 12);
      expect(computeFundingApr(hl.hourlyRate)).toBeCloseTo(0.1095, 12);
    });

    it('supports API-supplied custom fundingIntervalHours (e.g. 4h Binance altcoin funding)', () => {
      const binance4h = normalizeFundingRate({
        venue: 'binance',
        rawRatePerPeriod: 0.0002,
        intervalHours: 4,
        ts: 1_750_000_000_000,
      });

      expect(binance4h.intervalHours).toBe(4);
      expect(binance4h.hourlyRate).toBeCloseTo(0.00005, 12);
      expect(binance4h.dailyRate).toBeCloseTo(0.0012, 12);
      expect(binance4h.apr).toBeCloseTo(0.438, 12);
      expect(DEFAULT_VENUE_FUNDING_INTERVAL_HOURS).toEqual({
        hyperliquid: 1,
        binance: 8,
        bybit: 8,
        pacifica: 1,
      });
    });

    it('preserves negative funding sign accurately (short pays long)', () => {
      const negHl = normalizeFundingRate({
        venue: 'hyperliquid',
        rawRatePerPeriod: -0.000025,
        intervalHours: 1,
        ts: 1_750_000_000_000,
      });
      const negBinance = normalizeFundingRate({
        venue: 'binance',
        rawRatePerPeriod: -0.0002,
        intervalHours: 8,
        ts: 1_750_000_000_000,
      });

      expect(negHl.hourlyRate).toBeCloseTo(-0.000025, 12);
      expect(negBinance.hourlyRate).toBeCloseTo(-0.000025, 12);
      expect(negHl.dailyRate).toBeCloseTo(-0.0006, 12);
      expect(negHl.apr).toBeCloseTo(-0.219, 12);
      expect(computeDailyFundingUsd(10_000, negHl.hourlyRate)).toBeCloseTo(-6.0, 12);
    });

    it('handles zero funding without producing -0', () => {
      const zero = normalizeFundingRate({
        venue: 'hyperliquid',
        rawRatePerPeriod: -0,
        ts: 1_750_000_000_000,
      });

      expect(Object.is(zero.rawRatePerPeriod, 0)).toBe(true);
      expect(Object.is(zero.hourlyRate, 0)).toBe(true);
      expect(Object.is(zero.dailyRate, 0)).toBe(true);
      expect(Object.is(zero.apr, 0)).toBe(true);
      expect(Object.is(computeDailyFundingUsd(10_000, -0), 0)).toBe(true);
    });

    it('throws RangeError on non-positive interval T or non-finite inputs', () => {
      expect(() => toHourlyFundingRate(0.0001, 0)).toThrow(RangeError);
      expect(() => toHourlyFundingRate(0.0001, -8)).toThrow(RangeError);
      expect(() => toHourlyFundingRate(Number.NaN, 1)).toThrow(RangeError);
      expect(() => toHourlyFundingRate(Number.POSITIVE_INFINITY, 1)).toThrow(RangeError);
      expect(() => computeDailyFundingUsd(-100, 0.00001)).toThrow(RangeError);
      expect(() => computeFundingApr(Number.NaN)).toThrow(RangeError);
    });
  });

  describe('CoinGecko percentage-point funding_rate conversion', () => {
    it('converts CoinGecko funding_rate percentage points to decimal fraction (/ 100)', () => {
      expect(COINGECKO_FUNDING_PERCENT_DIVISOR).toBe(100);
      // Live Day-1 observation: Binance (Futures) SOLUSDT funding_rate = -0.000598 (%)
      expect(coingeckoFundingRateToFraction(-0.000598)).toBeCloseTo(-0.00000598, 12);
      expect(coingeckoFundingRateToFraction(0.01)).toBeCloseTo(0.0001, 12);
      expect(Object.is(coingeckoFundingRateToFraction(-0), 0)).toBe(true);
    });

    it('normalizes CoinGecko funding_rate with explicit venue intervalHours (8h SOL vs 4h JUP/kBONK/WIF)', () => {
      const ts = 1_796_572_554_000;

      // SOL Binance 8h: funding_rate = -0.000598 (%) -> raw fraction = -0.00000598 per 8h
      const solBinance = normalizeCoinGeckoFundingRate({
        venue: 'binance',
        coingeckoFundingRatePctPoints: -0.000598,
        intervalHours: 8,
        ts,
      });
      expect(solBinance.intervalHours).toBe(8);
      expect(solBinance.rawRatePerPeriod).toBeCloseTo(-0.00000598, 12);
      expect(solBinance.hourlyRate).toBeCloseTo(-0.00000598 / 8, 15);
      expect(solBinance.apr).toBeCloseTo((-0.00000598 / 8) * 24 * 365, 12);

      // JUP Bybit 4h: funding_rate = 0.005 (%) -> raw fraction = 0.00005 per 4h -> h = 0.0000125 -> 10.95% APR
      const jupBybit4h = normalizeCoinGeckoFundingRate({
        venue: 'bybit',
        coingeckoFundingRatePctPoints: 0.005,
        intervalHours: 4,
        ts,
      });
      expect(jupBybit4h.intervalHours).toBe(4);
      expect(jupBybit4h.rawRatePerPeriod).toBeCloseTo(0.00005, 12);
      expect(jupBybit4h.hourlyRate).toBeCloseTo(0.0000125, 12);
      expect(jupBybit4h.apr).toBeCloseTo(0.1095, 12);
    });

    it('rejects non-finite CoinGecko funding rates or non-positive intervalHours', () => {
      expect(() => coingeckoFundingRateToFraction(Number.NaN)).toThrow(RangeError);
      expect(() =>
        normalizeCoinGeckoFundingRate({
          venue: 'binance',
          coingeckoFundingRatePctPoints: 0.01,
          intervalHours: 0,
        }),
      ).toThrow(RangeError);
    });
  });

  describe('computeTrailingAverageHourlyRate', () => {
    const nowTs = 1_750_000_000_000;

    it('returns null and count 0 when snapshots array is empty (never invents data)', () => {
      const result = computeTrailingAverageHourlyRate([], DEFAULT_TRAILING_WINDOW_HOURS, nowTs);
      expect(result.averageHourlyRate).toBeNull();
      expect(result.averageDailyRate).toBeNull();
      expect(result.averageApr).toBeNull();
      expect(result.count).toBe(0);
      expect(result.windowHours).toBe(168);
      expect(result.windowEndTs).toBe(nowTs);
      expect(result.windowStartTs).toBe(nowTs - 168 * MS_PER_HOUR);
    });

    it('returns null and count 0 when all snapshots fall outside the trailing window', () => {
      const snapshots = [
        { ts: nowTs - 169 * MS_PER_HOUR, hourlyRate: 0.00002 },
        { ts: nowTs + 1, hourlyRate: 0.00003 },
      ];
      const result = computeTrailingAverageHourlyRate(snapshots, 168, nowTs);
      expect(result.averageHourlyRate).toBeNull();
      expect(result.count).toBe(0);
    });

    it('computes exact trailing 7-day (168h) mean with inclusive boundaries and excludes out-of-window rows', () => {
      const snapshots = [
        // Outside (1 ms before window start) — must be excluded
        { ts: nowTs - 168 * MS_PER_HOUR - 1, hourlyRate: 0.999 },
        // Exactly at window start — included
        { ts: nowTs - 168 * MS_PER_HOUR, hourlyRate: 0.00001 },
        // Inside window (negative rate)
        { ts: nowTs - 84 * MS_PER_HOUR, hourlyRate: -0.000005 },
        // Inside window
        { ts: nowTs - 1 * MS_PER_HOUR, hourlyRate: 0.00002 },
        // Exactly at window end — included
        { ts: nowTs, hourlyRate: 0.000025 },
        // Future (1 ms after nowTs) — excluded
        { ts: nowTs + 1, hourlyRate: -0.999 },
      ];

      const result = computeTrailingAverageHourlyRate(snapshots, 168, nowTs);
      // Mean of [0.00001, -0.000005, 0.00002, 0.000025] = 0.00005 / 4 = 0.0000125
      expect(result.count).toBe(4);
      expect(result.averageHourlyRate).toBeCloseTo(0.0000125, 12);
      expect(result.averageDailyRate).toBeCloseTo(0.0003, 12);
      expect(result.averageApr).toBeCloseTo(0.1095, 12);
    });

    it('computes accurate mean over 168 hourly samples without floating-point drift', () => {
      const snapshots = Array.from({ length: 168 }, (_, i) => ({
        ts: nowTs - i * MS_PER_HOUR,
        hourlyRate: 0.0000125,
      }));
      const result = computeTrailingAverageHourlyRate(snapshots, 168, nowTs);
      expect(result.count).toBe(168);
      expect(result.averageHourlyRate).toBeCloseTo(0.0000125, 15);
      expect(result.averageApr).toBeCloseTo(0.1095, 12);
    });

    it('throws RangeError if windowHours <= 0 or any snapshot contains non-finite numbers', () => {
      expect(() => computeTrailingAverageHourlyRate([], 0, nowTs)).toThrow(RangeError);
      expect(() =>
        computeTrailingAverageHourlyRate([{ ts: nowTs, hourlyRate: Number.NaN }], 168, nowTs),
      ).toThrow(RangeError);
    });
  });
});
