import {
  ASSET_REGISTRY,
  getAssetByCoinGeckoBinanceSymbol,
  getAssetByCoinGeckoHyperliquidSymbol,
  getAssetByCoinGeckoId,
  getAssetByCoinGeckoPacificaSymbol,
  getAssetByCoinGeckoUnderlyingId,
  getAssetBySolanaMint,
} from '@/lib/assets';
import { getServerEnv, requireEnvKey } from '@/lib/env';
import { coingeckoFundingRateToFraction } from '@/lib/math';
import { recordApiCall, type RedisLedgerClient } from '@/lib/redis';
import { ALL_TRACKED_ASSETS, type ApiLedgerEntry, type AssetSymbol } from '@/lib/types';

const REQUEST_TIMEOUT_MS = 15_000;

interface RawCoinGeckoExchangeTicker {
  symbol?: string;
  base?: string;
  target?: string;
  coin_id?: string | null;
  contract_type?: string | null;
  last?: number | string | null;
  index?: number | string | null;
  index_basis_percentage?: number | string | null;
  bid_ask_spread?: number | string | null;
  funding_rate?: number | string | null;
  open_interest_usd?: number | string | null;
  open_interest?: number | string | null;
  h24_volume?: number | string | null;
  last_traded?: number | string | null;
  expired_at?: number | string | null;
}

interface RawCoinGeckoExchangeResponse {
  name?: string;
  tickers?: RawCoinGeckoExchangeTicker[];
}

interface RawCoinGeckoUnderlyingRow {
  id?: string;
  symbol?: string;
  name?: string;
  underlying_type?: string;
  current_price?: number | string | null;
  price_change_percentage_24h?: number | string | null;
  open_interest?: number | string | null;
  open_interest_change_percentage_1h?: number | string | null;
  open_interest_change_percentage_24h?: number | string | null;
  funding_rate?: number | string | null;
  total_volume?: number | string | null;
}

interface RawCoinGeckoOnchainTokenItem {
  id?: string;
  type?: string;
  attributes?: {
    address?: string;
    name?: string;
    symbol?: string;
    decimals?: number | string | null;
    coingecko_coin_id?: string | null;
    price_usd?: string | number | null;
  };
}

interface RawCoinGeckoOnchainMultiResponse {
  data?: RawCoinGeckoOnchainTokenItem[];
}

export interface CoinGeckoDerivativeTickerSnapshot {
  asset: AssetSymbol;
  venue: 'hyperliquid' | 'binance' | 'pacifica';
  exchangeId: 'hyperliquid' | 'binance_futures' | 'pacifica';
  symbol: string;
  base: string | null;
  target: string | null;
  contractType: string | null;
  /** Per-1-spot-token USD last price (`rawLastPrice / hyperliquidPriceScale`, i.e. `/ 1000` for BONK). */
  lastPrice: number | null;
  /** Per-1-spot-token USD index price (`rawIndexPrice / hyperliquidPriceScale`, i.e. `/ 1000` for BONK). */
  indexPrice: number | null;
  /** Raw contract `last` price prior to 1/scale adjustment. */
  rawLastPrice: number | null;
  /** Raw contract `index` price prior to 1/scale adjustment. */
  rawIndexPrice: number | null;
  /** Funding rate converted to decimal fraction per venue native period (`funding_rate / 100`). */
  fundingRatePerPeriod: number | null;
  /** Raw CoinGecko `funding_rate` reported in percentage points per venue period. */
  rawFundingRatePctPoints: number | null;
  indexBasisPercentage: number | null;
  bidAskSpread: number | null;
  openInterestUsd: number | null;
  h24Volume: number | null;
  /** Raw `last_traded` timestamp from CoinGecko (Unix seconds). */
  lastTraded: number | null;
  /** Normalized `last_traded` timestamp in Unix milliseconds. */
  lastTradedAtMs: number | null;
}

export interface CoinGeckoDerivativesResult {
  fetchedAt: number;
  byAsset: Partial<
    Record<
      AssetSymbol,
      Partial<Record<'hyperliquid' | 'binance' | 'pacifica', CoinGeckoDerivativeTickerSnapshot>>
    >
  >;
}

export interface CoinGeckoMegafilterTokenSnapshot {
  asset: AssetSymbol;
  coingeckoId: string;
  symbol: string;
  name: string;
  currentPrice: number | null;
  marketCapUsd: number | null;
  totalVolume24hUsd: number | null;
  priceChange24hPct: number | null;
}

export interface CoinGeckoSolanaMegafilterResult {
  fetchedAt: number;
  byAsset: Partial<Record<AssetSymbol, CoinGeckoMegafilterTokenSnapshot>>;
  totalScreenedCoins: number;
}

export interface CoinGeckoUnderlyingSnapshot {
  asset: AssetSymbol;
  id: string;
  symbol: string;
  name: string;
  openInterestUsd: number | null;
  oiChange1hPct: number | null;
  oiChange24hPct: number | null;
  /** Raw CoinGecko `funding_rate` in percentage points. */
  rawFundingRatePctPoints: number | null;
  /** `funding_rate` converted to decimal fraction (`/ 100`). */
  fundingRateFraction: number | null;
  /** Per-1-spot-token USD price (`rawCurrentPrice / hyperliquidPriceScale`, i.e. `/ 1000` for `1000bonk`). */
  currentPrice: number | null;
  /** Raw CoinGecko `current_price` (per 1,000 BONK for `1000bonk`). */
  rawCurrentPrice: number | null;
  priceChange24hPct: number | null;
  totalVolumeUsd: number | null;
}

export interface CoinGeckoUnderlyingsResult {
  fetchedAt: number;
  byAsset: Partial<Record<AssetSymbol, CoinGeckoUnderlyingSnapshot>>;
}

export interface CoinGeckoSolanaTokenPrice {
  asset: AssetSymbol;
  mint: string;
  priceUsd: number;
  decimals: number | null;
  symbol: string | null;
}

export interface CoinGeckoSolanaMidPricesResult {
  fetchedAt: number;
  /** Validated positive USD spot mid price per 1 unit of token, matched strictly by Solana mint address. */
  prices: Partial<Record<AssetSymbol, number>>;
  /** Detailed matched on-chain token records per asset. */
  tokens: Partial<Record<AssetSymbol, CoinGeckoSolanaTokenPrice>>;
}

function assertServerOnly(): void {
  if (typeof window !== 'undefined') {
    throw new Error('src/lib/clients/coingecko.ts is server-only and must never run in the browser.');
  }
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function sanitizeMessage(message: string, secret: string): string {
  if (!secret) {
    return message;
  }
  return message.split(secret).join('[REDACTED]');
}

function formatError(err: unknown, secret: string): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return sanitizeMessage(raw, secret);
}

async function safeRecordLedger(
  redis: RedisLedgerClient | null | undefined,
  entry: ApiLedgerEntry,
): Promise<void> {
  if (!redis) {
    return;
  }
  try {
    await recordApiCall(redis, entry);
  } catch {
    // Non-fatal: Redis ledger write errors must never break CoinGecko fetches.
  }
}

async function fetchCoinGeckoJson<T>(
  pathWithQuery: string,
  redis?: RedisLedgerClient | null,
): Promise<T> {
  assertServerOnly();
  const baseUrl = getServerEnv().COINGECKO_API_BASE_URL.replace(/\/+$/, '');
  const apiKey = requireEnvKey('COINGECKO_API_KEY');
  const url = `${baseUrl}${pathWithQuery}`;
  const endpointLabel = `GET ${pathWithQuery}`;

  const startMs = Date.now();
  let status = 0;
  let ledgerRecorded = false;

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'x-cg-pro-api-key': apiKey,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    status = response.status;
    const rawText = await response.text();
    const latencyMs = Math.max(0, Date.now() - startMs);

    if (!response.ok) {
      const snippet = sanitizeMessage(rawText.slice(0, 240), apiKey);
      const errMsg = `CoinGecko HTTP ${status} on ${endpointLabel}: ${snippet}`;
      ledgerRecorded = true;
      await safeRecordLedger(redis, {
        ts: Date.now(),
        source: 'coingecko',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus: 'MISS',
        error: errMsg,
      });
      throw new Error(errMsg);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText) as unknown;
    } catch (parseErr) {
      const errMsg = `CoinGecko invalid JSON on ${endpointLabel}: ${formatError(parseErr, apiKey)}`;
      ledgerRecorded = true;
      await safeRecordLedger(redis, {
        ts: Date.now(),
        source: 'coingecko',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus: 'MISS',
        error: errMsg,
      });
      throw new Error(errMsg);
    }

    ledgerRecorded = true;
    await safeRecordLedger(redis, {
      ts: Date.now(),
      source: 'coingecko',
      endpoint: endpointLabel,
      status,
      latencyMs,
      cacheStatus: 'MISS',
    });

    return parsed as T;
  } catch (err) {
    if (!ledgerRecorded) {
      const latencyMs = Math.max(0, Date.now() - startMs);
      await safeRecordLedger(redis, {
        ts: Date.now(),
        source: 'coingecko',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus: 'MISS',
        error: formatError(err, apiKey).slice(0, 300),
      });
    }
    throw err;
  }
}

function parseExchangeTickers(
  rawResponse: unknown,
  exchangeId: 'hyperliquid' | 'binance_futures' | 'pacifica',
  venue: 'hyperliquid' | 'binance' | 'pacifica',
): CoinGeckoDerivativeTickerSnapshot[] {
  if (!rawResponse || typeof rawResponse !== 'object') {
    throw new Error(`CoinGecko /derivatives/exchanges/${exchangeId} response was not an object`);
  }

  const tickers = (rawResponse as RawCoinGeckoExchangeResponse).tickers;
  if (!Array.isArray(tickers)) {
    throw new Error(
      `CoinGecko /derivatives/exchanges/${exchangeId} response is missing tickers array`,
    );
  }

  const results: CoinGeckoDerivativeTickerSnapshot[] = [];

  for (const ticker of tickers) {
    if (!ticker || typeof ticker !== 'object' || typeof ticker.symbol !== 'string') {
      continue;
    }

    if (ticker.contract_type && ticker.contract_type.toLowerCase() !== 'perpetual') {
      continue;
    }

    const assetCfg =
      exchangeId === 'hyperliquid'
        ? getAssetByCoinGeckoHyperliquidSymbol(ticker.symbol)
        : exchangeId === 'pacifica'
          ? getAssetByCoinGeckoPacificaSymbol(ticker.symbol)
          : getAssetByCoinGeckoBinanceSymbol(ticker.symbol);

    if (!assetCfg) {
      continue;
    }

    const scale = assetCfg.hyperliquidPriceScale;
    const rawLastPrice = parseFiniteNumber(ticker.last);
    const rawIndexPrice = parseFiniteNumber(ticker.index);
    const rawFundingRatePctPoints = parseFiniteNumber(ticker.funding_rate);
    const lastTraded = parseFiniteNumber(ticker.last_traded);

    const lastTradedAtMs =
      lastTraded !== null ? (lastTraded < 1e12 ? lastTraded * 1000 : lastTraded) : null;

    results.push({
      asset: assetCfg.symbol,
      venue,
      exchangeId,
      symbol: ticker.symbol,
      base: typeof ticker.base === 'string' ? ticker.base : null,
      target: typeof ticker.target === 'string' ? ticker.target : null,
      contractType: typeof ticker.contract_type === 'string' ? ticker.contract_type : null,
      lastPrice: rawLastPrice !== null && rawLastPrice > 0 ? rawLastPrice / scale : null,
      indexPrice: rawIndexPrice !== null && rawIndexPrice > 0 ? rawIndexPrice / scale : null,
      rawLastPrice,
      rawIndexPrice,
      fundingRatePerPeriod:
        rawFundingRatePctPoints !== null
          ? coingeckoFundingRateToFraction(rawFundingRatePctPoints)
          : null,
      rawFundingRatePctPoints,
      indexBasisPercentage: parseFiniteNumber(ticker.index_basis_percentage),
      bidAskSpread: parseFiniteNumber(ticker.bid_ask_spread),
      openInterestUsd: parseFiniteNumber(ticker.open_interest_usd ?? ticker.open_interest),
      h24Volume: parseFiniteNumber(ticker.h24_volume),
      lastTraded,
      lastTradedAtMs,
    });
  }

  return results;
}

/**
 * Fetch live unexpired perpetual derivative tickers from CoinGecko Pro for both
 * Hyperliquid (`SOL-USD`, `JUP-USD`, `KBONK-USD`, `WIF-USD`) and Binance Futures
 * (`SOLUSDT`, `JUPUSDT`, `1000BONKUSDT`, `WIFUSDT`) in 2 exchange-specific requests.
 *
 * - Converts CoinGecko `funding_rate` percentage points via `coingeckoFundingRateToFraction` (`/ 100`).
 * - Rescales `KBONK-USD` and `1000BONKUSDT` `last` / `index` prices by `1 / 1000` to per-1-BONK USD.
 */
export async function fetchCoinGeckoDerivatives(
  redis?: RedisLedgerClient | null,
): Promise<CoinGeckoDerivativesResult> {
  const [hlRaw, binanceRaw] = await Promise.all([
    fetchCoinGeckoJson<unknown>(
      '/derivatives/exchanges/hyperliquid?include_tickers=unexpired',
      redis,
    ),
    fetchCoinGeckoJson<unknown>(
      '/derivatives/exchanges/binance_futures?include_tickers=unexpired',
      redis,
    ),
  ]);

  const hlTickers = parseExchangeTickers(hlRaw, 'hyperliquid', 'hyperliquid');
  const binanceTickers = parseExchangeTickers(binanceRaw, 'binance_futures', 'binance');

  const byAsset: CoinGeckoDerivativesResult['byAsset'] = {};
  for (const snapshot of [...hlTickers, ...binanceTickers]) {
    const existing = byAsset[snapshot.asset] ?? {};
    existing[snapshot.venue] = snapshot;
    byAsset[snapshot.asset] = existing;
  }

  return {
    fetchedAt: Date.now(),
    byAsset,
  };
}

/**
 * Fetch live unexpired perpetual tickers from **Pacifica** (Solana-native perpetual DEX,
 * 1-hour settlement interval) via CoinGecko Pro `/derivatives/exchanges/pacifica?include_tickers=unexpired`.
 */
export async function fetchCoinGeckoPacificaDerivatives(
  redis?: RedisLedgerClient | null,
): Promise<Partial<Record<AssetSymbol, CoinGeckoDerivativeTickerSnapshot>>> {
  const raw = await fetchCoinGeckoJson<unknown>(
    '/derivatives/exchanges/pacifica?include_tickers=unexpired',
    redis,
  );
  const tickers = parseExchangeTickers(raw, 'pacifica', 'pacifica');
  const byAsset: Partial<Record<AssetSymbol, CoinGeckoDerivativeTickerSnapshot>> = {};
  for (const snap of tickers) {
    byAsset[snap.asset] = snap;
  }
  return byAsset;
}

interface RawMegafilterCoinRow {
  id?: string;
  symbol?: string;
  name?: string;
  current_price?: number | string | null;
  market_cap?: number | string | null;
  total_volume?: number | string | null;
  price_change_percentage_24h?: number | string | null;
}

/**
 * Fetch CoinGecko Pro `/coins/markets` for ALL 27 tracked Solana assets in 1 single API call
 * (`ids` covers native `solana` plus all 26 SPL tokens) so every Long-Tail Scanner row gets live
 * market cap, 24h volume, and 24h price change.
 */
export async function fetchCoinGeckoSolanaMegafilter(
  redis?: RedisLedgerClient | null,
): Promise<CoinGeckoSolanaMegafilterResult> {
  const ids = ALL_TRACKED_ASSETS.map((symbol) => ASSET_REGISTRY[symbol].coingeckoId).join(',');
  const raw = await fetchCoinGeckoJson<unknown>(
    `/coins/markets?vs_currency=usd&ids=${ids}&order=market_cap_desc&per_page=50&page=1`,
    redis,
  );

  const rows: RawMegafilterCoinRow[] = Array.isArray(raw)
    ? (raw as RawMegafilterCoinRow[])
    : raw && typeof raw === 'object' && Array.isArray((raw as { data?: unknown }).data)
      ? ((raw as { data: RawMegafilterCoinRow[] }).data)
      : [];

  const byAsset: Partial<Record<AssetSymbol, CoinGeckoMegafilterTokenSnapshot>> = {};
  for (const row of rows) {
    if (!row || typeof row !== 'object' || typeof row.id !== 'string') {
      continue;
    }
    const cfg = getAssetByCoinGeckoId(row.id);
    if (!cfg) {
      continue;
    }
    byAsset[cfg.symbol] = {
      asset: cfg.symbol,
      coingeckoId: row.id,
      symbol: typeof row.symbol === 'string' ? row.symbol.toUpperCase() : cfg.symbol,
      name: typeof row.name === 'string' ? row.name : cfg.name,
      currentPrice: parseFiniteNumber(row.current_price),
      marketCapUsd: parseFiniteNumber(row.market_cap),
      totalVolume24hUsd: parseFiniteNumber(row.total_volume),
      priceChange24hPct: parseFiniteNumber(row.price_change_percentage_24h),
    };
  }

  return {
    fetchedAt: Date.now(),
    byAsset,
    totalScreenedCoins: rows.length,
  };
}

/**
 * Fetch CoinGecko Pro `/derivatives/underlyings?per_page=250&page=1` (1 call for all 4 assets)
 * and match strictly by exact underlying `id` (`solana`, `jupiter-exchange-solana`, `1000bonk`, `dogwifcoin`).
 */
export async function fetchCoinGeckoUnderlyings(
  redis?: RedisLedgerClient | null,
): Promise<CoinGeckoUnderlyingsResult> {
  const raw = await fetchCoinGeckoJson<unknown>(
    '/derivatives/underlyings?per_page=250&page=1',
    redis,
  );

  let rows: RawCoinGeckoUnderlyingRow[];
  if (Array.isArray(raw)) {
    rows = raw as RawCoinGeckoUnderlyingRow[];
  } else if (
    raw &&
    typeof raw === 'object' &&
    Array.isArray((raw as { data?: unknown }).data)
  ) {
    rows = (raw as { data: RawCoinGeckoUnderlyingRow[] }).data;
  } else {
    throw new Error('CoinGecko /derivatives/underlyings response was not an array');
  }

  const byAsset: CoinGeckoUnderlyingsResult['byAsset'] = {};

  for (const row of rows) {
    if (!row || typeof row !== 'object' || typeof row.id !== 'string') {
      continue;
    }

    const assetCfg = getAssetByCoinGeckoUnderlyingId(row.id);
    if (!assetCfg) {
      continue;
    }

    const rawFundingRatePctPoints = parseFiniteNumber(row.funding_rate);
    const rawCurrentPrice = parseFiniteNumber(row.current_price);
    const scale = assetCfg.hyperliquidPriceScale;

    byAsset[assetCfg.symbol] = {
      asset: assetCfg.symbol,
      id: row.id,
      symbol: typeof row.symbol === 'string' ? row.symbol : assetCfg.symbol.toLowerCase(),
      name: typeof row.name === 'string' ? row.name : assetCfg.name,
      openInterestUsd: parseFiniteNumber(row.open_interest),
      oiChange1hPct: parseFiniteNumber(row.open_interest_change_percentage_1h),
      oiChange24hPct: parseFiniteNumber(row.open_interest_change_percentage_24h),
      rawFundingRatePctPoints,
      fundingRateFraction:
        rawFundingRatePctPoints !== null
          ? coingeckoFundingRateToFraction(rawFundingRatePctPoints)
          : null,
      currentPrice: rawCurrentPrice !== null && rawCurrentPrice > 0 ? rawCurrentPrice / scale : null,
      rawCurrentPrice,
      priceChange24hPct: parseFiniteNumber(row.price_change_percentage_24h),
      totalVolumeUsd: parseFiniteNumber(row.total_volume),
    };
  }

  return {
    fetchedAt: Date.now(),
    byAsset,
  };
}

/**
 * Fetch live Solana on-chain spot USD mid prices for ALL 27 tracked Solana assets in ONE single
 * CoinGecko Pro call (`27 <= 30` multi-token address cap):
 * `GET /onchain/networks/solana/tokens/multi/{commaSeparatedMints}`.
 *
 * Matches tokens STRICTLY by `attributes.address` (Solana mint address, NOT symbol or `coingecko_coin_id`)
 * and validates `Number(attributes.price_usd)` is finite and `> 0`.
 */
export async function fetchCoinGeckoSolanaMidPrices(
  redis?: RedisLedgerClient | null,
): Promise<CoinGeckoSolanaMidPricesResult> {
  const mints = ALL_TRACKED_ASSETS.map((symbol) => ASSET_REGISTRY[symbol].solanaMint).join(',');
  const raw = await fetchCoinGeckoJson<unknown>(
    `/onchain/networks/solana/tokens/multi/${mints}`,
    redis,
  );

  if (
    !raw ||
    typeof raw !== 'object' ||
    !Array.isArray((raw as RawCoinGeckoOnchainMultiResponse).data)
  ) {
    throw new Error(
      'CoinGecko /onchain/networks/solana/tokens/multi response is missing JSON:API data array',
    );
  }

  const prices: Partial<Record<AssetSymbol, number>> = {};
  const tokens: Partial<Record<AssetSymbol, CoinGeckoSolanaTokenPrice>> = {};

  for (const item of (raw as RawCoinGeckoOnchainMultiResponse).data ?? []) {
    if (!item || typeof item !== 'object' || !item.attributes || typeof item.attributes !== 'object') {
      continue;
    }

    const address = item.attributes.address;
    if (typeof address !== 'string' || address.length === 0) {
      continue;
    }

    // Match STRICTLY by Solana mint address — never by symbol (`$WIF`, `Bonk`) or `coingecko_coin_id` (`wrapped-solana`).
    const assetCfg = getAssetBySolanaMint(address);
    if (!assetCfg) {
      continue;
    }

    const priceUsd = parseFiniteNumber(item.attributes.price_usd);
    if (priceUsd === null || priceUsd <= 0) {
      continue;
    }

    prices[assetCfg.symbol] = priceUsd;
    tokens[assetCfg.symbol] = {
      asset: assetCfg.symbol,
      mint: address,
      priceUsd,
      decimals: parseFiniteNumber(item.attributes.decimals),
      symbol: typeof item.attributes.symbol === 'string' ? item.attributes.symbol : null,
    };
  }

  return {
    fetchedAt: Date.now(),
    prices,
    tokens,
  };
}
