import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ASSET_REGISTRY, USDC_MINT } from '@/lib/assets';
import { toAtomicAmountString } from '@/lib/clients/jupiter';
import {
  executeJupiterSwapTransaction,
  requestJupiterSwapOrder,
} from '@/lib/clients/jupiter-swap';
import {
  fetchWalletBalances,
  isValidSolanaAddress,
  SOLANA_BALANCE_CACHE_TTL_SEC,
  solanaBalanceCacheKey,
  SPL_TOKEN_PROGRAM_ID,
} from '@/lib/clients/solana-rpc';
import { getServerEnv } from '@/lib/env';
import {
  JupiterRateLimitTimeoutError,
  REDIS_KEYS,
  type AcquireJupiterTokenOptions,
  type RedisEvalClient,
} from '@/lib/redis';
import type { ApiLedgerEntry, MatrixSnapshotPayload } from '@/lib/types';

interface FakeRedisSetRecord {
  key: string;
  value: string;
  ttlSec?: number;
}

interface FakeRedisController {
  kv: Map<string, string>;
  setCalls: FakeRedisSetRecord[];
  evalCalls: Array<{ key: string; args: (string | number)[] }>;
  ledgerEntries: ApiLedgerEntry[];
  events: string[];
  allowJupToken: boolean;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode?: 'EX', ttlSec?: number): Promise<'OK'>;
  eval(script: string, numkeys: number, ...args: (string | number)[]): Promise<unknown>;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
  pipeline(): {
    lpush(key: string, ...elements: string[]): unknown;
    ltrim(key: string, start: number, stop: number): unknown;
    exec(): Promise<[Error | null, unknown][]>;
  };
}

function createFakeRedis(): FakeRedisController {
  const controller: FakeRedisController = {
    kv: new Map<string, string>(),
    setCalls: [],
    evalCalls: [],
    ledgerEntries: [],
    events: [],
    allowJupToken: true,
    async get(key: string): Promise<string | null> {
      return controller.kv.get(key) ?? null;
    },
    async set(key: string, value: string, _mode?: 'EX', ttlSec?: number): Promise<'OK'> {
      controller.kv.set(key, value);
      controller.setCalls.push({ key, value, ttlSec });
      return 'OK';
    },
    async eval(_script: string, _numkeys: number, ...args: (string | number)[]) {
      controller.events.push('redis.eval');
      controller.evalCalls.push({ key: String(args[0]), args });
      return controller.allowJupToken ? [1, 0, '0.000000000'] : [0, 500, '0.000000000'];
    },
    async lrange(): Promise<string[]> {
      return controller.ledgerEntries.map((entry) => JSON.stringify(entry));
    },
    pipeline() {
      const pending: string[] = [];
      return {
        lpush(_key: string, ...elements: string[]) {
          controller.events.push('redis.ledger');
          pending.push(...elements);
          return this;
        },
        ltrim() {
          return this;
        },
        async exec() {
          for (const raw of pending) {
            controller.ledgerEntries.push(JSON.parse(raw) as ApiLedgerEntry);
          }
          return [
            [null, controller.ledgerEntries.length],
            [null, 'OK'],
          ];
        },
      };
    },
  };
  return controller;
}

const mockState: {
  redis: FakeRedisController | null;
  rateLimitMaxWaitMs: number | undefined;
} = {
  redis: createFakeRedis(),
  rateLimitMaxWaitMs: 0,
};

vi.mock('@/lib/redis', async () => {
  const actual = await vi.importActual<typeof import('@/lib/redis')>('@/lib/redis');
  return {
    ...actual,
    getRedisClient: () => {
      if (!mockState.redis) {
        throw new Error('Redis unavailable (simulated)');
      }
      return mockState.redis;
    },
    acquireJupiterToken: (
      redis: RedisEvalClient,
      opts?: AcquireJupiterTokenOptions,
    ) =>
      actual.acquireJupiterToken(redis, {
        ...opts,
        maxWaitMs: opts?.maxWaitMs ?? mockState.rateLimitMaxWaitMs,
        sleep: opts?.sleep ?? (async () => {}),
      }),
  };
});

vi.mock('@/lib/db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/db')>('@/lib/db');
  return {
    ...actual,
    getDbClient: () => {
      throw new Error('Turso disabled in unit tests');
    },
  };
});

import * as balancesRoute from '@/app/api/solana/balances/route';
import * as swapExecuteRoute from '@/app/api/swap/execute/route';
import * as swapOrderRoute from '@/app/api/swap/order/route';

const SYSTEM_PROGRAM_WALLET = '11111111111111111111111111111111';
const SAMPLE_WALLET = 'vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg';
const SAMPLE_SIGNED_TX_B64 = Buffer.from(
  'basisdesk-signed-solana-versioned-transaction-payload',
).toString('base64');

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeMatrixSnapshot(updatedAt = Date.now()): MatrixSnapshotPayload {
  return {
    updatedAt,
    stale: false,
    dataSource: 'redis',
    assets: {
      SOL: {
        symbol: 'SOL',
        spotMidPrice: 62.1080073434,
        perpMarkPrice: 62.15,
        perpOraclePrice: 62.12,
        basisBps: 6.76,
        openInterestUsd: 250_000_000,
        oiChange24hPct: 4.2,
        fundingPercentile30d: 55,
        marginTiers: [{ lowerBoundUsd: 0, maxLeverage: 20, maintenanceMarginRate: 0.025 }],
        updatedAt,
      },
      JUP: {
        symbol: 'JUP',
        spotMidPrice: 0.2169312588,
        perpMarkPrice: 0.217,
        perpOraclePrice: 0.217,
        basisBps: 3.17,
        openInterestUsd: 25_000_000,
        oiChange24hPct: 2.1,
        fundingPercentile30d: 45,
        marginTiers: [{ lowerBoundUsd: 0, maxLeverage: 10, maintenanceMarginRate: 0.05 }],
        updatedAt,
      },
      BONK: {
        symbol: 'BONK',
        spotMidPrice: 0.000001895208907,
        perpMarkPrice: 0.000001896,
        perpOraclePrice: 0.000001895,
        basisBps: 4.17,
        openInterestUsd: 18_000_000,
        oiChange24hPct: 1.5,
        fundingPercentile30d: 30,
        marginTiers: [{ lowerBoundUsd: 0, maxLeverage: 10, maintenanceMarginRate: 0.05 }],
        updatedAt,
      },
      WIF: {
        symbol: 'WIF',
        spotMidPrice: 0.1290651881,
        perpMarkPrice: 0.1291,
        perpOraclePrice: 0.129,
        basisBps: 2.7,
        openInterestUsd: 22_000_000,
        oiChange24hPct: 3.0,
        fundingPercentile30d: 40,
        marginTiers: [{ lowerBoundUsd: 0, maxLeverage: 5, maintenanceMarginRate: 0.1 }],
        updatedAt,
      },
    },
    quotes: {},
    venues: {},
    verdicts: {},
  };
}

function makeSplTokenAccount(mint: string, amount: string, decimals: number, uiAmountString?: string) {
  return {
    pubkey: 'TokenAccountPubkeyPlaceholder111111111111111',
    account: {
      data: {
        program: 'spl-token',
        parsed: {
          type: 'account',
          info: {
            mint,
            tokenAmount: {
              amount,
              decimals,
              ...(uiAmountString !== undefined ? { uiAmountString } : {}),
            },
          },
        },
      },
    },
  };
}

describe('Solana RPC balance proxy & Jupiter Swap V2 API', () => {
  // Ensure .env is loaded before capturing original env values for the live RPC smoke test.
  getServerEnv();
  const originalSolanaRpcUrl = process.env.SOLANA_RPC_URL;
  const originalJupiterBase = process.env.JUPITER_API_BASE_URL;
  const originalJupiterKey = process.env.JUPITER_API_KEY;

  beforeEach(() => {
    mockState.redis = createFakeRedis();
    mockState.rateLimitMaxWaitMs = 0;
    process.env.SOLANA_RPC_URL = 'https://rpc.example-solana.internal/?api-key=super-secret-rpc-token';
    process.env.JUPITER_API_BASE_URL = 'https://api.jup.ag';
    process.env.JUPITER_API_KEY = 'super-secret-jup-key-999';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalSolanaRpcUrl === undefined) {
      delete process.env.SOLANA_RPC_URL;
    } else {
      process.env.SOLANA_RPC_URL = originalSolanaRpcUrl;
    }
    if (originalJupiterBase === undefined) {
      delete process.env.JUPITER_API_BASE_URL;
    } else {
      process.env.JUPITER_API_BASE_URL = originalJupiterBase;
    }
    if (originalJupiterKey === undefined) {
      delete process.env.JUPITER_API_KEY;
    } else {
      process.env.JUPITER_API_KEY = originalJupiterKey;
    }
  });

  it('validates canonical Solana base58 addresses strictly and rejects malformed, 31-byte, and 33-byte strings', async () => {
    const encodeBase58 = (bytes: Uint8Array): string => {
      const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
      let leadingZeros = 0;
      while (leadingZeros < bytes.length && bytes[leadingZeros] === 0) {
        leadingZeros += 1;
      }
      const digits: number[] = [];
      for (let i = leadingZeros; i < bytes.length; i += 1) {
        let carry = bytes[i] ?? 0;
        for (let j = 0; j < digits.length; j += 1) {
          carry += (digits[j] ?? 0) << 8;
          digits[j] = carry % 58;
          carry = Math.floor(carry / 58);
        }
        while (carry > 0) {
          digits.push(carry % 58);
          carry = Math.floor(carry / 58);
        }
      }
      let encoded = '1'.repeat(leadingZeros);
      for (let i = digits.length - 1; i >= 0; i -= 1) {
        encoded += alphabet[digits[i] ?? 0];
      }
      return encoded;
    };

    const max32Bytes = 'JEKNVnkbo3jma5nREBBJCDoXFVeKkD56V3xKrvRmWxFG'; // 0xff * 32 (44 chars, 32 bytes)
    const min33Bytes = 'JEKNVnkbo3jma5nREBBJCDoXFVeKkD56V3xKrvRmWxFH'; // 2^256 (44 chars, 33 bytes!)
    const max31Bytes = encodeBase58(new Uint8Array(31).fill(0xff)); // 43 chars, 31 bytes!
    const exact33ZeroLead = encodeBase58(Uint8Array.from([0, ...new Array<number>(32).fill(0xff)])); // 33 bytes

    expect(encodeBase58(new Uint8Array(32).fill(0xff))).toBe(max32Bytes);
    expect(max31Bytes.length).toBeGreaterThanOrEqual(32);
    expect(min33Bytes.length).toBe(44);

    // Valid exact 32-byte canonical Solana addresses
    expect(isValidSolanaAddress(SYSTEM_PROGRAM_WALLET)).toBe(true);
    expect(isValidSolanaAddress(`${'1'.repeat(31)}2`)).toBe(true);
    expect(isValidSolanaAddress(SAMPLE_WALLET)).toBe(true);
    expect(isValidSolanaAddress(USDC_MINT)).toBe(true);
    expect(isValidSolanaAddress(max32Bytes)).toBe(true);

    // Invalid byte lengths (31 bytes, 33 bytes, 24 bytes) even when string length is 32..44 chars
    expect(isValidSolanaAddress(max31Bytes)).toBe(false);
    expect(isValidSolanaAddress(min33Bytes)).toBe(false);
    expect(isValidSolanaAddress(exact33ZeroLead)).toBe(false);
    expect(isValidSolanaAddress('1'.repeat(31))).toBe(false); // 31 zero bytes
    expect(isValidSolanaAddress('1'.repeat(33))).toBe(false); // 33 zero bytes
    expect(isValidSolanaAddress('2'.repeat(32))).toBe(false); // 32 chars, only 24 decoded bytes
    expect(isValidSolanaAddress('z'.repeat(44))).toBe(false); // 44 chars, 33 decoded bytes

    // Invalid base58 chars (0, O, I, l), non-ASCII, whitespace, empty
    expect(isValidSolanaAddress('')).toBe(false);
    expect(isValidSolanaAddress('not-a-solana-address')).toBe(false);
    expect(isValidSolanaAddress('0OIl1111111111111111111111111111')).toBe(false);
    expect(isValidSolanaAddress(`${'1'.repeat(31)}é`)).toBe(false);
    expect(isValidSolanaAddress(` ${SAMPLE_WALLET} `)).toBe(false);

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const badRes = await balancesRoute.GET(
      new Request('http://localhost/api/solana/balances?wallet=0OIl-invalid'),
    );
    expect(badRes.status).toBe(400);
    expect(badRes.headers.get('cache-control')).toBe('no-store');
    const badJson = (await badRes.json()) as { code: string };
    expect(badJson.code).toBe('INVALID_WALLET');
    expect(fetchSpy).not.toHaveBeenCalled();

    const missingRes = await balancesRoute.GET(
      new Request('http://localhost/api/solana/balances'),
    );
    expect(missingRes.status).toBe(400);
  });

  it('aggregates native SOL + multiple SPL token accounts per mint, caches 15s in Redis, and bypasses cache on ?refresh=1', async () => {
    const redis = mockState.redis!;
    await redis.set(REDIS_KEYS.CARRY_MATRIX, JSON.stringify(makeMatrixSnapshot()));

    let rpcCallCount = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      rpcCallCount += 1;
      const body = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };

      if (body.method === 'getBalance') {
        expect(body.params).toEqual([SAMPLE_WALLET, { commitment: 'confirmed' }]);
        return jsonResponse({
          jsonrpc: '2.0',
          id: 1,
          result: { context: { slot: 478255500 }, value: 12_500_000_000 }, // 12.5 SOL
        });
      }

      if (body.method === 'getTokenAccountsByOwner') {
        expect(body.params).toEqual([
          SAMPLE_WALLET,
          { programId: SPL_TOKEN_PROGRAM_ID },
          { encoding: 'jsonParsed', commitment: 'confirmed' },
        ]);
        return jsonResponse({
          jsonrpc: '2.0',
          id: 2,
          result: {
            context: { slot: 478255500 },
            value: [
              // Two separate USDC token accounts: 7,500.25 + 4,000.50 = 11,500.75 USDC
              makeSplTokenAccount(USDC_MINT, '7500250000', 6, '7500.25'),
              makeSplTokenAccount(USDC_MINT, '4000500000', 6, '4000.5'),
              // Two separate WSOL accounts: 1.5 + 0.5 = 2.0 WSOL
              makeSplTokenAccount(ASSET_REGISTRY.SOL.solanaMint, '1500000000', 9, '1.5'),
              makeSplTokenAccount(ASSET_REGISTRY.SOL.solanaMint, '500000000', 9, '0.5'),
              // JUP (6 decimals): 1,000 JUP
              makeSplTokenAccount(ASSET_REGISTRY.JUP.solanaMint, '1000000000', 6, '1000'),
              // BONK (5 decimals): 1,000,000 BONK
              makeSplTokenAccount(ASSET_REGISTRY.BONK.solanaMint, '100000000000', 5, '1000000'),
              // WIF (6 decimals): 250.5 WIF
              makeSplTokenAccount(ASSET_REGISTRY.WIF.solanaMint, '250500000', 6, '250.5'),
              // Untracked SPL mint should be ignored cleanly
              makeSplTokenAccount('So11111111111111111111111111111111111111119', '999999', 6),
            ],
          },
        });
      }

      throw new Error(`Unexpected RPC method: ${body.method}`);
    });

    // First call: live RPC fetch (MISS) + caches in Redis for 15s
    const res1 = await balancesRoute.GET(
      new Request(`http://localhost/api/solana/balances?wallet=${SAMPLE_WALLET}`),
    );
    expect(res1.status).toBe(200);
    expect(res1.headers.get('cache-control')).toBe('no-store');
    const body1 = (await res1.json()) as Awaited<ReturnType<typeof fetchWalletBalances>>;

    expect(rpcCallCount).toBe(2);
    expect(body1.cached).toBe(false);
    expect(body1.wallet).toBe(SAMPLE_WALLET);
    expect(body1.solBalance).toBeCloseTo(12.5, 9);
    expect(body1.usdcBalance).toBeCloseTo(11500.75, 6);
    expect(body1.balances.SOL.rawAmount).toBe('12500000000');
    expect(body1.balances.WSOL.amount).toBeCloseTo(2.0, 9);
    expect(body1.balances.USDC.rawAmount).toBe('11500750000');
    expect(body1.balances.USDC.usdValue).toBeCloseTo(11500.75, 6);
    expect(body1.balances.JUP.amount).toBeCloseTo(1000, 6);
    expect(body1.balances.BONK.amount).toBeCloseTo(1_000_000, 5);
    expect(body1.balances.WIF.amount).toBeCloseTo(250.5, 6);
    expect(body1.totalTrackedUsd).toBeGreaterThan(12_000);
    expect(body1.suggestedCarryTierUsd).toBe(10000);

    // Verify 15s TTL set on `sol:bal:${wallet}`
    const cacheWrite = redis.setCalls.find((c) => c.key === solanaBalanceCacheKey(SAMPLE_WALLET));
    expect(cacheWrite?.ttlSec).toBe(SOLANA_BALANCE_CACHE_TTL_SEC);

    // Verify both Solana RPC calls recorded in Redis ledger without leaking SOLANA_RPC_URL
    const rpcEntries = redis.ledgerEntries.filter((e) => e.source === 'solana_rpc');
    expect(rpcEntries).toHaveLength(2);
    expect(rpcEntries.every((e) => e.status === 200 && e.cacheStatus === 'MISS')).toBe(true);
    expect(JSON.stringify(rpcEntries)).not.toContain('super-secret-rpc-token');

    // Second call (default refresh=0): Redis cache HIT -> ZERO additional RPC calls + records HIT in ledger
    const res2 = await balancesRoute.GET(
      new Request(`http://localhost/api/solana/balances?wallet=${SAMPLE_WALLET}&refresh=0`),
    );
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as Awaited<ReturnType<typeof fetchWalletBalances>>;
    expect(body2.cached).toBe(true);
    expect(body2.usdcBalance).toBeCloseTo(11500.75, 6);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const hitEntries = redis.ledgerEntries.filter(
      (e) => e.source === 'solana_rpc' && e.cacheStatus === 'HIT',
    );
    expect(hitEntries).toHaveLength(1);
    expect(hitEntries[0]?.status).toBe(200);
    expect(hitEntries[0]?.endpoint).toContain('cachedBalances');

    // Third call (?refresh=1): bypasses Redis cache -> executes 2 fresh RPC calls
    const res3 = await balancesRoute.GET(
      new Request(`http://localhost/api/solana/balances?wallet=${SAMPLE_WALLET}&refresh=1`),
    );
    expect(res3.status).toBe(200);
    const body3 = (await res3.json()) as Awaited<ReturnType<typeof fetchWalletBalances>>;
    expect(body3.cached).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(4);

    const bypassEntries = redis.ledgerEntries.filter(
      (e) => e.source === 'solana_rpc' && e.cacheStatus === 'BYPASS',
    );
    expect(bypassEntries).toHaveLength(2);
  });

  it('tolerates cold matrix with usdValue: null on non-USDC tokens and redacts SOLANA_RPC_URL on 502 error', async () => {
    const redis = mockState.redis!;
    // Intentionally leave carry:matrix empty (cold)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { method: string };
      if (body.method === 'getBalance') {
        return jsonResponse({ jsonrpc: '2.0', id: 1, result: { value: 2_000_000_000 } });
      }
      return jsonResponse({
        jsonrpc: '2.0',
        id: 2,
        result: {
          value: [makeSplTokenAccount(USDC_MINT, '250000000', 6, '250')],
        },
      });
    });

    const coldRes = await fetchWalletBalances({
      wallet: SAMPLE_WALLET,
      redis,
      db: null,
      forceRefresh: true,
    });
    expect(coldRes.balances.SOL.amount).toBeCloseTo(2, 9);
    expect(coldRes.balances.SOL.priceUsd).toBeNull();
    expect(coldRes.balances.SOL.usdValue).toBeNull();
    expect(coldRes.balances.USDC.priceUsd).toBe(1);
    expect(coldRes.balances.USDC.usdValue).toBeCloseTo(250, 6);
    expect(coldRes.totalTrackedUsd).toBeCloseTo(250, 6);
    expect(coldRes.suggestedCarryTierUsd).toBe(1000);

    // Simulate upstream RPC failure containing secret URL in error text
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(
      new Error(`connect failed to ${process.env.SOLANA_RPC_URL}`),
    );
    const errRes = await balancesRoute.GET(
      new Request(`http://localhost/api/solana/balances?wallet=${SAMPLE_WALLET}&refresh=1`),
    );
    expect(errRes.status).toBe(502);
    const errText = await errRes.text();
    expect(errText).not.toContain('super-secret-rpc-token');
    expect(JSON.stringify(redis.ledgerEntries)).not.toContain('super-secret-rpc-token');
  });

  it('enforces rl:jup token bucket BEFORE fetch on /api/swap/order, computes costBps without double-counting feeBps, and returns 429 on timeout', async () => {
    const redis = mockState.redis!;
    const matrix = makeMatrixSnapshot();
    const solMid = matrix.assets.SOL!.spotMidPrice!;
    await redis.set(REDIS_KEYS.CARRY_MATRIX, JSON.stringify(matrix));

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      redis.events.push('http.fetch');
      return jsonResponse({
        requestId: 'req-buy-sol-1000',
        transaction: SAMPLE_SIGNED_TX_B64,
        inAmount: '1000000000', // $1,000 USDC
        outAmount: '16042000716', // 16.042000716 SOL
        inputMint: USDC_MINT,
        outputMint: ASSET_REGISTRY.SOL.solanaMint,
        feeBps: 2,
        router: 'metis',
        swapType: 'aggregator',
        priceImpactPct: '0.015',
      });
    });

    const res = await swapOrderRoute.POST(
      new Request('http://localhost/api/swap/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          asset: 'SOL',
          side: 'buy',
          amountUsd: 1000,
          taker: SAMPLE_WALLET,
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const order = (await res.json()) as Awaited<ReturnType<typeof requestJupiterSwapOrder>>;

    // Strict ordering: rl:jup acquired BEFORE fetch, ledger written AFTER
    expect(redis.events).toEqual(['redis.eval', 'http.fetch', 'redis.ledger']);
    expect(redis.evalCalls).toHaveLength(1);
    expect(redis.evalCalls[0]?.key).toBe(REDIS_KEYS.RL_JUP);

    // Exact URL & server-side x-api-key header
    const [calledUrl, init] = fetchSpy.mock.calls[0]!;
    const parsedUrl = new URL(String(calledUrl));
    expect(parsedUrl.origin + parsedUrl.pathname).toBe('https://api.jup.ag/swap/v2/order');
    expect(parsedUrl.searchParams.get('inputMint')).toBe(USDC_MINT);
    expect(parsedUrl.searchParams.get('outputMint')).toBe(ASSET_REGISTRY.SOL.solanaMint);
    expect(parsedUrl.searchParams.get('amount')).toBe('1000000000');
    expect(parsedUrl.searchParams.get('taker')).toBe(SAMPLE_WALLET);
    expect((init?.headers as Record<string, string>)['x-api-key']).toBe('super-secret-jup-key-999');

    // Exact costBps without double-counting feeBps (+2 bps)
    const expectedCostBps = ((1000 - 16.042000716 * solMid) / 1000) * 10_000;
    expect(order.requestId).toBe('req-buy-sol-1000');
    expect(order.transaction).toBe(SAMPLE_SIGNED_TX_B64);
    expect(order.inAmountDecimal).toBeCloseTo(1000, 6);
    expect(order.outAmountDecimal).toBeCloseTo(16.042000716, 9);
    expect(order.feeBps).toBe(2);
    expect(order.router).toBe('metis');
    expect(order.swapType).toBe('aggregator');
    expect(order.priceImpactPct).toBeCloseTo(0.015, 6);
    expect(order.midPrice).toBeCloseTo(solMid, 10);
    expect(order.costBps).toBeCloseTo(expectedCostBps, 8);
    expect(Math.abs((order.costBps ?? 0) - (expectedCostBps + 2))).toBeGreaterThan(1.9);
    expect(order.errorCode).toBeNull();
    expect(order.errorMessage).toBeNull();

    // Ledger entry recorded with shortened wallet and zero leaked secrets
    expect(redis.ledgerEntries).toHaveLength(1);
    expect(redis.ledgerEntries[0]?.source).toBe('jupiter');
    expect(redis.ledgerEntries[0]?.endpoint).toContain('/swap/v2/order?taker=');
    expect(redis.ledgerEntries[0]?.endpoint).not.toContain(SAMPLE_WALLET);
    expect(JSON.stringify(redis.ledgerEntries)).not.toContain('super-secret-jup-key-999');

    // Rate-limit timeout returns HTTP 429 and NEVER calls fetch()
    redis.allowJupToken = false;
    fetchSpy.mockClear();
    const rateLimitedRes = await swapOrderRoute.POST(
      new Request('http://localhost/api/swap/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          asset: 'SOL',
          side: 'buy',
          amountUsd: 25,
          taker: SAMPLE_WALLET,
        }),
      }),
    );
    expect(rateLimitedRes.status).toBe(429);
    expect(rateLimitedRes.headers.get('retry-after')).toBeTruthy();
    const rlBody = (await rateLimitedRes.json()) as { code: string };
    expect(rlBody.code).toBe('RATE_LIMITED');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('resolves Tier-1 long-tail spotMidPrice from longTailScanner on POST /api/swap/order and signals rl:jup:priority', async () => {
    const redis = mockState.redis!;
    const matrixWithTier1 = {
      ...makeMatrixSnapshot(Date.now()),
      longTailScanner: [
        {
          symbol: 'TRUMP',
          name: 'Official Trump',
          tier: 'long_tail',
          hasDeepQuotes: false,
          spotMidPrice: 12.5,
          perpMarkPrice: 12.52,
          basisBps: 16,
          liveFundingApr: 0.14,
          openInterestUsd: 80_000_000,
          oiChange24hPct: 2.1,
          marketCapUsd: 2_500_000_000,
          priceChange24hPct: 1.5,
          verdictLabel: null,
          spotSafetyStatus: null,
          gtScore: null,
        },
      ],
    };
    redis.kv.set(REDIS_KEYS.CARRY_MATRIX, JSON.stringify(matrixWithTier1));

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({
        requestId: 'req-buy-trump-25',
        transaction: SAMPLE_SIGNED_TX_B64,
        inAmount: '25000000',
        outAmount: '1998000',
        inputMint: USDC_MINT,
        outputMint: ASSET_REGISTRY.TRUMP.solanaMint,
        feeBps: 0,
        router: 'jupiterz',
        swapType: 'rfq',
        priceImpactPct: '0.0',
      }),
    );

    const res = await swapOrderRoute.POST(
      new Request('http://localhost/api/swap/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          asset: 'TRUMP',
          side: 'buy',
          amountUsd: 25,
          taker: SAMPLE_WALLET,
        }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Awaited<ReturnType<typeof requestJupiterSwapOrder>>;
    expect(body.asset).toBe('TRUMP');
    expect(body.midPrice).toBeCloseTo(12.5, 6);
    expect(body.transaction).toBe(SAMPLE_SIGNED_TX_B64);
    expect(redis.kv.get(REDIS_KEYS.RL_JUP_PRIORITY)).toBe('1');
  });

  it('honestly returns transaction: null and errorMessage when Jupiter V2 reports insufficient taker balance, and returns 503 MATRIX_COLD when cold', async () => {
    const redis = mockState.redis!;

    // Cold matrix without inputAtomicAmount -> 503 MATRIX_COLD before hitting Jupiter
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const coldRes = await swapOrderRoute.POST(
      new Request('http://localhost/api/swap/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          asset: 'SOL',
          side: 'buy',
          amountUsd: 25,
          taker: SAMPLE_WALLET,
        }),
      }),
    );
    expect(coldRes.status).toBe(503);
    const coldBody = (await coldRes.json()) as { code: string };
    expect(coldBody.code).toBe('MATRIX_COLD');
    expect(fetchSpy).not.toHaveBeenCalled();

    // Populate matrix and simulate Jupiter V2 HTTP 200 with empty/null transaction + insufficient funds
    await redis.set(REDIS_KEYS.CARRY_MATRIX, JSON.stringify(makeMatrixSnapshot()));
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        requestId: 'req-insufficient-usdc',
        transaction: '',
        inAmount: '25000000',
        outAmount: '401050018',
        inputMint: USDC_MINT,
        outputMint: ASSET_REGISTRY.SOL.solanaMint,
        feeBps: 2,
        router: 'metis',
        swapType: 'aggregator',
        priceImpactPct: '0.001',
        errorCode: 1,
        errorMessage: 'Insufficient funds',
      }),
    );

    const res = await swapOrderRoute.POST(
      new Request('http://localhost/api/swap/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          asset: 'SOL',
          side: 'buy',
          amountUsd: 25,
          taker: SAMPLE_WALLET,
        }),
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Awaited<ReturnType<typeof requestJupiterSwapOrder>>;
    expect(body.transaction).toBeNull();
    expect(body.errorCode).toBe(1);
    expect(body.errorMessage).toBe('Insufficient funds');
    expect(body.inAmountDecimal).toBeCloseTo(25, 6);
    expect(body.outAmountDecimal).toBeCloseTo(0.401050018, 9);
  });

  it('computes exact BONK sell-leg atomic amount (5 decimals) and supports explicit inputAtomicAmount even when matrix is cold', async () => {
    const redis = mockState.redis!;
    const matrix = makeMatrixSnapshot();
    const bonkMid = matrix.assets.BONK!.spotMidPrice!;
    await redis.set(REDIS_KEYS.CARRY_MATRIX, JSON.stringify(matrix));

    const expectedSellAtomic = toAtomicAmountString(500 / bonkMid, ASSET_REGISTRY.BONK.decimals);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({
        requestId: 'req-sell-bonk',
        transaction: SAMPLE_SIGNED_TX_B64,
        inAmount: expectedSellAtomic,
        outAmount: '499500000', // $499.50 USDC out => 10 bps cost
        inputMint: ASSET_REGISTRY.BONK.solanaMint,
        outputMint: USDC_MINT,
        feeBps: 2,
        router: 'jupiterz',
        swapType: 'rfq',
        priceImpactPct: '0.002',
      }),
    );

    const sellRes = await swapOrderRoute.POST(
      new Request('http://localhost/api/swap/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          asset: 'BONK',
          side: 'sell',
          amountUsd: 500,
          taker: SAMPLE_WALLET,
        }),
      }),
    );

    expect(sellRes.status).toBe(200);
    const sellOrder = (await sellRes.json()) as Awaited<ReturnType<typeof requestJupiterSwapOrder>>;
    const [calledUrl] = fetchSpy.mock.calls[0]!;
    const parsedUrl = new URL(String(calledUrl));
    expect(parsedUrl.searchParams.get('inputMint')).toBe(ASSET_REGISTRY.BONK.solanaMint);
    expect(parsedUrl.searchParams.get('outputMint')).toBe(USDC_MINT);
    expect(parsedUrl.searchParams.get('amount')).toBe(expectedSellAtomic);
    expect(sellOrder.costBps).toBeCloseTo(10, 4);

    // Cold matrix WITH explicit inputAtomicAmount succeeds with midPrice: null, costBps: null
    redis.kv.clear();
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        requestId: 'req-explicit-atomic',
        transaction: SAMPLE_SIGNED_TX_B64,
        inAmount: '50000000',
        outAmount: '800000000',
        inputMint: USDC_MINT,
        outputMint: ASSET_REGISTRY.SOL.solanaMint,
        feeBps: 2,
        router: 'metis',
      }),
    );

    const explicitRes = await swapOrderRoute.POST(
      new Request('http://localhost/api/swap/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          asset: 'SOL',
          side: 'buy',
          amountUsd: 50,
          inputAtomicAmount: '50000000',
          taker: SAMPLE_WALLET,
        }),
      }),
    );
    expect(explicitRes.status).toBe(200);
    const explicitOrder = (await explicitRes.json()) as Awaited<
      ReturnType<typeof requestJupiterSwapOrder>
    >;
    expect(explicitOrder.midPrice).toBeNull();
    expect(explicitOrder.costBps).toBeNull();
    expect(explicitOrder.inAmount).toBe('50000000');
  });

  it('enforces rl:jup token bucket BEFORE fetch on /api/swap/execute, maps Solscan URL, validates inputs, and returns 429 on timeout', async () => {
    const redis = mockState.redis!;
    const txSignature =
      '5xYzAbCdEfGhIjKlMnOpQrStUvWxYz1234567890AbCdEfGhIjKlMnOpQrStUvWxYz1234567890AbCdEfGh';

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      redis.events.push('http.fetch');
      return jsonResponse({
        status: 'Success',
        code: 0,
        signature: txSignature,
        slot: '478255999',
        inputAmountResult: '25000000',
        outputAmountResult: '401050018',
      });
    });

    // Invalid payload -> 400 before touching Redis/fetch
    const badRes = await swapExecuteRoute.POST(
      new Request('http://localhost/api/swap/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signedTransaction: 'short',
          requestId: '',
        }),
      }),
    );
    expect(badRes.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Valid execution -> acquires rl:jup BEFORE fetch, maps solscanUrl, logs ledger
    const res = await swapExecuteRoute.POST(
      new Request('http://localhost/api/swap/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signedTransaction: SAMPLE_SIGNED_TX_B64,
          requestId: 'req-exec-1',
        }),
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as Awaited<ReturnType<typeof executeJupiterSwapTransaction>>;

    expect(redis.events).toEqual(['redis.eval', 'http.fetch', 'redis.ledger']);
    expect(redis.evalCalls[0]?.key).toBe(REDIS_KEYS.RL_JUP);
    expect(body).toEqual({
      status: 'Success',
      code: 0,
      signature: txSignature,
      slot: 478255999,
      solscanUrl: `https://solscan.io/tx/${txSignature}`,
      inputAmountResult: '25000000',
      outputAmountResult: '401050018',
      error: null,
    });
    expect(redis.ledgerEntries[0]).toMatchObject({
      source: 'jupiter',
      endpoint: '/swap/v2/execute',
      status: 200,
    });

    // Failed execution with no signature -> solscanUrl: null
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: 'Failed',
        code: -1001,
        error: 'Transaction expired',
      }),
    );
    const failedExecRes = await swapExecuteRoute.POST(
      new Request('http://localhost/api/swap/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signedTransaction: SAMPLE_SIGNED_TX_B64,
          requestId: 'req-exec-expired',
        }),
      }),
    );
    expect(failedExecRes.status).toBe(200);
    const failedBody = (await failedExecRes.json()) as Awaited<
      ReturnType<typeof executeJupiterSwapTransaction>
    >;
    expect(failedBody.status).toBe('Failed');
    expect(failedBody.signature).toBeNull();
    expect(failedBody.solscanUrl).toBeNull();
    expect(failedBody.error).toBe('Transaction expired');

    // Rate-limit timeout on execute -> 429, never calls fetch
    redis.allowJupToken = false;
    fetchSpy.mockClear();
    const rlRes = await swapExecuteRoute.POST(
      new Request('http://localhost/api/swap/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signedTransaction: SAMPLE_SIGNED_TX_B64,
          requestId: 'req-exec-rl',
        }),
      }),
    );
    expect(rlRes.status).toBe(429);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Direct client also enforces rl:jup timeout cleanly
    await expect(
      executeJupiterSwapTransaction({
        signedTransaction: SAMPLE_SIGNED_TX_B64,
        requestId: 'req-direct-rl',
        redis,
        rateLimitOptions: { maxWaitMs: 0, sleep: async () => {} },
      }),
    ).rejects.toThrow(JupiterRateLimitTimeoutError);
  });

  it('rejects /api/swap/order and /api/swap/execute with HTTP 403 MAINNET_ONLY when NEXT_PUBLIC_SOLANA_CLUSTER is not mainnet-beta', async () => {
    const originalCluster = process.env.NEXT_PUBLIC_SOLANA_CLUSTER;
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    try {
      process.env.NEXT_PUBLIC_SOLANA_CLUSTER = 'devnet';

      const orderRes = await swapOrderRoute.POST(
        new Request('http://localhost/api/swap/order', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            asset: 'SOL',
            side: 'buy',
            amountUsd: 25,
            taker: SAMPLE_WALLET,
          }),
        }),
      );
      expect(orderRes.status).toBe(403);
      expect(orderRes.headers.get('cache-control')).toBe('no-store');
      expect((await orderRes.json()).code).toBe('MAINNET_ONLY');

      process.env.NEXT_PUBLIC_SOLANA_CLUSTER = 'testnet';
      const execRes = await swapExecuteRoute.POST(
        new Request('http://localhost/api/swap/execute', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            signedTransaction: SAMPLE_SIGNED_TX_B64,
            requestId: 'req-testnet-guard',
          }),
        }),
      );
      expect(execRes.status).toBe(403);
      expect(execRes.headers.get('cache-control')).toBe('no-store');
      expect((await execRes.json()).code).toBe('MAINNET_ONLY');

      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      if (originalCluster === undefined) {
        delete process.env.NEXT_PUBLIC_SOLANA_CLUSTER;
      } else {
        process.env.NEXT_PUBLIC_SOLANA_CLUSTER = originalCluster;
      }
    }
  });

  it(
    'live Solana Mainnet RPC smoke test fetches real balance for 11111111111111111111111111111111',
    async () => {
      // Restore real configured SOLANA_RPC_URL (or default public Mainnet RPC) for live test.
      if (originalSolanaRpcUrl === undefined) {
        delete process.env.SOLANA_RPC_URL;
      } else {
        process.env.SOLANA_RPC_URL = originalSolanaRpcUrl;
      }
      vi.restoreAllMocks();

      const liveRedis = createFakeRedis();
      const result = await fetchWalletBalances({
        wallet: SYSTEM_PROGRAM_WALLET,
        redis: liveRedis,
        db: null,
        forceRefresh: true,
        timeoutMs: 30_000,
      });

      expect(result.wallet).toBe(SYSTEM_PROGRAM_WALLET);
      expect(result.cached).toBe(false);
      expect(Number.isFinite(result.solBalance)).toBe(true);
      expect(result.solBalance).toBeGreaterThanOrEqual(0);
      expect(BigInt(result.balances.SOL.rawAmount)).toBeGreaterThanOrEqual(1n);
      expect(result.balances.USDC.priceUsd).toBe(1);
      expect([1000, 10000, 50000]).toContain(result.suggestedCarryTierUsd);

      const liveLedger = liveRedis.ledgerEntries.filter((e) => e.source === 'solana_rpc');
      expect(liveLedger).toHaveLength(2);
      expect(liveLedger.every((e) => e.status === 200)).toBe(true);
    },
    35_000,
  );
});
