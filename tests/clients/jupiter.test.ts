import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ASSET_REGISTRY, USDC_MINT } from '@/lib/assets';
import {
  atomicToDecimal,
  fetchJupiterCarryQuote,
  toAtomicAmountString,
  type JupiterRedisClient,
} from '@/lib/clients/jupiter';
import { JupiterRateLimitTimeoutError, REDIS_KEYS } from '@/lib/redis';
import type { ApiLedgerEntry } from '@/lib/types';

function createMockJupiterRedis(options?: {
  allowToken?: boolean;
  events?: string[];
}): {
  redis: JupiterRedisClient;
  entries: ApiLedgerEntry[];
  evalCalls: Array<{ key: string; args: (string | number)[] }>;
} {
  const allowToken = options?.allowToken ?? true;
  const events = options?.events ?? [];
  const entries: ApiLedgerEntry[] = [];
  const evalCalls: Array<{ key: string; args: (string | number)[] }> = [];

  const redis: JupiterRedisClient = {
    async eval(_script: string, _numkeys: number, ...args: (string | number)[]) {
      events.push('redis.eval');
      evalCalls.push({ key: String(args[0]), args });
      return allowToken ? [1, 0, '0.000000000'] : [0, 500, '0.000000000'];
    },
    pipeline() {
      const pending: string[] = [];
      return {
        lpush(_key: string, ...elements: string[]) {
          events.push('redis.ledger');
          pending.push(...elements);
          return this;
        },
        ltrim() {
          return this;
        },
        async exec() {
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

  return { redis, entries, evalCalls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Jupiter Swap V2 client', () => {
  const originalBase = process.env.JUPITER_API_BASE_URL;
  const originalKey = process.env.JUPITER_API_KEY;

  beforeEach(() => {
    process.env.JUPITER_API_BASE_URL = 'https://api.jup.ag';
    process.env.JUPITER_API_KEY = 'jup-test-key-123';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalBase === undefined) {
      delete process.env.JUPITER_API_BASE_URL;
    } else {
      process.env.JUPITER_API_BASE_URL = originalBase;
    }
    if (originalKey === undefined) {
      delete process.env.JUPITER_API_KEY;
    } else {
      process.env.JUPITER_API_KEY = originalKey;
    }
  });

  it('converts decimal quantities to exact BigInt atomic strings without scientific notation', () => {
    // USDC (6 decimals)
    expect(toAtomicAmountString(1000, 6)).toBe('1000000000');
    expect(toAtomicAmountString(50000, 6)).toBe('50000000000');
    // SOL (9 decimals)
    expect(toAtomicAmountString(16.042000716, 9)).toBe('16042000716');
    // BONK (5 decimals): $50,000 / $0.000001895208907 = 26,382,315,857.27768 BONK
    const bonkSellAtomic = toAtomicAmountString(50000 / 0.000001895208907, 5);
    expect(bonkSellAtomic).toMatch(/^\d+$/);
    expect(bonkSellAtomic).not.toContain('e');
    expect(bonkSellAtomic).toBe('2638231585727768');
    // Beyond Number.MAX_SAFE_INTEGER (9.007e15) — must still output pure digits
    const hugeBonkAtomic = toAtomicAmountString(50000 / 0.0000001, 5);
    expect(hugeBonkAtomic).toBe('50000000000000000');

    expect(atomicToDecimal('16042000716', 9)).toBeCloseTo(16.042000716, 12);
    expect(atomicToDecimal('2638231585727768', 5)).toBeCloseTo(26382315857.27768, 5);
    expect(atomicToDecimal('999579100', 6)).toBeCloseTo(999.5791, 8);
  });

  it('acquires Redis rl:jup token BEFORE HTTP call, omits taker, and does NOT double-count feeBps', async () => {
    const events: string[] = [];
    const { redis, entries, evalCalls } = createMockJupiterRedis({ events });

    // Exact recorded live Day-1 $1,000 SOL buy quote (metis, feeBps=2 already deducted from outAmount)
    const liveMidPrice = 62.1080073434;
    const mockQuote = {
      swapType: 'aggregator',
      inAmount: '1000000000',
      outAmount: '16042000716',
      feeBps: 2,
      router: 'metis',
      inputMint: USDC_MINT,
      outputMint: ASSET_REGISTRY.SOL.solanaMint,
      taker: null,
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      events.push('http.fetch');
      return jsonResponse(mockQuote);
    });

    const quote = await fetchJupiterCarryQuote({
      asset: 'SOL',
      sizeUsd: 1000,
      side: 'buy',
      midPrice: liveMidPrice,
      redis,
    });

    // Strict execution ordering: rate-limit token acquired BEFORE HTTP fetch, ledger written AFTER
    expect(events).toEqual(['redis.eval', 'http.fetch', 'redis.ledger']);
    expect(evalCalls).toHaveLength(1);
    expect(evalCalls[0]?.key).toBe(REDIS_KEYS.RL_JUP);

    // Exact URL & headers (NO taker parameter!)
    const [calledUrl, init] = fetchSpy.mock.calls[0]!;
    const parsedUrl = new URL(String(calledUrl));
    expect(parsedUrl.origin + parsedUrl.pathname).toBe('https://api.jup.ag/swap/v2/order');
    expect(parsedUrl.searchParams.get('inputMint')).toBe(USDC_MINT);
    expect(parsedUrl.searchParams.get('outputMint')).toBe(ASSET_REGISTRY.SOL.solanaMint);
    expect(parsedUrl.searchParams.get('amount')).toBe('1000000000');
    expect(parsedUrl.searchParams.has('taker')).toBe(false);
    expect((init?.headers as Record<string, string>)['x-api-key']).toBe('jup-test-key-123');

    // Verify costBps equals exact mid-price comparison WITHOUT adding feeBps (+2 bps) a second time
    const expectedCostBps = ((1000 - 16.042000716 * liveMidPrice) / 1000) * 10_000;
    expect(quote).toMatchObject({
      asset: 'SOL',
      sizeUsd: 1000,
      side: 'buy',
      inAmount: '1000000000',
      outAmount: '16042000716',
      feeBps: 2,
      router: 'metis',
      midPrice: liveMidPrice,
    });
    expect(quote.costBps).toBeCloseTo(expectedCostBps, 8);
    expect(Math.abs(quote.costBps - (expectedCostBps + 2))).toBeGreaterThan(1.9);

    // Ledger entry recorded
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      source: 'jupiter',
      endpoint: 'GET /swap/v2/order?asset=SOL&side=buy&sizeUsd=1000',
      status: 200,
      cacheStatus: 'MISS',
    });
  });

  it('computes exact sell-leg atomic amount for BONK (5 decimals) and handles empty optional JUPITER_API_KEY', async () => {
    process.env.JUPITER_API_KEY = '';
    const bonkMid = 0.000001895208907;
    const expectedAtomicIn = toAtomicAmountString(50000 / bonkMid, 5);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({
        inAmount: expectedAtomicIn,
        outAmount: '49950000000', // $49,950 USDC out => 10 bps cost
        feeBps: 2,
        router: 'jupiterz',
      }),
    );
    const { redis } = createMockJupiterRedis();

    const quote = await fetchJupiterCarryQuote({
      asset: 'BONK',
      sizeUsd: 50000,
      side: 'sell',
      midPrice: bonkMid,
      redis,
    });

    const [calledUrl, init] = fetchSpy.mock.calls[0]!;
    const parsedUrl = new URL(String(calledUrl));
    expect(parsedUrl.searchParams.get('inputMint')).toBe(ASSET_REGISTRY.BONK.solanaMint);
    expect(parsedUrl.searchParams.get('outputMint')).toBe(USDC_MINT);
    expect(parsedUrl.searchParams.get('amount')).toBe(expectedAtomicIn);
    expect((init?.headers as Record<string, string>)['x-api-key']).toBeUndefined();

    expect(quote.asset).toBe('BONK');
    expect(quote.side).toBe('sell');
    expect(quote.router).toBe('jupiterz');
    // Sell leg: ref = inDecimal * mid ≈ 50,000; out = 49,950 -> cost ≈ 10 bps (NOT 12 bps!)
    expect(quote.costBps).toBeCloseTo(10, 4);
  });

  it('blocks HTTP call when Redis token bucket times out', async () => {
    const { redis } = createMockJupiterRedis({ allowToken: false });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await expect(
      fetchJupiterCarryQuote({
        asset: 'JUP',
        sizeUsd: 1000,
        side: 'buy',
        midPrice: 0.2169,
        redis,
        rateLimitOptions: {
          maxWaitMs: 0,
          sleep: async () => {},
        },
      }),
    ).rejects.toThrow(JupiterRateLimitTimeoutError);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('throws before fetch if redis is missing or invalid (no rate-limit bypass)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await expect(
      fetchJupiterCarryQuote({
        asset: 'SOL',
        sizeUsd: 1000,
        side: 'buy',
        midPrice: 62.1,
        redis: undefined as unknown as JupiterRedisClient,
      }),
    ).rejects.toThrow(/requires a valid Redis client/);

    await expect(
      fetchJupiterCarryQuote({
        asset: 'SOL',
        sizeUsd: 1000,
        side: 'buy',
        midPrice: 62.1,
        redis: null as unknown as JupiterRedisClient,
      }),
    ).rejects.toThrow(/requires a valid Redis client/);

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
