import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchCoinGeckoDerivatives,
  fetchCoinGeckoSolanaMidPrices,
  fetchCoinGeckoUnderlyings,
} from '@/lib/clients/coingecko';
import type { RedisLedgerClient } from '@/lib/redis';
import type { ApiLedgerEntry } from '@/lib/types';

const TEST_CG_KEY = 'CG-TEST-SECRET-KEY-99999';

function createMockLedgerRedis(): {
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

describe('CoinGecko Pro API client', () => {
  const originalBase = process.env.COINGECKO_API_BASE_URL;
  const originalKey = process.env.COINGECKO_API_KEY;

  beforeEach(() => {
    process.env.COINGECKO_API_BASE_URL = 'https://pro-api.coingecko.com/api/v3';
    process.env.COINGECKO_API_KEY = TEST_CG_KEY;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalBase === undefined) {
      delete process.env.COINGECKO_API_BASE_URL;
    } else {
      process.env.COINGECKO_API_BASE_URL = originalBase;
    }
    if (originalKey === undefined) {
      delete process.env.COINGECKO_API_KEY;
    } else {
      process.env.COINGECKO_API_KEY = originalKey;
    }
  });

  it('fetches Hyperliquid & Binance Futures exchange tickers, divides funding_rate by 100, and rescales BONK 1000x', async () => {
    const hlExchangePayload = {
      name: 'Hyperliquid (Futures)',
      tickers: [
        {
          symbol: 'SOL-USD',
          base: 'SOL',
          target: 'USDC',
          contract_type: 'perpetual',
          last: 62.66,
          index: 62.69,
          index_basis_percentage: -0.048,
          bid_ask_spread: 0.00016,
          funding_rate: 0.001,
          open_interest_usd: 277000000,
          h24_volume: 277797999,
          last_traded: 1796575261,
        },
        {
          symbol: 'JUP-USD',
          base: 'JUP',
          target: 'USDC',
          contract_type: 'perpetual',
          last: 0.216,
          index: 0.21585,
          index_basis_percentage: 0.074,
          bid_ask_spread: 0.00036878,
          funding_rate: 0.001,
          open_interest_usd: 3290811.75795,
          h24_volume: 19709359,
          last_traded: 1796575261,
        },
        {
          symbol: 'KBONK-USD',
          base: 'KBONK',
          target: 'USDC',
          contract_type: 'perpetual',
          last: 0.001894,
          index: 0.001897,
          index_basis_percentage: -0.158,
          bid_ask_spread: 0.00053,
          funding_rate: -0.012,
          open_interest_usd: 1752857.68,
          h24_volume: 422188.27,
          last_traded: 1796575260,
        },
        {
          symbol: 'WIF-USD',
          base: 'WIF',
          target: 'USDC',
          contract_type: 'perpetual',
          last: 0.12911,
          index: 0.12935,
          index_basis_percentage: -0.185,
          bid_ask_spread: 0.0004,
          funding_rate: -0.004,
          open_interest_usd: 2116357.95,
          h24_volume: 895612.2,
          last_traded: 1796575259,
        },
        {
          symbol: 'BTC-USD',
          base: 'BTC',
          target: 'USDC',
          contract_type: 'perpetual',
          last: 90000,
          index: 90000,
          funding_rate: 0.001,
          open_interest_usd: 1000000000,
        },
      ],
    };

    const binanceExchangePayload = {
      name: 'Binance (Futures)',
      tickers: [
        {
          symbol: 'SOLUSDT',
          base: 'SOL',
          target: 'USDT',
          contract_type: 'perpetual',
          last: 62.66,
          index: 62.6901902,
          index_basis_percentage: 0.048,
          bid_ask_spread: 0.00015974,
          funding_rate: -0.001,
          open_interest_usd: 641421569.18,
          h24_volume: 35834432.86,
          last_traded: 1796575254,
        },
        {
          symbol: 'JUPUSDT',
          base: 'JUP',
          target: 'USDT',
          contract_type: 'perpetual',
          last: 0.2165,
          index: 0.2164,
          index_basis_percentage: 0.046,
          bid_ask_spread: 0.00046,
          funding_rate: -0.008,
          open_interest_usd: 18500000,
          h24_volume: 14000000,
          last_traded: 1796575250,
        },
        {
          symbol: '1000BONKUSDT',
          base: '1000BONK',
          target: 'USDT',
          contract_type: 'perpetual',
          last: 0.0019,
          index: 0.001902,
          index_basis_percentage: -0.105,
          bid_ask_spread: 0.00052,
          funding_rate: -0.026,
          open_interest_usd: 11200000,
          h24_volume: 85000000,
          last_traded: 1796575251,
        },
        {
          symbol: 'WIFUSDT',
          base: 'WIF',
          target: 'USDT',
          contract_type: 'perpetual',
          last: 0.1294,
          index: 0.1295,
          index_basis_percentage: -0.077,
          bid_ask_spread: 0.00038,
          funding_rate: 0.004,
          open_interest_usd: 22400000,
          h24_volume: 115000000,
          last_traded: 1796575252,
        },
        {
          // Non-target USDC contract on Binance should be ignored
          symbol: 'SOLUSDC',
          base: 'SOL',
          target: 'USDC',
          contract_type: 'perpetual',
          last: 62.66,
          funding_rate: 0.01,
        },
      ],
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/derivatives/exchanges/hyperliquid')) {
        return jsonResponse(hlExchangePayload);
      }
      if (url.includes('/derivatives/exchanges/binance_futures')) {
        return jsonResponse(binanceExchangePayload);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    const { redis, entries } = createMockLedgerRedis();

    const result = await fetchCoinGeckoDerivatives(redis);

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchSpy.mock.calls) {
      expect(String(url)).toContain('include_tickers=unexpired');
      expect(String(url)).not.toContain(TEST_CG_KEY);
      expect((init?.headers as Record<string, string>)['x-cg-pro-api-key']).toBe(TEST_CG_KEY);
    }

    // Funding rate converted from % points -> decimal fraction (/ 100)
    expect(result.byAsset.JUP?.binance?.rawFundingRatePctPoints).toBe(-0.008);
    expect(result.byAsset.JUP?.binance?.fundingRatePerPeriod).toBeCloseTo(-0.00008, 12);
    expect(result.byAsset.BONK?.binance?.fundingRatePerPeriod).toBeCloseTo(-0.00026, 12);
    expect(result.byAsset.BONK?.hyperliquid?.fundingRatePerPeriod).toBeCloseTo(-0.00012, 12);
    expect(result.byAsset.WIF?.binance?.fundingRatePerPeriod).toBeCloseTo(0.00004, 12);

    // KBONK-USD & 1000BONKUSDT prices rescaled by 1 / 1000 to per-1-BONK USD
    expect(result.byAsset.BONK?.hyperliquid?.lastPrice).toBeCloseTo(0.000001894, 15);
    expect(result.byAsset.BONK?.hyperliquid?.indexPrice).toBeCloseTo(0.000001897, 15);
    expect(result.byAsset.BONK?.binance?.lastPrice).toBeCloseTo(0.0000019, 15);
    expect(result.byAsset.BONK?.binance?.indexPrice).toBeCloseTo(0.000001902, 15);

    // SOL & JUP stay 1x and capture full fields
    expect(result.byAsset.SOL?.binance?.lastPrice).toBeCloseTo(62.66, 10);
    expect(result.byAsset.SOL?.binance?.openInterestUsd).toBeCloseTo(641421569.18, 4);
    expect(result.byAsset.SOL?.binance?.lastTraded).toBe(1796575254);
    expect(result.byAsset.SOL?.binance?.lastTradedAtMs).toBe(1796575254000);
    expect(result.byAsset.JUP?.hyperliquid?.indexBasisPercentage).toBeCloseTo(0.074, 8);
    expect(result.byAsset.JUP?.hyperliquid?.bidAskSpread).toBeCloseTo(0.00036878, 10);

    // Ledger entries logged cleanly without leaking API key
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => e.source === 'coingecko' && e.status === 200)).toBe(true);
    expect(JSON.stringify(entries)).not.toContain(TEST_CG_KEY);
  });

  it('fetches /derivatives/underlyings?per_page=250&page=1 and maps 1000bonk strictly to BONK', async () => {
    const mockUnderlyings = [
      {
        id: 'solana',
        symbol: 'sol',
        name: 'Solana',
        underlying_type: 'coin',
        current_price: 62.29239623110149,
        price_change_percentage_24h: 11.5443,
        open_interest: 3884096845.4,
        open_interest_change_percentage_1h: 1.262507211670599,
        open_interest_change_percentage_24h: 11.368229821942085,
        funding_rate: -0.0006965949342169174,
        total_volume: 58232530146.53,
      },
      {
        id: 'jupiter-exchange-solana',
        symbol: 'jup',
        name: 'Jupiter',
        underlying_type: 'coin',
        current_price: 0.216203,
        price_change_percentage_24h: 8.12,
        open_interest: 49808644.5,
        open_interest_change_percentage_1h: 0.8501,
        open_interest_change_percentage_24h: 7.0542,
        funding_rate: -0.017101,
        total_volume: 535398180.4,
      },
      {
        id: '1000bonk',
        symbol: '1000bonk',
        name: '1000BONK',
        underlying_type: 'coin',
        current_price: 0.0019000854089925823,
        price_change_percentage_24h: 12.6304,
        open_interest: 20873110.74,
        open_interest_change_percentage_1h: -0.4030565135085866,
        open_interest_change_percentage_24h: 10.076356486964176,
        funding_rate: -0.02254411324748076,
        total_volume: 193215499.8,
      },
      {
        id: 'dogwifcoin',
        symbol: 'wif',
        name: 'dogwifhat',
        underlying_type: 'coin',
        current_price: 0.129627,
        price_change_percentage_24h: 5.5,
        open_interest: 43191425.92,
        open_interest_change_percentage_1h: 2.5257,
        open_interest_change_percentage_24h: 3.389,
        funding_rate: -0.052763,
        total_volume: 468509726.98,
      },
    ];

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse(mockUnderlyings));
    const { redis, entries } = createMockLedgerRedis();

    const result = await fetchCoinGeckoUnderlyings(redis);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(
      'https://pro-api.coingecko.com/api/v3/derivatives/underlyings?per_page=250&page=1',
    );

    expect(result.byAsset.SOL?.openInterestUsd).toBeCloseTo(3884096845.4, 2);
    expect(result.byAsset.SOL?.oiChange1hPct).toBeCloseTo(1.2625072, 6);
    expect(result.byAsset.SOL?.oiChange24hPct).toBeCloseTo(11.3682298, 6);
    expect(result.byAsset.JUP?.id).toBe('jupiter-exchange-solana');
    expect(result.byAsset.WIF?.id).toBe('dogwifcoin');

    // 1000bonk mapped to BONK and currentPrice rescaled to per-1-BONK USD
    expect(result.byAsset.BONK?.id).toBe('1000bonk');
    expect(result.byAsset.BONK?.openInterestUsd).toBeCloseTo(20873110.74, 2);
    expect(result.byAsset.BONK?.oiChange1hPct).toBeCloseTo(-0.4030565, 6);
    expect(result.byAsset.BONK?.oiChange24hPct).toBeCloseTo(10.076356, 5);
    expect(result.byAsset.BONK?.rawCurrentPrice).toBeCloseTo(0.0019000854089925823, 15);
    expect(result.byAsset.BONK?.currentPrice).toBeCloseTo(0.0019000854089925823 / 1000, 18);
    expect(result.byAsset.BONK?.fundingRateFraction).toBeCloseTo(-0.00022544113, 10);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.endpoint).toBe('GET /derivatives/underlyings?per_page=250&page=1');
  });

  it('fetches Solana on-chain multi-token mid prices matching STRICTLY by attributes.address mint', async () => {
    // Exact JSON:API payload structure from docs/day1-findings.md section 2c
    const mockMulti = {
      data: [
        {
          id: 'solana_So11111111111111111111111111111111111111112',
          type: 'token',
          attributes: {
            address: 'So11111111111111111111111111111111111111112',
            symbol: 'SOL',
            decimals: 9,
            coingecko_coin_id: 'wrapped-solana',
            price_usd: '62.1080073434',
          },
        },
        {
          id: 'solana_JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
          type: 'token',
          attributes: {
            address: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
            symbol: 'JUP',
            decimals: 6,
            coingecko_coin_id: 'jupiter-exchange-solana',
            price_usd: '0.2169312588',
          },
        },
        {
          id: 'solana_DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
          type: 'token',
          attributes: {
            address: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
            symbol: 'Bonk',
            decimals: 5,
            coingecko_coin_id: 'bonk',
            price_usd: '0.000001895208907',
          },
        },
        {
          id: 'solana_EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
          type: 'token',
          attributes: {
            address: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
            symbol: '$WIF',
            decimals: 6,
            coingecko_coin_id: 'dogwifcoin',
            price_usd: '0.1290651881',
          },
        },
        {
          // Spoofed token using symbol "SOL" with a different mint MUST be ignored
          id: 'solana_FAKE_MINT',
          type: 'token',
          attributes: {
            address: 'FakeMintAddress111111111111111111111111111111',
            symbol: 'SOL',
            decimals: 9,
            coingecko_coin_id: 'solana',
            price_usd: '999999.0',
          },
        },
        {
          // Invalid non-positive price_usd must not overwrite or fabricate values
          id: 'solana_ZERO_MINT',
          type: 'token',
          attributes: {
            address: 'ZeroMintAddress111111111111111111111111111111',
            symbol: 'ZERO',
            decimals: 6,
            price_usd: '0',
          },
        },
      ],
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse(mockMulti));
    const { redis, entries } = createMockLedgerRedis();

    const result = await fetchCoinGeckoSolanaMidPrices(redis);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const calledUrl = String(fetchSpy.mock.calls[0]?.[0]);
    expect(calledUrl.startsWith('https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/multi/')).toBe(true);
    expect(calledUrl).toContain('So11111111111111111111111111111111111111112');
    expect(calledUrl).toContain('JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN');
    expect(calledUrl).toContain('pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn');

    expect(result.prices.SOL).toBeCloseTo(62.1080073434, 10);
    expect(result.prices.JUP).toBeCloseTo(0.2169312588, 10);
    expect(result.prices.BONK).toBeCloseTo(0.000001895208907, 15);
    expect(result.prices.WIF).toBeCloseTo(0.1290651881, 10);
    expect(result.tokens.WIF?.symbol).toBe('$WIF');

    expect(entries).toHaveLength(1);
    expect(entries[0]?.source).toBe('coingecko');
  });

  it('throws cleanly without exposing API key when COINGECKO_API_KEY is missing or HTTP fails', async () => {
    process.env.COINGECKO_API_KEY = '';
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await expect(fetchCoinGeckoUnderlyings()).rejects.toThrow('COINGECKO_API_KEY');
    expect(fetchSpy).not.toHaveBeenCalled();

    // Now test HTTP 429 error redaction
    process.env.COINGECKO_API_KEY = TEST_CG_KEY;
    fetchSpy.mockResolvedValueOnce(
      new Response(`Rate limit exceeded for key ${TEST_CG_KEY}`, { status: 429 }),
    );
    const { redis, entries } = createMockLedgerRedis();

    await expect(fetchCoinGeckoUnderlyings(redis)).rejects.toThrow(/CoinGecko HTTP 429/);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.status).toBe(429);
    expect(entries[0]?.error).not.toContain(TEST_CG_KEY);
    expect(entries[0]?.error).toContain('[REDACTED]');
  });
});
