import { describe, expect, it } from 'vitest';
import {
  BASISDESK_VERDICT_DISCLAIMER,
  computeCarryAnalysis,
  computeShortLiquidationPriceRiseFraction,
  computeTotalFriction,
  normalizeFundingRate,
} from '@/lib/math';
import {
  ASSETS,
  STANDARD_LEVERAGES,
  STANDARD_SIZES_USD,
  type AssetSymbol,
  type FundingSnapshotRow,
  type MarginTier,
  type QuoteSnapshotRow,
} from '@/lib/types';
import {
  buildCarryMatrixPayload,
  type BuildCarryMatrixInput,
} from '@/collector/matrix-builder';

const HOUR_MS = 3_600_000;
const NOW_MS = Date.UTC(2026, 11, 6, 17, 0, 0); // 2026-12-06T17:00:00Z

function makeHourlyHistory(
  asset: AssetSymbol,
  hourlyRate: number,
  hours: number,
  endTs: number = NOW_MS,
): FundingSnapshotRow[] {
  const rows: FundingSnapshotRow[] = [];
  for (let i = hours; i >= 1; i -= 1) {
    rows.push({
      asset,
      venue: 'hyperliquid',
      ts: endTs - i * HOUR_MS,
      ratePerPeriod: hourlyRate,
      intervalHours: 1,
      hourlyRate,
      openInterestUsd: 100_000_000,
    });
  }
  return rows;
}

function makeQuote(params: {
  asset: AssetSymbol;
  sizeUsd: number;
  side: 'buy' | 'sell';
  costBps: number;
  midPrice: number;
  ts: number;
  feeBps?: number | null;
  router?: string | null;
}): QuoteSnapshotRow {
  return {
    asset: params.asset,
    sizeUsd: params.sizeUsd,
    side: params.side,
    ts: params.ts,
    inAmount: '10000000000',
    outAmount: '160482498000',
    feeBps: params.feeBps ?? 2,
    router: params.router ?? 'metis',
    midPrice: params.midPrice,
    costBps: params.costBps,
  };
}

const SOL_TIERS: MarginTier[] = [
  { lowerBoundUsd: 0, maxLeverage: 20, maintenanceMarginRate: 0.025 },
  { lowerBoundUsd: 70_000_000, maxLeverage: 10, maintenanceMarginRate: 0.05 },
];

const JUP_TIERS: MarginTier[] = [
  { lowerBoundUsd: 0, maxLeverage: 10, maintenanceMarginRate: 0.05 },
  { lowerBoundUsd: 3_000_000, maxLeverage: 5, maintenanceMarginRate: 0.1 },
];

const BONK_TIERS: MarginTier[] = [
  { lowerBoundUsd: 0, maxLeverage: 10, maintenanceMarginRate: 0.05 },
  { lowerBoundUsd: 20_000_000, maxLeverage: 5, maintenanceMarginRate: 0.1 },
];

const WIF_FLAT_TIERS: MarginTier[] = [
  { lowerBoundUsd: 0, maxLeverage: 5, maintenanceMarginRate: 0.1 },
];

describe('Collector Matrix Builder (src/collector/matrix-builder.ts)', () => {
  it('wires real math, live margin tiers, L2 orderbook vs 2bps fallback, and all 4 verdicts accurately', () => {
    const cgTs = NOW_MS - 12_000;
    const hlTs = NOW_MS - 8_000;
    const jupTs = NOW_MS - 25_000;
    const pctTs = NOW_MS - 900_000;

    // SOL: positive 7d funding (0.0000125/hr -> 10.95% APR), 20 bps spot RT, L2 slippage -> VIABLE CARRY
    // JUP: positive 7d funding (0.000005/hr -> 4.38% APR), 45 bps spot RT -> breakeven > 14d -> HIGH FRICTION
    // BONK: negative 7d funding (-0.00008/hr) -> NO CARRY (even if OI surged +40%!)
    // WIF: positive 7d funding (0.00002/hr -> 17.52% APR), 97.5th percentile -> SQUEEZE DANGER, m=10%
    const input: BuildCarryMatrixInput = {
      nowMs: NOW_MS,
      sourceTimestamps: {
        coingecko: cgTs,
        hyperliquid: hlTs,
        jupiter: jupTs,
        percentile: pctTs,
      },
      spotMidPrices: {
        SOL: { priceUsd: 62.1, updatedAt: cgTs },
        JUP: { priceUsd: 0.2169, updatedAt: cgTs },
        BONK: { priceUsd: 0.000001895, updatedAt: cgTs },
        WIF: { priceUsd: 0.129, updatedAt: cgTs },
      },
      cgUnderlyings: {
        SOL: {
          id: 'solana',
          openInterestUsd: 3_884_096_845,
          oiChange1hPct: 1.26,
          oiChange24hPct: 11.37,
        },
        JUP: {
          id: 'jupiter-exchange-solana',
          openInterestUsd: 49_808_644,
          oiChange1hPct: 0.85,
          oiChange24hPct: 7.05,
        },
        BONK: {
          id: '1000bonk',
          openInterestUsd: 20_873_110,
          oiChange1hPct: -0.4,
          oiChange24hPct: 40.2,
        },
        WIF: {
          id: 'dogwifcoin',
          openInterestUsd: 43_191_425,
          oiChange1hPct: 2.53,
          oiChange24hPct: 12.1,
        },
      },
      cgDerivatives: {
        SOL: {
          hyperliquid: {
            symbol: 'SOL-USD',
            lastPrice: 62.26,
            indexPrice: 62.3,
            fundingRateFraction: 0.00001,
            openInterestUsd: 277_000_000,
          },
          binance: {
            symbol: 'SOLUSDT',
            lastPrice: 62.28,
            indexPrice: 62.3,
            fundingRateFraction: -0.00001,
            openInterestUsd: 641_421_569,
          },
        },
      },
      hlMeta: {
        SOL: { hyperliquidCoin: 'SOL', hyperliquidPriceScale: 1, marginTiers: SOL_TIERS },
        JUP: { hyperliquidCoin: 'JUP', hyperliquidPriceScale: 1, marginTiers: JUP_TIERS },
        BONK: { hyperliquidCoin: 'kBONK', hyperliquidPriceScale: 1000, marginTiers: BONK_TIERS },
        WIF: { hyperliquidCoin: 'WIF', hyperliquidPriceScale: 1, marginTiers: WIF_FLAT_TIERS },
      },
      hlAssetCtxs: {
        SOL: {
          coin: 'SOL',
          priceScale: 1,
          markPrice: 62.269,
          oraclePrice: 62.303,
          hourlyFundingRate: 0.0000071084,
          openInterestUsd: 277_005_739.98,
          updatedAt: hlTs,
        },
        JUP: {
          coin: 'JUP',
          priceScale: 1,
          markPrice: 0.21704,
          oraclePrice: 0.2172,
          hourlyFundingRate: 0.0000125,
          openInterestUsd: 6_618_904.36,
          updatedAt: hlTs,
        },
        BONK: {
          coin: 'kBONK',
          priceScale: 1000,
          markPrice: 0.000001894,
          oraclePrice: 0.000001897,
          hourlyFundingRate: -0.0001019491,
          openInterestUsd: 1_752_857.68,
          updatedAt: hlTs,
        },
        WIF: {
          coin: 'WIF',
          priceScale: 1,
          markPrice: 0.12911,
          oraclePrice: 0.12935,
          hourlyFundingRate: 0.000025,
          openInterestUsd: 2_116_357.95,
          updatedAt: hlTs,
        },
      },
      hlPredictedFundings: {
        SOL: {
          hyperliquid: normalizeFundingRate({
            venue: 'hyperliquid',
            rawRatePerPeriod: 0.0000071084,
            intervalHours: 1,
            ts: hlTs,
          }),
          binance: normalizeFundingRate({
            venue: 'binance',
            rawRatePerPeriod: -0.00001229,
            intervalHours: 8,
            ts: hlTs,
          }),
          bybit: normalizeFundingRate({
            venue: 'bybit',
            rawRatePerPeriod: -0.00015836,
            intervalHours: 8,
            ts: hlTs,
          }),
        },
        JUP: {
          hyperliquid: normalizeFundingRate({
            venue: 'hyperliquid',
            rawRatePerPeriod: 0.0000125,
            intervalHours: 1,
            ts: hlTs,
          }),
          binance: normalizeFundingRate({
            venue: 'binance',
            rawRatePerPeriod: -0.00007961,
            intervalHours: 4,
            ts: hlTs,
          }),
          bybit: normalizeFundingRate({
            venue: 'bybit',
            rawRatePerPeriod: 0.00005,
            intervalHours: 4,
            ts: hlTs,
          }),
        },
        BONK: {
          hyperliquid: normalizeFundingRate({
            venue: 'hyperliquid',
            rawRatePerPeriod: -0.0001005688,
            intervalHours: 1,
            ts: hlTs,
          }),
          binance: normalizeFundingRate({
            venue: 'binance',
            rawRatePerPeriod: -0.00026035,
            intervalHours: 4,
            ts: hlTs,
          }),
          bybit: normalizeFundingRate({
            venue: 'bybit',
            rawRatePerPeriod: -0.0002159,
            intervalHours: 4,
            ts: hlTs,
          }),
        },
        WIF: {
          hyperliquid: normalizeFundingRate({
            venue: 'hyperliquid',
            rawRatePerPeriod: 0.000025,
            intervalHours: 1,
            ts: hlTs,
          }),
          binance: normalizeFundingRate({
            venue: 'binance',
            rawRatePerPeriod: 0.00003852,
            intervalHours: 4,
            ts: hlTs,
          }),
          bybit: normalizeFundingRate({
            venue: 'bybit',
            rawRatePerPeriod: 0.00005,
            intervalHours: 4,
            ts: hlTs,
          }),
        },
      },
      hlL2SlippageRates: {
        // SOL has full orderbook depth at all 3 sizes
        SOL: { 1000: 0.000008, 10000: 0.000051, 50000: 0.000096 },
        // JUP lacks depth at $50k -> asset-level fallback flag, per-size exact!
        JUP: { 1000: 0.00012, 10000: 0.00025, 50000: null },
        BONK: { 1000: null, 10000: null, 50000: null },
        WIF: { 1000: 0.00015, 10000: 0.0003, 50000: 0.0005 },
      },
      jupiterQuotes: {
        SOL: {
          1000: {
            buy: makeQuote({ asset: 'SOL', sizeUsd: 1000, side: 'buy', costBps: 2.1, midPrice: 62.1, ts: jupTs - 2000 }),
            sell: makeQuote({ asset: 'SOL', sizeUsd: 1000, side: 'sell', costBps: 2.11, midPrice: 62.1, ts: jupTs - 1000 }),
          },
          10000: {
            buy: makeQuote({ asset: 'SOL', sizeUsd: 10000, side: 'buy', costBps: 3.3, midPrice: 62.1, ts: jupTs - 500 }),
            sell: makeQuote({ asset: 'SOL', sizeUsd: 10000, side: 'sell', costBps: 3.37, midPrice: 62.1, ts: jupTs }),
          },
          50000: {
            buy: makeQuote({ asset: 'SOL', sizeUsd: 50000, side: 'buy', costBps: 3.05, midPrice: 62.1, ts: jupTs }),
            sell: makeQuote({ asset: 'SOL', sizeUsd: 50000, side: 'sell', costBps: 3.13, midPrice: 62.1, ts: jupTs }),
          },
        },
        JUP: {
          1000: {
            buy: makeQuote({ asset: 'JUP', sizeUsd: 1000, side: 'buy', costBps: 22.5, midPrice: 0.2169, ts: jupTs }),
            sell: makeQuote({ asset: 'JUP', sizeUsd: 1000, side: 'sell', costBps: 22.5, midPrice: 0.2169, ts: jupTs }),
          },
          10000: {
            buy: makeQuote({ asset: 'JUP', sizeUsd: 10000, side: 'buy', costBps: 25.0, midPrice: 0.2169, ts: jupTs }),
            sell: makeQuote({ asset: 'JUP', sizeUsd: 10000, side: 'sell', costBps: 25.0, midPrice: 0.2169, ts: jupTs }),
          },
          50000: {
            buy: makeQuote({ asset: 'JUP', sizeUsd: 50000, side: 'buy', costBps: 40.0, midPrice: 0.2169, ts: jupTs }),
            sell: makeQuote({ asset: 'JUP', sizeUsd: 50000, side: 'sell', costBps: 40.0, midPrice: 0.2169, ts: jupTs }),
          },
        },
        BONK: {
          1000: {
            buy: makeQuote({ asset: 'BONK', sizeUsd: 1000, side: 'buy', costBps: 4, midPrice: 0.000001895, ts: jupTs }),
            sell: makeQuote({ asset: 'BONK', sizeUsd: 1000, side: 'sell', costBps: 4, midPrice: 0.000001895, ts: jupTs }),
          },
          10000: {
            buy: makeQuote({ asset: 'BONK', sizeUsd: 10000, side: 'buy', costBps: 8, midPrice: 0.000001895, ts: jupTs }),
            sell: makeQuote({ asset: 'BONK', sizeUsd: 10000, side: 'sell', costBps: 8, midPrice: 0.000001895, ts: jupTs }),
          },
          50000: {
            buy: makeQuote({ asset: 'BONK', sizeUsd: 50000, side: 'buy', costBps: 15, midPrice: 0.000001895, ts: jupTs }),
            sell: makeQuote({ asset: 'BONK', sizeUsd: 50000, side: 'sell', costBps: 15, midPrice: 0.000001895, ts: jupTs }),
          },
        },
        WIF: {
          1000: {
            buy: makeQuote({ asset: 'WIF', sizeUsd: 1000, side: 'buy', costBps: 5, midPrice: 0.129, ts: jupTs }),
            sell: makeQuote({ asset: 'WIF', sizeUsd: 1000, side: 'sell', costBps: 5, midPrice: 0.129, ts: jupTs }),
          },
          10000: {
            buy: makeQuote({ asset: 'WIF', sizeUsd: 10000, side: 'buy', costBps: 8, midPrice: 0.129, ts: jupTs }),
            sell: makeQuote({ asset: 'WIF', sizeUsd: 10000, side: 'sell', costBps: 8, midPrice: 0.129, ts: jupTs }),
          },
          50000: {
            buy: makeQuote({ asset: 'WIF', sizeUsd: 50000, side: 'buy', costBps: 14, midPrice: 0.129, ts: jupTs }),
            sell: makeQuote({ asset: 'WIF', sizeUsd: 50000, side: 'sell', costBps: 14, midPrice: 0.129, ts: jupTs }),
          },
        },
      },
      trailing7dFundingHistory: {
        SOL: makeHourlyHistory('SOL', 0.0000125, 168, NOW_MS),
        JUP: makeHourlyHistory('JUP', 0.000005, 168, NOW_MS),
        BONK: makeHourlyHistory('BONK', -0.00008, 168, NOW_MS),
        WIF: makeHourlyHistory('WIF', 0.00002, 168, NOW_MS),
      },
      percentiles30d: {
        SOL: { percentile: 62.5, sampleCount: 720, updatedAt: pctTs },
        JUP: { percentile: 54.0, sampleCount: 720, updatedAt: pctTs },
        BONK: { percentile: 5.2, sampleCount: 720, updatedAt: pctTs },
        WIF: { percentile: 97.5, sampleCount: 720, updatedAt: pctTs },
      },
    };

    const payload = buildCarryMatrixPayload(input);

    // Top-level metadata
    expect(payload.updatedAt).toBe(NOW_MS);
    expect(payload.stale).toBe(false);
    expect(payload.dataSource).toBe('redis');
    expect(payload.sourceTimestamps).toEqual({
      coingecko: cgTs,
      hyperliquid: hlTs,
      jupiter: jupTs,
      percentile: pctTs,
    });

    // All 4 assets, 3 sizes, 3 leverages populated
    for (const symbol of ASSETS) {
      expect(payload.assets[symbol]).toBeDefined();
      expect(payload.venues[symbol]?.hyperliquid).toBeDefined();
      expect(payload.venues[symbol]?.binance).toBeDefined();
      expect(payload.venues[symbol]?.bybit).toBeDefined();
      for (const size of STANDARD_SIZES_USD) {
        expect(payload.quotes[symbol]?.[size]).toBeDefined();
        for (const lev of STANDARD_LEVERAGES) {
          const v = payload.verdicts[symbol]?.[size]?.[lev];
          expect(v).toBeDefined();
          expect(v?.computedBy).toBe('BasisDesk');
          expect(v?.disclaimer).toBe(BASISDESK_VERDICT_DISCLAIMER);
        }
      }
    }

    // SOL exact math verification
    const solAsset = payload.assets.SOL!;
    expect(solAsset.basisBps).toBeCloseTo(((62.269 - 62.1) / 62.1) * 10_000, 10);
    expect(solAsset.oiChange1hPct).toBe(1.26);
    expect(solAsset.oiChange24hPct).toBe(11.37);
    expect(solAsset.perpSlippageSource).toBe('orderbook');
    expect(solAsset.perpSlippageSourceBySize).toEqual({
      1000: 'orderbook',
      10000: 'orderbook',
      50000: 'orderbook',
    });
    expect(solAsset.perpSlippageBpsBySize?.[10000]).toBeCloseTo(0.51, 8);
    expect(solAsset.hyperliquidCoin).toBe('SOL');
    expect(solAsset.hyperliquidPriceScale).toBe(1);

    const sol10kQuote = payload.quotes.SOL![10000]!;
    expect(sol10kQuote.roundTripCostBps).toBeCloseTo(6.67, 10);
    expect(sol10kQuote.roundTripCostUsd).toBeCloseTo(6.67, 10);
    expect(sol10kQuote.updatedAt).toBe(jupTs);

    const expectedSolFriction = computeTotalFriction({
      notionalUsd: 10_000,
      spotCostUsd: 6.67,
      orderBookSlippageRate: 0.000051,
    });
    const expectedSolCarry = computeCarryAnalysis({
      notionalUsd: 10_000,
      leverage: 2,
      totalFrictionUsd: expectedSolFriction.totalFrictionUsd,
      trailing7dAvgHourlyRate: 0.0000125,
      currentHourlyRate: 0.0000071084,
    });

    const sol10k2x = payload.verdicts.SOL![10000]![2]!;
    expect(sol10k2x.label).toBe('VIABLE CARRY');
    expect(sol10k2x.totalFrictionUsd).toBeCloseTo(expectedSolFriction.totalFrictionUsd, 10);
    expect(sol10k2x.spotCostUsd).toBeCloseTo(6.67, 10);
    expect(sol10k2x.perpFeeUsd).toBeCloseTo(9.0, 10);
    expect(sol10k2x.perpSlippageUsd).toBeCloseTo(1.02, 10);
    expect(sol10k2x.perpSlippageSource).toBe('orderbook');
    expect(sol10k2x.dailyFundingUsd).toBeCloseTo(expectedSolCarry.trailing7d!.dailyFundingUsd, 10);
    expect(sol10k2x.breakevenDays).toBeCloseTo(expectedSolCarry.trailing7d!.breakevenDays!, 10);
    expect(sol10k2x.net30dUsd).toBeCloseTo(expectedSolCarry.trailing7d!.netCarryUsd, 10);
    expect(sol10k2x.return30d).toBeCloseTo(expectedSolCarry.trailing7d!.returnOnCapital, 10);
    expect(sol10k2x.annualizedRoc).toBeCloseTo(expectedSolCarry.trailing7d!.annualizedRoc, 10);
    expect(sol10k2x.capitalRequiredUsd).toBe(15_000);
    expect(sol10k2x.trailing7dFundingApr).toBeCloseTo(0.1095, 10);
    expect(sol10k2x.currentFundingApr).toBeCloseTo(0.0000071084 * 24 * 365, 10);
    expect(sol10k2x.liquidationRisePct).toBeCloseTo(
      computeShortLiquidationPriceRiseFraction(2, 0.025) * 100,
      10,
    );

    // Cross-venue live intervals preserved: 8h on SOL Binance/Bybit, 4h on JUP/BONK/WIF Binance/Bybit
    expect(payload.venues.SOL!.binance!.current!.intervalHours).toBe(8);
    expect(payload.venues.JUP!.binance!.current!.intervalHours).toBe(4);
    expect(payload.venues.JUP!.bybit!.current!.intervalHours).toBe(4);
    expect(payload.venues.BONK!.binance!.current!.intervalHours).toBe(4);
    expect(payload.venues.WIF!.binance!.current!.intervalHours).toBe(4);
    expect(payload.venues.SOL!.binance!.openInterestUsd).toBe(641_421_569);

    // JUP: HIGH FRICTION + mixed L2 orderbook vs 2bps assumption per size
    expect(payload.assets.JUP!.perpSlippageSource).toBe('assumption_2bps');
    expect(payload.assets.JUP!.perpSlippageSourceBySize).toEqual({
      1000: 'orderbook',
      10000: 'orderbook',
      50000: 'assumption_2bps',
    });
    expect(payload.verdicts.JUP![10000]![2]!.perpSlippageSource).toBe('orderbook');
    expect(payload.verdicts.JUP![50000]![2]!.perpSlippageSource).toBe('assumption_2bps');
    expect(payload.verdicts.JUP![10000]![2]!.label).toBe('HIGH FRICTION');
    expect(payload.verdicts.JUP![10000]![2]!.ruleFired).toContain('exceeds 14-day threshold');

    // BONK: NO CARRY overrides SQUEEZE DANGER (+40.2% OI) + kBONK scale metadata preserved
    expect(payload.assets.BONK!.hyperliquidCoin).toBe('kBONK');
    expect(payload.assets.BONK!.hyperliquidPriceScale).toBe(1000);
    expect(payload.verdicts.BONK![10000]![2]!.label).toBe('NO CARRY');
    expect(payload.verdicts.BONK![10000]![2]!.breakevenDays).toBeNull();
    expect(payload.verdicts.BONK![10000]![2]!.perpSlippageSource).toBe('assumption_2bps');

    // WIF: SQUEEZE DANGER (97.5th percentile) + flat margin tier m = 10% (NEVER hardcoded 2.5%!)
    const wif10k2x = payload.verdicts.WIF![10000]![2]!;
    expect(wif10k2x.label).toBe('SQUEEZE DANGER');
    expect(wif10k2x.ruleFired).toContain('97.5th');
    expect(wif10k2x.liquidationRisePct).toBeCloseTo(
      computeShortLiquidationPriceRiseFraction(2, 0.1) * 100,
      10,
    );
    expect(payload.verdicts.WIF![10000]![5]!.liquidationRisePct).toBeCloseTo(
      computeShortLiquidationPriceRiseFraction(5, 0.1) * 100,
      10,
    );
  });

  it('preserves null without fabricating numbers when a Jupiter quote leg is missing', () => {
    const quoteTs = NOW_MS - 15_000;
    const payload = buildCarryMatrixPayload({
      nowMs: NOW_MS,
      spotMidPrices: { SOL: 62.1 },
      hlMeta: { SOL: { marginTiers: SOL_TIERS } },
      hlAssetCtxs: {
        SOL: {
          markPrice: 62.2,
          oraclePrice: 62.21,
          hourlyFundingRate: 0.000015,
          openInterestUsd: 250_000_000,
          updatedAt: NOW_MS - 5_000,
        },
      },
      trailing7dFundingHistory: {
        SOL: makeHourlyHistory('SOL', 0.000015, 168, NOW_MS),
      },
      jupiterQuotes: {
        SOL: {
          // Only buy leg present; sell leg failed transiently -> MUST NOT fabricate sell cost
          10000: {
            buy: makeQuote({ asset: 'SOL', sizeUsd: 10000, side: 'buy', costBps: 3.1, midPrice: 62.1, ts: quoteTs }),
            sell: null,
          },
        },
      },
    });

    const pair = payload.quotes.SOL![10000]!;
    expect(pair.buy).not.toBeNull();
    expect(pair.sell).toBeNull();
    expect(pair.roundTripCostBps).toBeNull();
    expect(pair.roundTripCostUsd).toBeNull();
    expect(pair.updatedAt).toBe(quoteTs);

    const verdict = payload.verdicts.SOL![10000]![2]!;
    expect(verdict.label).toBe('HIGH FRICTION');
    expect(verdict.ruleFired).toContain('Spot quote unavailable');
    expect(verdict.spotCostUsd).toBeNull();
    expect(verdict.totalFrictionUsd).toBeNull();
    expect(verdict.breakevenDays).toBeNull();
    expect(verdict.net30dUsd).toBeNull();
    expect(verdict.return30d).toBeNull();
    expect(verdict.annualizedRoc).toBeNull();
    // Real daily funding and stress liquidation still computed from real inputs
    expect(verdict.dailyFundingUsd).toBeCloseTo(10_000 * 0.000015 * 24, 10);
    expect(verdict.liquidationRisePct).toBeCloseTo(
      computeShortLiquidationPriceRiseFraction(2, 0.025) * 100,
      10,
    );
    expect(verdict.computedBy).toBe('BasisDesk');
    expect(verdict.disclaimer).toBe(BASISDESK_VERDICT_DISCLAIMER);
  });

  it('preserves liquidationRisePct = null when hl:meta marginTiers are absent (never hardcodes m)', () => {
    const payload = buildCarryMatrixPayload({
      nowMs: NOW_MS,
      spotMidPrices: { SOL: 62.1 },
      hlMeta: {}, // Missing hl:meta
      trailing7dFundingHistory: {
        SOL: makeHourlyHistory('SOL', 0.0000125, 168, NOW_MS),
      },
      jupiterQuotes: {
        SOL: {
          10000: {
            buy: makeQuote({ asset: 'SOL', sizeUsd: 10000, side: 'buy', costBps: 3, midPrice: 62.1, ts: NOW_MS }),
            sell: makeQuote({ asset: 'SOL', sizeUsd: 10000, side: 'sell', costBps: 3, midPrice: 62.1, ts: NOW_MS }),
          },
        },
      },
    });

    expect(payload.assets.SOL!.marginTiers).toEqual([]);
    expect(payload.verdicts.SOL![10000]![2]!.liquidationRisePct).toBeNull();
    expect(payload.verdicts.SOL![10000]![5]!.liquidationRisePct).toBeNull();
  });

  it('handles completely empty upstream snapshots honestly with nulls and NO CARRY verdicts', () => {
    const payload = buildCarryMatrixPayload({ nowMs: NOW_MS });

    expect(payload.updatedAt).toBe(NOW_MS);
    expect(payload.stale).toBe(false);
    expect(payload.dataSource).toBe('redis');
    expect(payload.sourceTimestamps).toEqual({
      coingecko: null,
      hyperliquid: null,
      jupiter: null,
      percentile: null,
    });

    for (const symbol of ASSETS) {
      const asset = payload.assets[symbol]!;
      expect(asset.spotMidPrice).toBeNull();
      expect(asset.perpMarkPrice).toBeNull();
      expect(asset.perpOraclePrice).toBeNull();
      expect(asset.basisBps).toBeNull();
      expect(asset.openInterestUsd).toBeNull();
      expect(asset.oiChange24hPct).toBeNull();
      expect(asset.fundingPercentile30d).toBeNull();
      expect(asset.marginTiers).toEqual([]);

      const v = payload.verdicts[symbol]![10000]![2]!;
      expect(v.label).toBe('NO CARRY');
      expect(v.ruleFired).toContain('unavailable');
      expect(v.totalFrictionUsd).toBeNull();
      expect(v.breakevenDays).toBeNull();
      expect(v.net30dUsd).toBeNull();
      expect(v.liquidationRisePct).toBeNull();
    }
  });

  it('strictly enforces the 7-day trailing window and preserves stale upstream timestamps', () => {
    const staleCgTs = NOW_MS - 300_000;
    const staleHlTs = NOW_MS - 240_000;
    const staleJupTs = NOW_MS - 180_000;
    const stalePctTs = NOW_MS - 3_500_000;

    // 10 rows older than 7 days (negative rate) + 10 rows inside 7 days (positive rate)
    const oldRows: FundingSnapshotRow[] = Array.from({ length: 10 }, (_, idx) => ({
      asset: 'SOL',
      venue: 'hyperliquid',
      ts: NOW_MS - (170 + idx) * HOUR_MS,
      ratePerPeriod: -0.001,
      intervalHours: 1,
      hourlyRate: -0.001,
      openInterestUsd: 100_000_000,
    }));
    const recentRows = makeHourlyHistory('SOL', 0.00002, 10, NOW_MS);

    const payload = buildCarryMatrixPayload({
      nowMs: NOW_MS,
      spotMidPrices: { SOL: { priceUsd: 62.0, updatedAt: staleCgTs } },
      hlAssetCtxs: {
        SOL: {
          markPrice: 62.05,
          oraclePrice: 62.04,
          hourlyFundingRate: 0.00002,
          openInterestUsd: 200_000_000,
          updatedAt: staleHlTs,
        },
      },
      jupiterQuotes: {
        SOL: {
          1000: {
            buy: makeQuote({ asset: 'SOL', sizeUsd: 1000, side: 'buy', costBps: 2, midPrice: 62, ts: staleJupTs }),
            sell: makeQuote({ asset: 'SOL', sizeUsd: 1000, side: 'sell', costBps: 2, midPrice: 62, ts: staleJupTs }),
          },
        },
      },
      percentiles30d: {
        SOL: { percentile: 50, sampleCount: 720, updatedAt: stalePctTs },
      },
      trailing7dFundingHistory: {
        SOL: [...oldRows, ...recentRows],
      },
    });

    // Only the 10 recent rows inside 168h window should be counted
    expect(payload.venues.SOL!.hyperliquid!.trailing7dSampleCount).toBe(10);
    expect(payload.venues.SOL!.hyperliquid!.trailing7dHourlyRate).toBeCloseTo(0.00002, 12);

    // Exact stale upstream timestamps preserved
    expect(payload.sourceTimestamps).toEqual({
      coingecko: staleCgTs,
      hyperliquid: staleHlTs,
      jupiter: staleJupTs,
      percentile: stalePctTs,
    });
    expect(payload.assets.SOL!.updatedAt).toBe(staleHlTs);
    expect(payload.quotes.SOL![1000]!.updatedAt).toBe(staleJupTs);
  });

  it('uses precomputed trailing7dAveragesByVenue without requiring raw funding history rows', () => {
    const payload = buildCarryMatrixPayload({
      nowMs: NOW_MS,
      spotMidPrices: { SOL: 62.1 },
      hlMeta: { SOL: { marginTiers: SOL_TIERS } },
      hlAssetCtxs: {
        SOL: {
          markPrice: 62.2,
          oraclePrice: 62.21,
          hourlyFundingRate: 0.0000125,
          openInterestUsd: 250_000_000,
          updatedAt: NOW_MS - 5_000,
        },
      },
      jupiterQuotes: {
        SOL: {
          10000: {
            buy: makeQuote({ asset: 'SOL', sizeUsd: 10000, side: 'buy', costBps: 3.0, midPrice: 62.1, ts: NOW_MS }),
            sell: makeQuote({ asset: 'SOL', sizeUsd: 10000, side: 'sell', costBps: 3.0, midPrice: 62.1, ts: NOW_MS }),
          },
        },
      },
      trailing7dAveragesByVenue: {
        SOL: {
          hyperliquid: { averageHourlyRate: 0.0000125, sampleCount: 168 },
          binance: { averageHourlyRate: 0.000015, sampleCount: 2016 },
          bybit: { averageHourlyRate: -0.00001, sampleCount: 2016 },
        },
      },
    });

    expect(payload.venues.SOL?.hyperliquid?.trailing7dSampleCount).toBe(168);
    expect(payload.venues.SOL?.hyperliquid?.trailing7dHourlyRate).toBeCloseTo(0.0000125, 12);
    expect(payload.venues.SOL?.hyperliquid?.trailing7dApr).toBeCloseTo(0.1095, 10);
    expect(payload.venues.SOL?.binance?.trailing7dSampleCount).toBe(2016);
    expect(payload.venues.SOL?.binance?.trailing7dHourlyRate).toBeCloseTo(0.000015, 12);
    expect(payload.venues.SOL?.bybit?.trailing7dSampleCount).toBe(2016);
    expect(payload.venues.SOL?.bybit?.trailing7dHourlyRate).toBeCloseTo(-0.00001, 12);
    expect(payload.verdicts.SOL?.[10000]?.[2]?.label).toBe('VIABLE CARRY');
  });
});
