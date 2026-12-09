import { describe, expect, it } from 'vitest';
import { computeBalancedPercentageShares } from '@/components/asset/CostWaterfall';
import {
  computeJupiterImpliedMidPair,
  computeSpotLegCostFromQuote,
  computeSpotRoundTripCostUsd,
  computeSpotRoundTripFromBps,
  computeSpotRoundTripFromQuotes,
  computeTotalFriction,
  DEFAULT_PERP_SLIPPAGE,
  estimateOrderBookDepthAndImpact,
  estimateOrderBookSlippageBps,
  estimateRoundTripAverageSlippageRate,
  HYPERLIQUID_MAKER_FEE,
  HYPERLIQUID_TAKER_FEE,
} from '@/lib/math';

describe('Step 2 — Total Friction / Net-Cost Engine (src/lib/math/friction.ts)', () => {
  describe('fee and slippage constants', () => {
    it('exports exact Hyperliquid base-tier fees and 2 bps default slippage assumption', () => {
      expect(HYPERLIQUID_TAKER_FEE).toBe(0.00045);
      expect(HYPERLIQUID_MAKER_FEE).toBe(0.00015);
      expect(DEFAULT_PERP_SLIPPAGE).toBe(0.0002);
    });
  });

  describe('Jupiter Swap V2 spot quote friction (no fee double-counting)', () => {
    it('computes buy and sell leg costs against CoinGecko mid price without adding Jupiter feeBps a second time', () => {
      const midPrice = 200; // $200/SOL
      const notionalUsd = 10_000;

      // Buy $10,000 USDC -> SOL. Ideal at mid = 50.00 SOL.
      // Jupiter Swap V2 quote returns 49.95 SOL (already includes Jupiter platform feeBps = 5 + AMM fee/impact).
      // Effective value = 49.95 * 200 = $9,990 => costUsd = $10.00 (10 bps).
      const buyLegWithoutFeeMeta = computeSpotLegCostFromQuote({
        side: 'buy',
        notionalUsd,
        inAmountDecimal: 10_000,
        outAmountDecimal: 49.95,
        midPrice,
      });

      const buyLegWithFeeMeta = computeSpotLegCostFromQuote({
        side: 'buy',
        notionalUsd,
        inAmountDecimal: 10_000,
        outAmountDecimal: 49.95,
        midPrice,
        reportedJupiterFeeBps: 5, // Must NEVER be added on top!
      });

      expect(buyLegWithoutFeeMeta.costUsd).toBeCloseTo(10.0, 10);
      expect(buyLegWithoutFeeMeta.costBps).toBeCloseTo(10.0, 10);
      expect(buyLegWithoutFeeMeta.feeIncludedInQuote).toBe(true);

      // Identical cost whether reportedJupiterFeeBps is supplied or not (proves zero double-counting)
      expect(buyLegWithFeeMeta.costUsd).toBe(buyLegWithoutFeeMeta.costUsd);
      expect(buyLegWithFeeMeta.costBps).toBe(buyLegWithoutFeeMeta.costBps);
      expect(buyLegWithFeeMeta.reportedJupiterFeeBps).toBe(5);

      // Sell 50.00 SOL (reference value = $10,000 at mid) -> Jupiter returns $9,990 USDC.
      // costUsd = $10.00 (10 bps), even with reportedJupiterFeeBps = 5.
      const sellLeg = computeSpotLegCostFromQuote({
        side: 'sell',
        notionalUsd,
        inAmountDecimal: 50,
        outAmountDecimal: 9_990,
        midPrice,
        reportedJupiterFeeBps: 5,
      });

      expect(sellLeg.referenceValueUsd).toBeCloseTo(10_000, 10);
      expect(sellLeg.effectiveValueUsd).toBeCloseTo(9_990, 10);
      expect(sellLeg.costUsd).toBeCloseTo(10.0, 10);
      expect(sellLeg.costBps).toBeCloseTo(10.0, 10);

      // Round-trip spot cost is $20 (20 bps), NOT $30 (which would happen if 5 bps/leg were double-counted)
      const roundTrip = computeSpotRoundTripFromQuotes(
        {
          notionalUsd,
          inAmountDecimal: 10_000,
          outAmountDecimal: 49.95,
          midPrice,
          reportedJupiterFeeBps: 5,
        },
        {
          notionalUsd,
          inAmountDecimal: 50,
          outAmountDecimal: 9_990,
          midPrice,
          reportedJupiterFeeBps: 5,
        },
      );

      expect(roundTrip.spotCostUsd).toBeCloseTo(20.0, 10);
      expect(roundTrip.roundTripBps).toBeCloseTo(20.0, 10);
      expect(computeSpotRoundTripCostUsd(buyLegWithFeeMeta.costUsd, sellLeg.costUsd)).toBeCloseTo(
        20.0,
        10,
      );
      expect(computeSpotRoundTripFromBps(10_000, 20)).toBeCloseTo(20.0, 10);
    });
  });

  describe('estimateOrderBookSlippageBps (Hyperliquid L2 book walking)', () => {
    it('walks multi-level asks to compute exact VWAP slippage in bps', () => {
      const midPrice = 100;
      const asks = [
        { price: 100.05, size: 50 }, // notional = 5,002.50
        { price: 100.15, size: 100 }, // notional = 10,015.00
      ];

      // Fill $10,000:
      // Level 1 fills $5,002.50 -> 50 base
      // Level 2 fills $4,997.50 -> 49.900149775337... base
      // Total base = 99.900149775337...
      // VWAP = 10000 / 99.900149775337... = 100.09995002498751
      const expectedBase = 50 + (10_000 - 5_002.5) / 100.15;
      const expectedVwap = 10_000 / expectedBase;
      const expectedBps = ((expectedVwap - midPrice) / midPrice) * 10_000;

      const slippageBps = estimateOrderBookSlippageBps(asks, 10_000, midPrice);
      expect(slippageBps).not.toBeNull();
      expect(slippageBps!).toBeCloseTo(expectedBps, 10);
    });

    it('walks multi-level bids (opening short) to compute positive slippage bps vs midPrice', () => {
      const midPrice = 100;
      const bids = [
        { price: 99.98, size: 100 }, // $9,998
        { price: 99.90, size: 100 }, // $9,990
      ];

      // Fill $10,000 on bids
      const expectedBase = 100 + (10_000 - 9_998) / 99.9;
      const expectedVwap = 10_000 / expectedBase;
      const expectedBps = ((midPrice - expectedVwap) / midPrice) * 10_000;

      const slippageBps = estimateOrderBookSlippageBps(bids, 10_000, midPrice);
      expect(slippageBps).not.toBeNull();
      expect(slippageBps!).toBeCloseTo(expectedBps, 10);
      expect(slippageBps!).toBeGreaterThan(2.0);
    });

    it('returns null when order book is empty or depth is insufficient to fill notional', () => {
      expect(estimateOrderBookSlippageBps([], 10_000, 100)).toBeNull();
      expect(
        estimateOrderBookSlippageBps(
          [
            { price: 100.1, size: 40 }, // $4,004
            { price: 100.2, size: 50 }, // $5,010 -> total $9,014 < $10,000
          ],
          10_000,
          100,
        ),
      ).toBeNull();
    });

    it('computes symmetric round-trip average one-way slippage rate from bids and asks', () => {
      const rate = estimateRoundTripAverageSlippageRate({
        bids: [{ price: 99.95, size: 500 }], // 5 bps
        asks: [{ price: 100.05, size: 500 }], // 5 bps
        notionalUsd: 10_000,
        midPrice: 100,
      });

      expect(rate).not.toBeNull();
      expect(rate!).toBeCloseTo(0.0005, 12);
    });
  });

  describe('computeTotalFriction', () => {
    it('computes exact itemized friction using default 2 bps perp slippage assumption', () => {
      const friction = computeTotalFriction({
        notionalUsd: 10_000,
        spotCostUsd: 20,
      });

      expect(friction.spotCostUsd).toBeCloseTo(20.0, 10);
      expect(friction.perpFeeRate).toBe(0.00045);
      expect(friction.perpSlippageRate).toBe(0.0002);
      expect(friction.perpFeeUsd).toBeCloseTo(9.0, 10);
      expect(friction.perpSlippageUsd).toBeCloseTo(4.0, 10);
      expect(friction.perpTotalUsd).toBeCloseTo(13.0, 10);
      expect(friction.fixedCostUsd).toBe(0);
      expect(friction.totalFrictionUsd).toBeCloseTo(33.0, 10);
      expect(friction.totalFrictionBps).toBeCloseTo(33.0, 10);
      expect(friction.perpSlippageSource).toBe('assumption_2bps');
    });

    it('flags perpSlippageSource as orderbook when live order book slippage is supplied', () => {
      const friction = computeTotalFriction({
        notionalUsd: 10_000,
        spotCostUsd: 20,
        orderBookSlippageRate: 0.00035, // 3.5 bps from L2 book
        fixedCostUsd: 0.25,
      });

      expect(friction.perpSlippageSource).toBe('orderbook');
      expect(friction.perpFeeUsd).toBeCloseTo(9.0, 10);
      expect(friction.perpSlippageUsd).toBeCloseTo(7.0, 10);
      expect(friction.perpTotalUsd).toBeCloseTo(16.0, 10);
      expect(friction.fixedCostUsd).toBeCloseTo(0.25, 10);
      expect(friction.totalFrictionUsd).toBeCloseTo(36.25, 10);
    });

    it('flags insufficient_depth and preserves conservative upward slippage floor (never drops to 2 bps)', () => {
      const friction = computeTotalFriction({
        notionalUsd: 50_000,
        spotCostUsd: 120,
        orderBookSlippageRate: 0.00072, // 7.2 bps from filled $10k tier
        insufficientDepth: true,
      });

      expect(friction.perpSlippageSource).toBe('insufficient_depth');
      expect(friction.perpSlippageRate).toBeCloseTo(0.00072, 10);
      expect(friction.perpSlippageUsd).toBeCloseTo(2 * 50_000 * 0.00072, 10);
    });
  });

  describe('computeJupiterImpliedMidPair & estimateOrderBookDepthAndImpact (Sprint 1 fixes)', () => {
    it('keeps both Jupiter spot legs strictly non-negative and separates CoinGecko oracle divergence', () => {
      // Simulate stale CoinGecko mid ($85.00) vs live Jupiter ($85.60 buy / $85.50 sell)
      // Against CoinGecko mid, sell leg would falsely appear negative (-$58) and buy leg > 133% of costs.
      // Against Jupiter implied mid ($85.55), both legs are strictly positive and sum cleanly to 100%.
      const res = computeJupiterImpliedMidPair({
        notionalUsd: 10_000,
        buyInUsdc: 10_000,
        buyOutTokens: 10_000 / 85.6,
        sellInTokens: 10_000 / 85.6,
        sellOutUsdc: (10_000 / 85.6) * 85.5,
        coingeckoMidPrice: 85.0,
      });

      expect(res.jupiterImpliedMid).toBeCloseTo(85.55, 8);
      expect(res.buyCostBps).toBeGreaterThan(0);
      expect(res.sellCostBps).toBeGreaterThan(0);
      expect(res.buyCostUsd).toBeGreaterThan(0);
      expect(res.sellCostUsd).toBeGreaterThan(0);
      expect(res.buyCostUsd + res.sellCostUsd).toBeCloseTo(res.roundTripCostUsd, 10);
      expect(res.oracleDivergenceBps).toBeCloseTo(((85.55 - 85.0) / 85.0) * 10_000, 6);
    });

    it('reports availableDepthUsd and worstLevelSlippageBps when L2 depth is insufficient', () => {
      const impact = estimateOrderBookDepthAndImpact(
        [
          { price: 100.1, size: 40 },
          { price: 100.3, size: 50 },
        ],
        50_000,
        100,
      );

      expect(impact.slippageBps).toBeNull();
      expect(impact.availableDepthUsd).toBeCloseTo(40 * 100.1 + 50 * 100.3, 6);
      expect(impact.worstLevelSlippageBps).toBeCloseTo(30, 6);
    });

    it('balances displayed 1-decimal waterfall shares to exact 100.0% while keeping equal buy/sell legs symmetric', () => {
      const shares = computeBalancedPercentageShares([0.05, 0.05, 11.31, 0]);
      expect(shares).toEqual([0.4, 0.4, 99.2, 0]);
      const sum = Number(shares.reduce((a, b) => a + b, 0).toFixed(1));
      expect(sum).toBe(100.0);

      const symmetricBoth = computeBalancedPercentageShares([0.16, 0.16, 11.31, 0]);
      expect(symmetricBoth[0]).toBe(symmetricBoth[1]);
      expect(Number(symmetricBoth.reduce((a, b) => a + b, 0).toFixed(1))).toBe(100.0);

      expect(computeBalancedPercentageShares([0, 0, 0, 0])).toEqual([0, 0, 0, 0]);
    });
  });
});
