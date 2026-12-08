import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchHyperliquidFundingHistory,
  fetchHyperliquidL2Book,
  fetchHyperliquidMetaAndAssetCtxs,
  fetchHyperliquidPredictedFundings,
} from '@/lib/clients/hyperliquid';
import type { RedisLedgerClient } from '@/lib/redis';
import type { ApiLedgerEntry } from '@/lib/types';

function createMockLedgerRedis(shouldFail = false): {
  redis: RedisLedgerClient;
  entries: ApiLedgerEntry[];
} {
  const entries: ApiLedgerEntry[] = [];
  const redis: RedisLedgerClient = {
    pipeline() {
      const pending: string[] = [];
      return {
        lpush(_key: string, ...elements: string[]) {
          pending.push(...elements);
          return this;
        },
        ltrim() {
          return this;
        },
        async exec() {
          if (shouldFail) {
            throw new Error('Redis connection refused');
          }
          for (const raw of pending) {
            entries.push(JSON.parse(raw) as ApiLedgerEntry);
          }
          return [
            [null, entries.length],
            [null, 'OK'],
          ];
        },
      };
    },
    async lrange() {
      return entries.map((e) => JSON.stringify(e));
    },
  };
  return { redis, entries };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Hyperliquid Info API client', () => {
  const originalUrl = process.env.HYPERLIQUID_API_URL;

  beforeEach(() => {
    process.env.HYPERLIQUID_API_URL = 'https://api.hyperliquid.xyz/info';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalUrl === undefined) {
      delete process.env.HYPERLIQUID_API_URL;
    } else {
      process.env.HYPERLIQUID_API_URL = originalUrl;
    }
  });

  it('parses metaAndAssetCtxs: rescales kBONK 1000x, computes exact USD OI, and applies WIF flat margin fallback', async () => {
    // Recorded live Day-1 payload shape from docs/day1-findings.md
    const mockPayload = [
      {
        universe: [
          { name: 'SOL', szDecimals: 2, maxLeverage: 20, marginTableId: 54 },
          { name: 'JUP', szDecimals: 0, maxLeverage: 10, marginTableId: 51 },
          { name: 'kBONK', szDecimals: 0, maxLeverage: 10, marginTableId: 52 },
          { name: 'WIF', szDecimals: 0, maxLeverage: 5, marginTableId: 5 },
          { name: 'BTC', szDecimals: 5, maxLeverage: 40, marginTableId: 56 },
        ],
        marginTables: [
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
        ],
        collateralToken: 0,
      },
      [
        {
          funding: '0.0000066726',
          openInterest: '4448533.62',
          dayNtlVlm: '277797999.54',
          oraclePx: '62.303',
          markPx: '62.269',
          midPx: '62.272',
          premium: '0.0001',
        },
        {
          funding: '0.0000125',
          openInterest: '30496242.0',
          dayNtlVlm: '3741050.21',
          oraclePx: '0.2172',
          markPx: '0.21704',
          midPx: '0.21713',
        },
        {
          funding: '-0.0001019491',
          openInterest: '925479238.0',
          dayNtlVlm: '422188.27',
          oraclePx: '0.001897',
          markPx: '0.001894',
          midPx: '0.001893',
        },
        {
          funding: '-0.000024976',
          openInterest: '16391898.0',
          dayNtlVlm: '895612.20',
          oraclePx: '0.12935',
          markPx: '0.12911',
          midPx: '0.12907',
        },
        {
          funding: '0.00001',
          openInterest: '50000',
          dayNtlVlm: '1000000000',
          oraclePx: '90000',
          markPx: '90000',
          midPx: '90000',
        },
      ],
    ];

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse(mockPayload));
    const { redis, entries } = createMockLedgerRedis();

    const result = await fetchHyperliquidMetaAndAssetCtxs(redis);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchSpy.mock.calls[0]!;
    expect(calledUrl).toBe('https://api.hyperliquid.xyz/info');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ type: 'metaAndAssetCtxs' });

    // SOL (1x scale, tiered 20x/10x)
    expect(result.assetCtxs.SOL?.markPrice).toBeCloseTo(62.269, 10);
    expect(result.assetCtxs.SOL?.oraclePrice).toBeCloseTo(62.303, 10);
    expect(result.assetCtxs.SOL?.openInterestUsd).toBeCloseTo(4448533.62 * 62.269, 4);
    expect(result.meta.SOL?.marginTiers).toEqual([
      { lowerBoundUsd: 0, maxLeverage: 20, maintenanceMarginRate: 0.025 },
      { lowerBoundUsd: 70_000_000, maxLeverage: 10, maintenanceMarginRate: 0.05 },
    ]);

    // kBONK (1000x price rescale -> per 1 BONK USD, while USD OI = contracts * rawMarkPx)
    expect(result.assetCtxs.BONK?.coin).toBe('kBONK');
    expect(result.assetCtxs.BONK?.priceScale).toBe(1000);
    expect(result.assetCtxs.BONK?.rawMarkPrice).toBeCloseTo(0.001894, 12);
    expect(result.assetCtxs.BONK?.markPrice).toBeCloseTo(0.000001894, 15);
    expect(result.assetCtxs.BONK?.oraclePrice).toBeCloseTo(0.000001897, 15);
    expect(result.assetCtxs.BONK?.midPrice).toBeCloseTo(0.000001893, 15);
    expect(result.assetCtxs.BONK?.openInterestUsd).toBeCloseTo(925479238.0 * 0.001894, 4);
    expect(result.meta.BONK?.marginTiers).toEqual([
      { lowerBoundUsd: 0, maxLeverage: 10, maintenanceMarginRate: 0.05 },
      { lowerBoundUsd: 20_000_000, maxLeverage: 5, maintenanceMarginRate: 0.1 },
    ]);

    // WIF (marginTableId: 5 omitted from meta.marginTables -> flat fallback maxLeverage=5 => m=0.10)
    expect(result.meta.WIF?.marginTableId).toBe(5);
    expect(result.meta.WIF?.marginTiers).toEqual([
      { lowerBoundUsd: 0, maxLeverage: 5, maintenanceMarginRate: 0.1 },
    ]);
    expect(result.assetCtxs.WIF?.marginTiers).toEqual([
      { lowerBoundUsd: 0, maxLeverage: 5, maintenanceMarginRate: 0.1 },
    ]);

    // Ledger entry recorded
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      source: 'hyperliquid',
      endpoint: 'POST /info?type=metaAndAssetCtxs',
      status: 200,
      cacheStatus: 'MISS',
    });
  });

  it('reads live dynamic fundingIntervalHours (4h on Binance/Bybit for JUP/kBONK/WIF, 8h on SOL, 1h on HL)', async () => {
    // Exact live values from docs/day1-findings.md section 1c
    const mockPredicted = [
      [
        'SOL',
        [
          ['BinPerp', { fundingRate: '-0.00001229', nextFundingTime: 1796601600000, fundingIntervalHours: 8 }],
          ['HlPerp', { fundingRate: '0.0000071084', nextFundingTime: 1796572800000, fundingIntervalHours: 1 }],
          ['BybitPerp', { fundingRate: '-0.00015836', nextFundingTime: 1796601600000, fundingIntervalHours: 8 }],
        ],
      ],
      [
        'JUP',
        [
          ['BinPerp', { fundingRate: '-0.00007961', nextFundingTime: 1796587200000, fundingIntervalHours: 4 }],
          ['HlPerp', { fundingRate: '0.0000125', nextFundingTime: 1796572800000, fundingIntervalHours: 1 }],
          ['BybitPerp', { fundingRate: '0.00005', nextFundingTime: 1796587200000, fundingIntervalHours: 4 }],
        ],
      ],
      [
        'kBONK',
        [
          ['BinPerp', { fundingRate: '-0.00026035', nextFundingTime: 1796587200000, fundingIntervalHours: 4 }],
          ['HlPerp', { fundingRate: '-0.0001005688', nextFundingTime: 1796572800000, fundingIntervalHours: 1 }],
          ['BybitPerp', { fundingRate: '-0.0002159', nextFundingTime: 1796587200000, fundingIntervalHours: 4 }],
        ],
      ],
      [
        'WIF',
        [
          ['BinPerp', { fundingRate: '0.00003852', nextFundingTime: 1796587200000, fundingIntervalHours: 4 }],
          ['HlPerp', { fundingRate: '-0.0000214285', nextFundingTime: 1796572800000, fundingIntervalHours: 1 }],
          ['BybitPerp', { fundingRate: '0.00005', nextFundingTime: 1796587200000 }], // missing interval -> must NOT fall back to 8h
        ],
      ],
    ];

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse(mockPredicted));
    const { redis } = createMockLedgerRedis(true); // Redis ledger failure must be non-fatal!

    const result = await fetchHyperliquidPredictedFundings(redis);

    // SOL: 8h Binance & Bybit, 1h HL
    expect(result.byAsset.SOL?.hyperliquid?.intervalHours).toBe(1);
    expect(result.byAsset.SOL?.hyperliquid?.hourlyRate).toBeCloseTo(0.0000071084, 12);
    expect(result.byAsset.SOL?.binance?.intervalHours).toBe(8);
    expect(result.byAsset.SOL?.binance?.hourlyRate).toBeCloseTo(-0.00001229 / 8, 12);
    expect(result.byAsset.SOL?.bybit?.intervalHours).toBe(8);

    // JUP: 4h Binance & Bybit (NOT 8h!)
    expect(result.byAsset.JUP?.binance?.intervalHours).toBe(4);
    expect(result.byAsset.JUP?.binance?.hourlyRate).toBeCloseTo(-0.00007961 / 4, 12);
    expect(result.byAsset.JUP?.binance?.apr).toBeCloseTo((-0.00007961 / 4) * 24 * 365, 8);
    expect(result.byAsset.JUP?.bybit?.intervalHours).toBe(4);
    expect(result.byAsset.JUP?.bybit?.hourlyRate).toBeCloseTo(0.00005 / 4, 12);

    // BONK (mapped from kBONK): 4h Binance & Bybit
    expect(result.byAsset.BONK?.binance?.intervalHours).toBe(4);
    expect(result.byAsset.BONK?.binance?.hourlyRate).toBeCloseTo(-0.00026035 / 4, 12);
    expect(result.byAsset.BONK?.bybit?.intervalHours).toBe(4);
    expect(result.byAsset.BONK?.bybit?.hourlyRate).toBeCloseTo(-0.0002159 / 4, 12);

    // WIF: 4h Binance, 1h HL, and omitted Bybit interval is skipped (never hardcoded 8h)
    expect(result.byAsset.WIF?.binance?.intervalHours).toBe(4);
    expect(result.byAsset.WIF?.binance?.hourlyRate).toBeCloseTo(0.00003852 / 4, 12);
    expect(result.byAsset.WIF?.bybit).toBeUndefined();
  });

  it('paginates 720-row 30-day fundingHistory across 500-row pages and deduplicates by time', async () => {
    const startMs = 1_794_000_000_000;
    const hourMs = 3_600_000;
    const totalRows = 720;
    const endMs = startMs + (totalRows - 1) * hourMs;

    const makeRow = (idx: number) => ({
      coin: 'kBONK',
      fundingRate: String((idx % 10 === 0 ? -0.00002 : 0.00001) + idx * 1e-9),
      premium: '0.0001',
      time: startMs + idx * hourMs,
    });

    const page1 = Array.from({ length: 500 }, (_, i) => makeRow(i));
    // Include row 499 intentionally as a duplicate boundary to prove deduplication
    const page2 = [
      makeRow(499),
      ...Array.from({ length: 220 }, (_, i) => makeRow(500 + i)),
    ];

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse(page1))
      .mockResolvedValueOnce(jsonResponse(page2));
    const { redis, entries } = createMockLedgerRedis();

    const rows = await fetchHyperliquidFundingHistory('BONK', startMs, endMs, redis);

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const req1 = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body));
    const req2 = JSON.parse(String(fetchSpy.mock.calls[1]?.[1]?.body));
    expect(req1).toEqual({
      type: 'fundingHistory',
      coin: 'kBONK',
      startTime: startMs,
      endTime: endMs,
    });
    expect(req2).toEqual({
      type: 'fundingHistory',
      coin: 'kBONK',
      startTime: page1[499]!.time + 1,
      endTime: endMs,
    });

    expect(rows).toHaveLength(720);
    expect(rows[0]!.ts).toBe(startMs);
    expect(rows[719]!.ts).toBe(endMs);
    expect(rows[0]!.asset).toBe('BONK');
    expect(rows[0]!.venue).toBe('hyperliquid');
    expect(rows[0]!.intervalHours).toBe(1);
    expect(rows[0]!.hourlyRate).toBe(rows[0]!.ratePerPeriod);
    // Verify strictly ascending unique timestamps
    for (let i = 1; i < rows.length; i += 1) {
      expect(rows[i]!.ts).toBeGreaterThan(rows[i - 1]!.ts);
    }

    expect(entries).toHaveLength(2);
    expect(entries.every((e) => e.endpoint === 'POST /info?type=fundingHistory&coin=kBONK')).toBe(
      true,
    );
  });

  it('rescales kBONK l2Book levels preserving exact USD depth and computes $1k/$10k/$50k slippage', async () => {
    // Raw kBONK book: 1 kBONK = 1,000 BONK
    // Level 0 bid: px=0.001894, sz=10_000_000 -> notional = $18,940
    // Level 1 bid: px=0.001892, sz=30_000_000 -> notional = $56,760 (total = $75,700)
    // Level 0 ask: px=0.001896, sz=10_000_000 -> notional = $18,960
    // Level 1 ask: px=0.001898, sz=30_000_000 -> notional = $56,940 (total = $75,900)
    const mockBook = {
      coin: 'kBONK',
      time: 1_796_575_000_000,
      levels: [
        [
          { px: '0.001894', sz: '10000000', n: 5 },
          { px: '0.001892', sz: '30000000', n: 8 },
        ],
        [
          { px: '0.001896', sz: '10000000', n: 4 },
          { px: '0.001898', sz: '30000000', n: 7 },
        ],
      ],
    };

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse(mockBook));
    const { redis, entries } = createMockLedgerRedis();

    const book = await fetchHyperliquidL2Book('BONK', redis);

    expect(book.coin).toBe('kBONK');
    expect(book.priceScale).toBe(1000);
    expect(book.bestBid).toBeCloseTo(0.000001894, 15);
    expect(book.bestAsk).toBeCloseTo(0.000001896, 15);
    expect(book.midPrice).toBeCloseTo(0.000001895, 15);

    // Check USD depth invariance: rescaled price * rescaled size === rawPx * rawSz
    expect(book.bids[0]!.size).toBe(10_000_000_000);
    expect(book.bids[0]!.price * book.bids[0]!.size).toBeCloseTo(18_940, 6);
    expect(book.asks[0]!.price * book.asks[0]!.size).toBeCloseTo(18_960, 6);

    // $1,000 fills entirely on top level -> half-spread = (0.000000001 / 0.000001895) * 10000 ≈ 5.277 bps
    const expectedTopHalfSpreadBps = (0.000000001 / 0.000001895) * 10_000;
    expect(book.slippageBpsBySize[1000]).toBeCloseTo(expectedTopHalfSpreadBps, 6);
    expect(book.slippageRateBySize[1000]).toBeCloseTo(expectedTopHalfSpreadBps / 10_000, 10);

    // $10,000 also fits in level 0 ($18,940 depth)
    expect(book.slippageBpsBySize[10000]).toBeCloseTo(expectedTopHalfSpreadBps, 6);

    // $50,000 walks into level 1 -> strictly larger slippage than top of book
    expect(book.slippageBpsBySize[50000]).not.toBeNull();
    expect(book.slippageBpsBySize[50000]!).toBeGreaterThan(book.slippageBpsBySize[10000]!);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.endpoint).toBe('POST /info?type=l2Book&coin=kBONK');
  });

  it('returns null slippage cleanly when order book depth is insufficient for $50,000', async () => {
    const shallowBook = {
      coin: 'WIF',
      time: 1_796_575_000_000,
      levels: [
        [{ px: '0.1290', sz: '50000', n: 2 }], // $6,450 depth only
        [{ px: '0.1292', sz: '50000', n: 2 }], // $6,460 depth only
      ],
    };

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse(shallowBook));

    const book = await fetchHyperliquidL2Book('WIF');

    expect(book.slippageRateBySize[1000]).not.toBeNull();
    expect(book.slippageRateBySize[10000]).toBeNull();
    expect(book.slippageRateBySize[50000]).toBeNull();
    expect(book.slippageBpsBySize[50000]).toBeNull();
    expect(book.insufficientDepthBySize[1000]).toBe(false);
    expect(book.insufficientDepthBySize[10000]).toBe(true);
    expect(book.insufficientDepthBySize[50000]).toBe(true);
    expect(book.availableDepthUsd).toBeCloseTo(6450, 2);
    // Conservative slippage floor is never cheaper than the smaller filled tier ($1k)
    expect(book.conservativeSlippageRateBySize[50000]!).toBeGreaterThanOrEqual(
      book.slippageRateBySize[1000]!,
    );
  });

  it('normalizes past Hyperliquid nextFundingTime forward to the next UTC hour boundary', async () => {
    const pastHourBoundary = Date.now() - 1_800_000; // 30 minutes ago
    const mockPredicted = [
      [
        'SOL',
        [
          ['HlPerp', { fundingRate: '0.0000125', nextFundingTime: pastHourBoundary, fundingIntervalHours: 1 }],
        ],
      ],
    ];

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse(mockPredicted));
    const result = await fetchHyperliquidPredictedFundings();
    const hl = result.byAsset.SOL?.hyperliquid;

    expect(hl).toBeDefined();
    expect(hl!.nextFundingTime).not.toBeNull();
    expect(hl!.nextFundingTime!).toBeGreaterThan(result.fetchedAt);
    expect(hl!.nextFundingTime! % 3_600_000).toBe(0);
  });
});
