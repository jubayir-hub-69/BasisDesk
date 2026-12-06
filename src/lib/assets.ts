import { ASSETS, type AssetConfig, type AssetSymbol } from '@/lib/types';

/** Solana mainnet USDC mint address (SPL Token, 6 decimals). */
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' as const;

/** Solana mainnet USDC decimal places. */
export const USDC_DECIMALS = 6 as const;

/**
 * Canonical asset registry verified live against Hyperliquid Info API,
 * CoinGecko Pro API, and Solana mainnet RPC (`docs/day1-findings.md`).
 */
export const ASSET_REGISTRY: Readonly<Record<AssetSymbol, AssetConfig>> = Object.freeze({
  SOL: Object.freeze({
    symbol: 'SOL',
    name: 'Solana',
    solanaMint: 'So11111111111111111111111111111111111111112',
    decimals: 9,
    hyperliquidCoin: 'SOL',
    hyperliquidPriceScale: 1,
    coingeckoId: 'solana',
    coingeckoUnderlyingId: 'solana',
    coingeckoHyperliquidSymbol: 'SOL-USD',
    coingeckoBinanceSymbol: 'SOLUSDT',
  }),
  JUP: Object.freeze({
    symbol: 'JUP',
    name: 'Jupiter',
    solanaMint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    decimals: 6,
    hyperliquidCoin: 'JUP',
    hyperliquidPriceScale: 1,
    coingeckoId: 'jupiter-exchange-solana',
    coingeckoUnderlyingId: 'jupiter-exchange-solana',
    coingeckoHyperliquidSymbol: 'JUP-USD',
    coingeckoBinanceSymbol: 'JUPUSDT',
  }),
  BONK: Object.freeze({
    symbol: 'BONK',
    name: 'Bonk',
    solanaMint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
    decimals: 5,
    hyperliquidCoin: 'kBONK',
    hyperliquidPriceScale: 1000,
    coingeckoId: 'bonk',
    coingeckoUnderlyingId: '1000bonk',
    coingeckoHyperliquidSymbol: 'KBONK-USD',
    coingeckoBinanceSymbol: '1000BONKUSDT',
  }),
  WIF: Object.freeze({
    symbol: 'WIF',
    name: 'dogwifhat',
    solanaMint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
    decimals: 6,
    hyperliquidCoin: 'WIF',
    hyperliquidPriceScale: 1,
    coingeckoId: 'dogwifcoin',
    coingeckoUnderlyingId: 'dogwifcoin',
    coingeckoHyperliquidSymbol: 'WIF-USD',
    coingeckoBinanceSymbol: 'WIFUSDT',
  }),
});

/** Ordered list of all supported asset configurations. */
export const ASSET_LIST: readonly AssetConfig[] = Object.freeze(
  ASSETS.map((symbol) => ASSET_REGISTRY[symbol]),
);

const BY_HYPERLIQUID_COIN = new Map<string, AssetConfig>(
  ASSET_LIST.map((cfg) => [cfg.hyperliquidCoin, cfg]),
);

const BY_SOLANA_MINT = new Map<string, AssetConfig>(
  ASSET_LIST.map((cfg) => [cfg.solanaMint, cfg]),
);

const BY_COINGECKO_UNDERLYING_ID = new Map<string, AssetConfig>(
  ASSET_LIST.map((cfg) => [cfg.coingeckoUnderlyingId.toLowerCase(), cfg]),
);

const BY_COINGECKO_HL_SYMBOL = new Map<string, AssetConfig>(
  ASSET_LIST.map((cfg) => [cfg.coingeckoHyperliquidSymbol.toUpperCase(), cfg]),
);

const BY_COINGECKO_BINANCE_SYMBOL = new Map<string, AssetConfig>(
  ASSET_LIST.map((cfg) => [cfg.coingeckoBinanceSymbol.toUpperCase(), cfg]),
);

/**
 * Type guard checking whether a string is a supported canonical `AssetSymbol`.
 */
export function isAssetSymbol(value: string): value is AssetSymbol {
  return Object.prototype.hasOwnProperty.call(ASSET_REGISTRY, value);
}

/**
 * Case-insensitive helper that trims and normalizes an input string to an `AssetSymbol`,
 * or returns `null` if unsupported.
 */
export function normalizeAssetSymbol(value: string): AssetSymbol | null {
  const upper = value.trim().toUpperCase();
  return isAssetSymbol(upper) ? upper : null;
}

/**
 * Retrieve the canonical `AssetConfig` for a supported asset symbol.
 */
export function getAssetConfig(symbol: AssetSymbol): AssetConfig {
  if (!isAssetSymbol(symbol)) {
    throw new RangeError(`Unsupported asset symbol: "${String(symbol)}"`);
  }
  return ASSET_REGISTRY[symbol];
}

/** Look up an asset config by exact Hyperliquid perp coin name (e.g. `'kBONK'` -> BONK). */
export function getAssetByHyperliquidCoin(coin: string): AssetConfig | null {
  return BY_HYPERLIQUID_COIN.get(coin) ?? null;
}

/** Look up an asset config by exact case-sensitive Solana SPL mint address. */
export function getAssetBySolanaMint(mint: string): AssetConfig | null {
  return BY_SOLANA_MINT.get(mint) ?? null;
}

/** Look up an asset config by exact CoinGecko `/derivatives/underlyings` ID (e.g. `'1000bonk'`). */
export function getAssetByCoinGeckoUnderlyingId(id: string): AssetConfig | null {
  return BY_COINGECKO_UNDERLYING_ID.get(id.trim().toLowerCase()) ?? null;
}

/** Look up an asset config by CoinGecko Hyperliquid exchange ticker symbol (e.g. `'KBONK-USD'`). */
export function getAssetByCoinGeckoHyperliquidSymbol(symbol: string): AssetConfig | null {
  return BY_COINGECKO_HL_SYMBOL.get(symbol.trim().toUpperCase()) ?? null;
}

/** Look up an asset config by CoinGecko Binance Futures exchange ticker symbol (e.g. `'1000BONKUSDT'`). */
export function getAssetByCoinGeckoBinanceSymbol(symbol: string): AssetConfig | null {
  return BY_COINGECKO_BINANCE_SYMBOL.get(symbol.trim().toUpperCase()) ?? null;
}
