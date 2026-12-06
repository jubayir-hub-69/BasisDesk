import { describe, expect, it } from 'vitest';
import type { MarginTier } from '@/lib/types';
import {
  buildFlatMarginTier,
  computeMarginTopUpUsd,
  computeShortLiquidationPriceRiseFraction,
  computeStressTable,
  parseHyperliquidMarginTables,
  parseHyperliquidMarginTiers,
  type RawHyperliquidMarginTableTuple,
  resolveHyperliquidAssetMarginTiers,
  resolveMaintenanceMarginRate,
  resolveMarginTier,
} from '@/lib/math';

describe('Step 4 — Liquidation Stress Engine (src/lib/math/stress.ts)', () => {
  describe('Liquidation Stress Table EXACT match (N = 10000, m = 0.025)', () => {
    const table = computeStressTable({
      notionalUsd: 10_000,
      maintenanceMarginRate: 0.025,
      leverages: [2, 3, 5],
      shocks: [0.2, 0.4],
    });

    it('matches 2x leverage row: x_liq ~ 46.34% (46.3%), T(+20%) = $0, T(+40%) = $0', () => {
      const row2x = table[0];
      expect(row2x.leverage).toBe(2);
      expect(row2x.initialMarginUsd).toBe(5_000);
      expect(row2x.capitalRequiredUsd).toBe(15_000);

      expect(row2x.liquidationPriceRiseFraction).toBeCloseTo(1.5 / 1.025 - 1, 12);
      expect(row2x.liquidationPriceRisePct).toBeCloseTo(46.3414634146, 6);
      expect(Number(row2x.liquidationPriceRisePct.toFixed(1))).toBe(46.3);

      expect(row2x.shocks[0].shockFraction).toBe(0.2);
      expect(row2x.shocks[0].marginTopUpUsd).toBe(0);
      expect(row2x.shocks[0].liquidatedWithoutTopUp).toBe(false);

      expect(row2x.shocks[1].shockFraction).toBe(0.4);
      expect(row2x.shocks[1].marginTopUpUsd).toBe(0);
      expect(row2x.shocks[1].liquidatedWithoutTopUp).toBe(false);
    });

    it('matches 3x leverage row: x_liq ~ 30.08% (30.1%), T(+20%) = $0, T(+40%) ~ $1,016.67 ($1,017)', () => {
      const row3x = table[1];
      expect(row3x.leverage).toBe(3);
      expect(row3x.initialMarginUsd).toBeCloseTo(3_333.3333333333335, 10);

      expect(row3x.liquidationPriceRiseFraction).toBeCloseTo((1 + 1 / 3) / 1.025 - 1, 12);
      expect(row3x.liquidationPriceRisePct).toBeCloseTo(30.081300813, 6);
      expect(Number(row3x.liquidationPriceRisePct.toFixed(1))).toBe(30.1);

      expect(row3x.shocks[0].marginTopUpUsd).toBe(0);
      expect(row3x.shocks[0].liquidatedWithoutTopUp).toBe(false);

      expect(row3x.shocks[1].marginTopUpUsd).toBeCloseTo(1_016.6666666666667, 8);
      expect(Math.round(row3x.shocks[1].marginTopUpUsd)).toBe(1_017);
      expect(row3x.shocks[1].liquidatedWithoutTopUp).toBe(true);
    });

    it('matches 5x leverage row: x_liq ~ 17.07% (17.1%), T(+20%) = $300, T(+40%) = $2,350', () => {
      const row5x = table[2];
      expect(row5x.leverage).toBe(5);
      expect(row5x.initialMarginUsd).toBe(2_000);

      expect(row5x.liquidationPriceRiseFraction).toBeCloseTo(1.2 / 1.025 - 1, 12);
      expect(row5x.liquidationPriceRisePct).toBeCloseTo(17.0731707317, 6);
      expect(Number(row5x.liquidationPriceRisePct.toFixed(1))).toBe(17.1);

      expect(row5x.shocks[0].marginTopUpUsd).toBeCloseTo(300, 10);
      expect(row5x.shocks[0].liquidatedWithoutTopUp).toBe(true);

      expect(row5x.shocks[1].marginTopUpUsd).toBeCloseTo(2_350, 10);
      expect(row5x.shocks[1].liquidatedWithoutTopUp).toBe(true);
    });

    it('matches direct helper functions independently', () => {
      expect(computeShortLiquidationPriceRiseFraction(5, 0.025)).toBeCloseTo(0.1707317073, 10);
      expect(computeMarginTopUpUsd(10_000, 5, 0.025, 0.2)).toBeCloseTo(300, 10);
      expect(computeMarginTopUpUsd(10_000, 5, 0.025, 0.4)).toBeCloseTo(2_350, 10);
      expect(computeMarginTopUpUsd(10_000, 2, 0.025, 0.4)).toBe(0);
    });
  });

  describe('resolveMaintenanceMarginRate & parseHyperliquidMarginTiers', () => {
    it('parses raw Hyperliquid marginTables tiers with m = 1 / (2 * maxLeverage)', () => {
      const parsed = parseHyperliquidMarginTiers([
        { lowerBound: '5000000', maxLeverage: 10 },
        { lowerBound: '0', maxLeverage: 20 },
        { lowerBound: '25000000', maxLeverage: 5 },
      ]);

      expect(parsed).toEqual([
        { lowerBoundUsd: 0, maxLeverage: 20, maintenanceMarginRate: 0.025 },
        { lowerBoundUsd: 5_000_000, maxLeverage: 10, maintenanceMarginRate: 0.05 },
        { lowerBoundUsd: 25_000_000, maxLeverage: 5, maintenanceMarginRate: 0.1 },
      ]);
    });

    it('selects the exact tier for arbitrary unsorted marginTiers without mutating input', () => {
      const tiers: MarginTier[] = [
        { lowerBoundUsd: 50_000, maxLeverage: 10, maintenanceMarginRate: 0.05 },
        { lowerBoundUsd: 0, maxLeverage: 20, maintenanceMarginRate: 0.025 },
        { lowerBoundUsd: 500_000, maxLeverage: 5, maintenanceMarginRate: 0.1 },
      ];
      const originalOrder = tiers.map((t) => t.lowerBoundUsd);

      expect(resolveMaintenanceMarginRate(1_000, tiers)).toBe(0.025);
      expect(resolveMaintenanceMarginRate(49_999.99, tiers)).toBe(0.025);
      expect(resolveMaintenanceMarginRate(50_000, tiers)).toBe(0.05);
      expect(resolveMaintenanceMarginRate(499_999, tiers)).toBe(0.05);
      expect(resolveMaintenanceMarginRate(500_000, tiers)).toBe(0.1);
      expect(resolveMarginTier(1_000_000, tiers).maxLeverage).toBe(5);

      // Confirm caller's array was never mutated
      expect(tiers.map((t) => t.lowerBoundUsd)).toEqual(originalOrder);
    });

    it('throws RangeError on empty tiers, uncovered notional, or invalid maintenanceMarginRate', () => {
      expect(() => resolveMaintenanceMarginRate(10_000, [])).toThrow(RangeError);
      expect(() =>
        resolveMaintenanceMarginRate(50, [
          { lowerBoundUsd: 100, maxLeverage: 20, maintenanceMarginRate: 0.025 },
        ]),
      ).toThrow(RangeError);
      expect(() => computeShortLiquidationPriceRiseFraction(2, 0)).toThrow(RangeError);
      expect(() => computeShortLiquidationPriceRiseFraction(2, 1)).toThrow(RangeError);
    });
  });

  describe('live Hyperliquid meta.marginTables tuples & WIF flat-tier fallback', () => {
    // Exact nested tuple structure observed live in docs/day1-findings.md:65-74
    const liveMarginTables: RawHyperliquidMarginTableTuple[] = [
      [50, { description: '', marginTiers: [{ lowerBound: '0.0', maxLeverage: 50 }] }],
      [
        51,
        {
          description: 'tiered 10x',
          marginTiers: [
            { lowerBound: '0.0', maxLeverage: 10 },
            { lowerBound: '3000000.0', maxLeverage: 5 },
          ],
        },
      ],
      [
        52,
        {
          description: 'tiered 10x (2)',
          marginTiers: [
            { lowerBound: '0.0', maxLeverage: 10 },
            { lowerBound: '20000000.0', maxLeverage: 5 },
          ],
        },
      ],
      [
        54,
        {
          description: 'tiered 20x (2)',
          marginTiers: [
            { lowerBound: '0.0', maxLeverage: 20 },
            { lowerBound: '70000000.0', maxLeverage: 10 },
          ],
        },
      ],
    ];

    it('parses nested meta.marginTables tuples for SOL (#54), JUP (#51), and kBONK (#52)', () => {
      const tableMap = parseHyperliquidMarginTables(liveMarginTables);
      expect(tableMap.size).toBe(4);

      // SOL (#54): 2.5% base (< $70M), 5.0% >= $70M
      const solTiers = resolveHyperliquidAssetMarginTiers({
        marginTableId: 54,
        maxLeverage: 20,
        marginTables: liveMarginTables,
      });
      expect(solTiers).toEqual([
        { lowerBoundUsd: 0, maxLeverage: 20, maintenanceMarginRate: 0.025 },
        { lowerBoundUsd: 70_000_000, maxLeverage: 10, maintenanceMarginRate: 0.05 },
      ]);
      expect(resolveMaintenanceMarginRate(10_000, solTiers)).toBe(0.025);
      expect(resolveMaintenanceMarginRate(70_000_000, solTiers)).toBe(0.05);

      // JUP (#51): 5.0% base (< $3M), 10.0% >= $3M (also verified via pre-parsed Map)
      const jupTiers = resolveHyperliquidAssetMarginTiers({
        marginTableId: 51,
        maxLeverage: 10,
        marginTables: tableMap,
      });
      expect(resolveMaintenanceMarginRate(50_000, jupTiers)).toBe(0.05);
      expect(resolveMaintenanceMarginRate(3_000_000, jupTiers)).toBe(0.1);

      // kBONK (#52): 5.0% base (< $20M), 10.0% >= $20M
      const bonkTiers = resolveHyperliquidAssetMarginTiers({
        marginTableId: 52,
        maxLeverage: 10,
        marginTables: liveMarginTables,
      });
      expect(resolveMaintenanceMarginRate(50_000, bonkTiers)).toBe(0.05);
      expect(resolveMaintenanceMarginRate(20_000_000, bonkTiers)).toBe(0.1);
    });

    it('falls back to a flat tier derived from universe.maxLeverage when marginTableId is absent (WIF: m = 0.10)', () => {
      // WIF has marginTableId: 5, maxLeverage: 5, which is omitted from meta.marginTables [50..56]
      const wifTiers = resolveHyperliquidAssetMarginTiers({
        marginTableId: 5,
        maxLeverage: 5,
        marginTables: liveMarginTables,
      });

      expect(wifTiers).toEqual([
        { lowerBoundUsd: 0, maxLeverage: 5, maintenanceMarginRate: 0.1 },
      ]);
      expect(wifTiers).toEqual(buildFlatMarginTier(5));
      expect(resolveMaintenanceMarginRate(10_000, wifTiers)).toBe(0.1);
      expect(resolveMaintenanceMarginRate(50_000, wifTiers)).toBe(0.1);

      // Also falls back cleanly when marginTableId or marginTables is omitted
      expect(resolveHyperliquidAssetMarginTiers({ maxLeverage: 5 })).toEqual(wifTiers);

      // Verify downstream stress math with WIF m = 0.10 at 2x leverage:
      // x_liq = (1 + 0.5) / 1.1 - 1 = 0.36363636... (~36.4%)
      const wifStress = computeStressTable({
        notionalUsd: 10_000,
        maintenanceMarginRate: resolveMaintenanceMarginRate(10_000, wifTiers),
        leverages: [2],
        shocks: [0.2, 0.4],
      });
      expect(wifStress[0].liquidationPriceRiseFraction).toBeCloseTo(1.5 / 1.1 - 1, 12);
      expect(wifStress[0].shocks[0].marginTopUpUsd).toBe(0);
      expect(wifStress[0].shocks[1].liquidatedWithoutTopUp).toBe(true);
      expect(wifStress[0].shocks[1].marginTopUpUsd).toBeCloseTo(400, 10);
    });
  });
});
