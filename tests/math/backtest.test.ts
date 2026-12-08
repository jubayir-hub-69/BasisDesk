import { describe, expect, it } from 'vitest';
import {
  BASISDESK_BACKTEST_DISCLAIMER,
  runHistoricalCarryBacktest,
} from '@/lib/math';
import type { FundingSnapshotRow } from '@/lib/types';

const HOUR_MS = 3_600_000;
const BASE_TS = Date.UTC(2026, 10, 1, 0, 0, 0);

function makeRows(rates: readonly number[]): FundingSnapshotRow[] {
  return rates.map((hourlyRate, idx) => ({
    asset: 'PUMP',
    venue: 'hyperliquid',
    ts: BASE_TS + idx * HOUR_MS,
    ratePerPeriod: hourlyRate,
    intervalHours: 1,
    hourlyRate,
    openInterestUsd: 35_000_000,
  }));
}

describe('Sprint 3 — 30-Day Real Historical Carry Backtest (src/lib/math/backtest.ts)', () => {
  it('simulates hour-by-hour realized carry PnL, RoC, breakeven hour, win rate, and attribution', () => {
    // 720 hours (30 days) at +0.0000125/hr (10.95% APR) on $10,000 @ 2x ($15,000 capital)
    // Hourly funding = $0.125/hr -> 720 * 0.125 = $90.00 gross funding
    // Total friction = $30.00 -> breaks even at hour 240 (10.0 days), net PnL = +$60.00
    const history = makeRows(Array.from({ length: 720 }, () => 0.0000125));
    const res = runHistoricalCarryBacktest({
      notionalUsd: 10_000,
      leverage: 2,
      totalFrictionUsd: 30,
      history,
    });

    expect(res.hoursSimulated).toBe(720);
    expect(res.daysSimulated).toBe(30);
    expect(res.capitalRequiredUsd).toBe(15_000);
    expect(res.grossFundingUsd).toBeCloseTo(90.0, 8);
    expect(res.netPnlUsd).toBeCloseTo(60.0, 8);
    expect(res.returnOnCapital).toBeCloseTo(60 / 15_000, 10);
    expect(res.annualizedRoc).toBeCloseTo((60 / 15_000) * (365 / 30), 10);
    expect(res.historicalBreakevenHours).toBe(240);
    expect(res.positiveHours).toBe(720);
    expect(res.positiveHourWinRatePct).toBeCloseTo(100, 10);
    expect(res.maxDrawdownUsd).toBe(0);
    expect(res.computedBy).toBe('BasisDesk');
    expect(res.disclaimer).toBe(BASISDESK_BACKTEST_DISCLAIMER);
  });

  it('captures exact peak-to-trough max drawdown and squeeze hours during mixed regimes', () => {
    // 10 positive hours (+$1.00/hr = +$10), then 4 negative hours (-$2.00/hr = -$8 drawdown),
    // then 6 positive hours (+$1.00/hr = +$6) + 1 extreme spike hour (+$10)
    const rates = [
      ...Array.from({ length: 10 }, () => 0.0001),
      ...Array.from({ length: 4 }, () => -0.0002),
      ...Array.from({ length: 6 }, () => 0.0001),
      0.001,
    ];
    const res = runHistoricalCarryBacktest({
      notionalUsd: 10_000,
      leverage: 2,
      totalFrictionUsd: 5,
      history: makeRows(rates),
    });

    expect(res.positiveHours).toBe(17);
    expect(res.negativeHours).toBe(4);
    expect(res.positiveHourWinRatePct).toBeCloseTo((17 / 21) * 100, 6);
    expect(res.maxDrawdownUsd).toBeCloseTo(-8.0, 8);
    expect(res.maxDrawdownPct).toBeCloseTo((-8 / 15_000) * 100, 8);
    expect(res.squeezeHoursCount).toBeGreaterThanOrEqual(1);
    expect(res.grossFundingUsd).toBeCloseTo(10 - 8 + 6 + 10, 8);
    expect(res.netPnlUsd).toBeCloseTo(13.0, 8);
  });

  it('handles empty history cleanly without fabricating equity points', () => {
    const res = runHistoricalCarryBacktest({
      notionalUsd: 10_000,
      leverage: 2,
      totalFrictionUsd: 25,
      history: [],
    });

    expect(res.hoursSimulated).toBe(0);
    expect(res.points).toEqual([]);
    expect(res.historicalBreakevenHours).toBeNull();
  });
});
