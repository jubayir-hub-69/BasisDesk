import {
  ALL_TRACKED_ASSETS,
  ASSETS,
  type AssetConfig,
  type AssetSymbol,
  type DeepAssetSymbol,
} from '@/lib/types';

/** Solana mainnet USDC mint address (SPL Token, 6 decimals). */
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' as const;

/** Solana mainnet USDC decimal places. */
export const USDC_DECIMALS = 6 as const;

/**
 * Canonical 27-asset Solana-ecosystem perpetual registry verified live against
 * Hyperliquid Info API (`metaAndAssetCtxs`), CoinGecko Pro API (`/onchain/networks/solana/tokens/multi`,
 * `/derivatives/underlyings`, `/derivatives/exchanges/pacifica`), and Solana Mainnet RPC (`getTokenSupply`).
 *
 * - Tier 2 (`ASSETS`, 10 assets): 4 core (`SOL`, `JUP`, `BONK`, `WIF`) + 6 highest-OI long-tail
 *   (`PUMP`, `FARTCOIN`, `GRASS`, `PYTH`, `JTO`, `MET`) with precomputed $1k/$10k/$50k Jupiter quotes.
 * - Tier 1 (`SCANNER_ONLY_ASSETS`, 17 assets): full live perp + on-chain spot screening with 0
 *   background Jupiter calls and on-demand quotes when inspecting `/asset/[symbol]`.
 */
export const ASSET_REGISTRY: Readonly<Record<AssetSymbol, AssetConfig>> = Object.freeze({
  // ── Core 4 (Tier 2 Deep Quoted) ──────────────────────────────────────────────
  SOL: Object.freeze({
    symbol: 'SOL',
    name: 'Solana',
    tier: 'core',
    solanaMint: 'So11111111111111111111111111111111111111112',
    decimals: 9,
    hyperliquidCoin: 'SOL',
    hyperliquidPriceScale: 1,
    coingeckoId: 'solana',
    coingeckoUnderlyingId: 'solana',
    coingeckoHyperliquidSymbol: 'SOL-USD',
    coingeckoBinanceSymbol: 'SOLUSDT',
    coingeckoPacificaSymbol: 'SOL-PERP_USDC',
  }),
  JUP: Object.freeze({
    symbol: 'JUP',
    name: 'Jupiter',
    tier: 'core',
    solanaMint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    decimals: 6,
    hyperliquidCoin: 'JUP',
    hyperliquidPriceScale: 1,
    coingeckoId: 'jupiter-exchange-solana',
    coingeckoUnderlyingId: 'jupiter-exchange-solana',
    coingeckoHyperliquidSymbol: 'JUP-USD',
    coingeckoBinanceSymbol: 'JUPUSDT',
    coingeckoPacificaSymbol: 'JUP-PERP_USDC',
  }),
  BONK: Object.freeze({
    symbol: 'BONK',
    name: 'Bonk',
    tier: 'core',
    solanaMint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
    decimals: 5,
    hyperliquidCoin: 'kBONK',
    hyperliquidPriceScale: 1000,
    coingeckoId: 'bonk',
    coingeckoUnderlyingId: '1000bonk',
    coingeckoHyperliquidSymbol: 'KBONK-USD',
    coingeckoBinanceSymbol: '1000BONKUSDT',
    coingeckoPacificaSymbol: 'KBONK-PERP_USDC',
  }),
  WIF: Object.freeze({
    symbol: 'WIF',
    name: 'dogwifhat',
    tier: 'core',
    solanaMint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
    decimals: 6,
    hyperliquidCoin: 'WIF',
    hyperliquidPriceScale: 1,
    coingeckoId: 'dogwifcoin',
    coingeckoUnderlyingId: 'dogwifcoin',
    coingeckoHyperliquidSymbol: 'WIF-USD',
    coingeckoBinanceSymbol: 'WIFUSDT',
    coingeckoPacificaSymbol: 'WIF-PERP_USDC',
  }),

  // ── Deep Long-Tail 6 (Tier 2 Deep Quoted) ───────────────────────────────────
  PUMP: Object.freeze({
    symbol: 'PUMP',
    name: 'Pump.fun',
    tier: 'deep_long_tail',
    solanaMint: 'pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn',
    decimals: 6,
    hyperliquidCoin: 'PUMP',
    hyperliquidPriceScale: 1,
    coingeckoId: 'pump-fun',
    coingeckoUnderlyingId: 'pump-fun',
    coingeckoHyperliquidSymbol: 'PUMP-USD',
    coingeckoBinanceSymbol: 'PUMPUSDT',
    coingeckoPacificaSymbol: 'PUMP-PERP_USDC',
  }),
  FARTCOIN: Object.freeze({
    symbol: 'FARTCOIN',
    name: 'Fartcoin',
    tier: 'deep_long_tail',
    solanaMint: '9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump',
    decimals: 6,
    hyperliquidCoin: 'FARTCOIN',
    hyperliquidPriceScale: 1,
    coingeckoId: 'fartcoin',
    coingeckoUnderlyingId: 'fartcoin',
    coingeckoHyperliquidSymbol: 'FARTCOIN-USD',
    coingeckoBinanceSymbol: 'FARTCOINUSDT',
    coingeckoPacificaSymbol: 'FARTCOIN-PERP_USDC',
  }),
  GRASS: Object.freeze({
    symbol: 'GRASS',
    name: 'Grass',
    tier: 'deep_long_tail',
    solanaMint: 'Grass7B4RdKfBCjTKgSqnXkqjwiGvQyFbuSCUJr3XXjs',
    decimals: 9,
    hyperliquidCoin: 'GRASS',
    hyperliquidPriceScale: 1,
    coingeckoId: 'grass',
    coingeckoUnderlyingId: 'grass',
    coingeckoHyperliquidSymbol: 'GRASS-USD',
    coingeckoBinanceSymbol: 'GRASSUSDT',
  }),
  PYTH: Object.freeze({
    symbol: 'PYTH',
    name: 'Pyth Network',
    tier: 'deep_long_tail',
    solanaMint: 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3',
    decimals: 6,
    hyperliquidCoin: 'PYTH',
    hyperliquidPriceScale: 1,
    coingeckoId: 'pyth-network',
    coingeckoUnderlyingId: 'pyth-network',
    coingeckoHyperliquidSymbol: 'PYTH-USD',
    coingeckoBinanceSymbol: 'PYTHUSDT',
  }),
  JTO: Object.freeze({
    symbol: 'JTO',
    name: 'Jito',
    tier: 'deep_long_tail',
    solanaMint: 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL',
    decimals: 9,
    hyperliquidCoin: 'JTO',
    hyperliquidPriceScale: 1,
    coingeckoId: 'jito-governance-token',
    coingeckoUnderlyingId: 'jito-governance-token',
    coingeckoHyperliquidSymbol: 'JTO-USD',
    coingeckoBinanceSymbol: 'JTOUSDT',
  }),
  MET: Object.freeze({
    symbol: 'MET',
    name: 'Meteora',
    tier: 'deep_long_tail',
    solanaMint: 'METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL',
    decimals: 6,
    hyperliquidCoin: 'MET',
    hyperliquidPriceScale: 1,
    coingeckoId: 'meteora',
    coingeckoUnderlyingId: 'meteora',
    coingeckoHyperliquidSymbol: 'MET-USD',
    coingeckoBinanceSymbol: 'METUSDT',
  }),

  // ── Screened Long-Tail 17 (Tier 1 Scanner + On-Demand Detail Quotes) ────────
  TRUMP: Object.freeze({
    symbol: 'TRUMP',
    name: 'Official Trump',
    tier: 'scanner_long_tail',
    solanaMint: '6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN',
    decimals: 6,
    hyperliquidCoin: 'TRUMP',
    hyperliquidPriceScale: 1,
    coingeckoId: 'official-trump',
    coingeckoUnderlyingId: 'official-trump',
    coingeckoHyperliquidSymbol: 'TRUMP-USD',
    coingeckoBinanceSymbol: 'TRUMPUSDT',
    coingeckoPacificaSymbol: 'TRUMP-PERP_USDC',
  }),
  PENGU: Object.freeze({
    symbol: 'PENGU',
    name: 'Pudgy Penguins',
    tier: 'scanner_long_tail',
    solanaMint: '2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv',
    decimals: 6,
    hyperliquidCoin: 'PENGU',
    hyperliquidPriceScale: 1,
    coingeckoId: 'pudgy-penguins',
    coingeckoUnderlyingId: 'pudgy-penguins',
    coingeckoHyperliquidSymbol: 'PENGU-USD',
    coingeckoBinanceSymbol: 'PENGUUSDT',
    coingeckoPacificaSymbol: 'PENGU-PERP_USDC',
  }),
  RENDER: Object.freeze({
    symbol: 'RENDER',
    name: 'Render',
    tier: 'scanner_long_tail',
    solanaMint: 'rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof',
    decimals: 8,
    hyperliquidCoin: 'RENDER',
    hyperliquidPriceScale: 1,
    coingeckoId: 'render-token',
    coingeckoUnderlyingId: 'render-token',
    coingeckoHyperliquidSymbol: 'RENDER-USD',
    coingeckoBinanceSymbol: 'RENDERUSDT',
  }),
  MELANIA: Object.freeze({
    symbol: 'MELANIA',
    name: 'Melania Meme',
    tier: 'scanner_long_tail',
    solanaMint: 'FUAfBo2jgks6gB4Z4LfZkqSZgzNucisEHqnNebaRxM1P',
    decimals: 6,
    hyperliquidCoin: 'MELANIA',
    hyperliquidPriceScale: 1,
    coingeckoId: 'melania-meme',
    coingeckoUnderlyingId: 'melania-meme',
    coingeckoHyperliquidSymbol: 'MELANIA-USD',
    coingeckoBinanceSymbol: 'MELANIAUSDT',
  }),
  W: Object.freeze({
    symbol: 'W',
    name: 'Wormhole',
    tier: 'scanner_long_tail',
    solanaMint: '85VBFQZC9TZkfaptBWjvUw7YbZjy52A6mjtPGjstQAmQ',
    decimals: 6,
    hyperliquidCoin: 'W',
    hyperliquidPriceScale: 1,
    coingeckoId: 'wormhole',
    coingeckoUnderlyingId: 'wormhole',
    coingeckoHyperliquidSymbol: 'W-USD',
    coingeckoBinanceSymbol: 'WUSDT',
  }),
  GOAT: Object.freeze({
    symbol: 'GOAT',
    name: 'Goatseus Maximus',
    tier: 'scanner_long_tail',
    solanaMint: 'CzLSujWBLFsSjncfkh59rUFqvafWcY5tzedWJSuypump',
    decimals: 6,
    hyperliquidCoin: 'GOAT',
    hyperliquidPriceScale: 1,
    coingeckoId: 'goatseus-maximus',
    coingeckoUnderlyingId: 'goatseus-maximus',
    coingeckoHyperliquidSymbol: 'GOAT-USD',
    coingeckoBinanceSymbol: 'GOATUSDT',
  }),
  GRIFFAIN: Object.freeze({
    symbol: 'GRIFFAIN',
    name: 'Griffain',
    tier: 'scanner_long_tail',
    solanaMint: 'KENJSUYLASHUMfHyy5o4Hp2FdNqZg1AsUPhfH2kYvEP',
    decimals: 6,
    hyperliquidCoin: 'GRIFFAIN',
    hyperliquidPriceScale: 1,
    coingeckoId: 'griffain',
    coingeckoUnderlyingId: 'griffain',
    coingeckoHyperliquidSymbol: 'GRIFFAIN-USD',
    coingeckoBinanceSymbol: 'GRIFFAINUSDT',
  }),
  POPCAT: Object.freeze({
    symbol: 'POPCAT',
    name: 'Popcat',
    tier: 'scanner_long_tail',
    solanaMint: '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr',
    decimals: 9,
    hyperliquidCoin: 'POPCAT',
    hyperliquidPriceScale: 1,
    coingeckoId: 'popcat',
    coingeckoUnderlyingId: 'popcat',
    coingeckoHyperliquidSymbol: 'POPCAT-USD',
    coingeckoBinanceSymbol: 'POPCATUSDT',
  }),
  PNUT: Object.freeze({
    symbol: 'PNUT',
    name: 'Peanut the Squirrel',
    tier: 'scanner_long_tail',
    solanaMint: '2qEHjDLDLbuBgRYvsxhc5D6uDWAivNFZGan56P1tpump',
    decimals: 6,
    hyperliquidCoin: 'PNUT',
    hyperliquidPriceScale: 1,
    coingeckoId: 'peanut-the-squirrel',
    coingeckoUnderlyingId: 'peanut-the-squirrel',
    coingeckoHyperliquidSymbol: 'PNUT-USD',
    coingeckoBinanceSymbol: 'PNUTUSDT',
  }),
  MOODENG: Object.freeze({
    symbol: 'MOODENG',
    name: 'Moo Deng',
    tier: 'scanner_long_tail',
    solanaMint: 'ED5nyyWEzpPPiWimP8vYm7sD7TD3LAt3Q3gRTWHzPJBY',
    decimals: 6,
    hyperliquidCoin: 'MOODENG',
    hyperliquidPriceScale: 1,
    coingeckoId: 'moo-deng',
    coingeckoUnderlyingId: 'moo-deng',
    coingeckoHyperliquidSymbol: 'MOODENG-USD',
    coingeckoBinanceSymbol: 'MOODENGUSDT',
  }),
  ME: Object.freeze({
    symbol: 'ME',
    name: 'Magic Eden',
    tier: 'scanner_long_tail',
    solanaMint: 'MEFNBXixkEbait3xn9bkm8WsJzXtVsaJEn4c8Sam21u',
    decimals: 6,
    hyperliquidCoin: 'ME',
    hyperliquidPriceScale: 1,
    coingeckoId: 'magic-eden',
    coingeckoUnderlyingId: 'magic-eden',
    coingeckoHyperliquidSymbol: 'ME-USD',
    coingeckoBinanceSymbol: 'MEUSDT',
  }),
  BOME: Object.freeze({
    symbol: 'BOME',
    name: 'BOOK OF MEME',
    tier: 'scanner_long_tail',
    solanaMint: 'ukHH6c7mMyiWCf1b9pnWe25TSpkDDt3H5pQZgZ74J82',
    decimals: 6,
    hyperliquidCoin: 'BOME',
    hyperliquidPriceScale: 1,
    coingeckoId: 'book-of-meme',
    coingeckoUnderlyingId: 'book-of-meme',
    coingeckoHyperliquidSymbol: 'BOME-USD',
    coingeckoBinanceSymbol: 'BOMEUSDT',
  }),
  TNSR: Object.freeze({
    symbol: 'TNSR',
    name: 'Tensor',
    tier: 'scanner_long_tail',
    solanaMint: 'TNSRxcUxoT9xBG3de7PiJyTDYu7kskLqcpddxnEJAS6',
    decimals: 9,
    hyperliquidCoin: 'TNSR',
    hyperliquidPriceScale: 1,
    coingeckoId: 'tensor',
    coingeckoUnderlyingId: 'tensor',
    coingeckoHyperliquidSymbol: 'TNSR-USD',
    coingeckoBinanceSymbol: 'TNSRUSDT',
  }),
  IO: Object.freeze({
    symbol: 'IO',
    name: 'io.net',
    tier: 'scanner_long_tail',
    solanaMint: 'BZLbGTNCSFfoth2GYDtwr7e4imWzpR5jqcUuGEwr646K',
    decimals: 8,
    hyperliquidCoin: 'IO',
    hyperliquidPriceScale: 1,
    coingeckoId: 'io',
    coingeckoUnderlyingId: 'io',
    coingeckoHyperliquidSymbol: 'IO-USD',
    coingeckoBinanceSymbol: 'IOUSDT',
  }),
  LAYER: Object.freeze({
    symbol: 'LAYER',
    name: 'Solayer',
    tier: 'scanner_long_tail',
    solanaMint: 'LAYER4xPpTCb3QL8S9u41EAhAX7mhBn8Q6xMTwY2Yzc',
    decimals: 9,
    hyperliquidCoin: 'LAYER',
    hyperliquidPriceScale: 1,
    coingeckoId: 'solayer',
    coingeckoUnderlyingId: 'solayer',
    coingeckoHyperliquidSymbol: 'LAYER-USD',
    coingeckoBinanceSymbol: 'LAYERUSDT',
  }),
  SPX: Object.freeze({
    symbol: 'SPX',
    name: 'SPX6900',
    tier: 'scanner_long_tail',
    solanaMint: 'J3NKxxXZcnNiMjKw9hYb2K4LUxgwB6t1FtPtQVsv3KFr',
    decimals: 8,
    hyperliquidCoin: 'SPX',
    hyperliquidPriceScale: 1,
    coingeckoId: 'spx6900',
    coingeckoUnderlyingId: 'spx6900',
    coingeckoHyperliquidSymbol: 'SPX-USD',
    coingeckoBinanceSymbol: 'SPXUSDT',
  }),
  BIO: Object.freeze({
    symbol: 'BIO',
    name: 'Bio Protocol',
    tier: 'scanner_long_tail',
    solanaMint: 'bioJ9JTqW62MLz7UKHU69gtKhPpGi1BQhccj2kmSvUJ',
    decimals: 9,
    hyperliquidCoin: 'BIO',
    hyperliquidPriceScale: 1,
    coingeckoId: 'bio-protocol',
    coingeckoUnderlyingId: 'bio-protocol',
    coingeckoHyperliquidSymbol: 'BIO-USD',
    coingeckoBinanceSymbol: 'BIOUSDT',
  }),
});

/** Ordered list of Tier-2 deep-quoted Carry Matrix assets (10 assets). */
export const ASSET_LIST: readonly AssetConfig[] = Object.freeze(
  ASSETS.map((symbol) => ASSET_REGISTRY[symbol]),
);

/** Ordered list of ALL 27 tracked Solana-ecosystem perp assets (Tier-2 + Tier-1 scanner). */
export const ALL_TRACKED_ASSET_LIST: readonly AssetConfig[] = Object.freeze(
  ALL_TRACKED_ASSETS.map((symbol) => ASSET_REGISTRY[symbol]),
);

const DEEP_ASSET_SET = new Set<string>(ASSETS);

const BY_HYPERLIQUID_COIN = new Map<string, AssetConfig>(
  ALL_TRACKED_ASSET_LIST.map((cfg) => [cfg.hyperliquidCoin, cfg]),
);

const BY_SOLANA_MINT = new Map<string, AssetConfig>(
  ALL_TRACKED_ASSET_LIST.map((cfg) => [cfg.solanaMint, cfg]),
);

const BY_COINGECKO_ID = new Map<string, AssetConfig>(
  ALL_TRACKED_ASSET_LIST.map((cfg) => [cfg.coingeckoId.toLowerCase(), cfg]),
);

const BY_COINGECKO_UNDERLYING_ID = new Map<string, AssetConfig>(
  ALL_TRACKED_ASSET_LIST.map((cfg) => [cfg.coingeckoUnderlyingId.toLowerCase(), cfg]),
);

const BY_COINGECKO_HL_SYMBOL = new Map<string, AssetConfig>(
  ALL_TRACKED_ASSET_LIST.map((cfg) => [cfg.coingeckoHyperliquidSymbol.toUpperCase(), cfg]),
);

const BY_COINGECKO_BINANCE_SYMBOL = new Map<string, AssetConfig>(
  ALL_TRACKED_ASSET_LIST.map((cfg) => [cfg.coingeckoBinanceSymbol.toUpperCase(), cfg]),
);

const BY_COINGECKO_PACIFICA_SYMBOL = new Map<string, AssetConfig>(
  ALL_TRACKED_ASSET_LIST.filter((cfg) => Boolean(cfg.coingeckoPacificaSymbol)).map((cfg) => [
    cfg.coingeckoPacificaSymbol!.toUpperCase(),
    cfg,
  ]),
);

/** Type guard checking whether a string is any tracked canonical `AssetSymbol` (all 27). */
export function isAssetSymbol(value: string): value is AssetSymbol {
  return Object.prototype.hasOwnProperty.call(ASSET_REGISTRY, value);
}

/** Type guard checking whether a symbol is in the Tier-2 deep-quoted matrix (`ASSETS`, 10 assets). */
export function isDeepAssetSymbol(value: string): value is DeepAssetSymbol {
  return DEEP_ASSET_SET.has(value);
}

/**
 * Case-insensitive helper that trims and normalizes an input string to an `AssetSymbol`
 * across all 27 tracked Solana assets, or returns `null` if unsupported.
 */
export function normalizeAssetSymbol(value: string): AssetSymbol | null {
  const upper = value.trim().toUpperCase();
  return isAssetSymbol(upper) ? upper : null;
}

/** Retrieve the canonical `AssetConfig` for any supported tracked asset symbol (all 27). */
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

/** Look up an asset config by CoinGecko coin ID (e.g. `'pump-fun'` -> PUMP). */
export function getAssetByCoinGeckoId(id: string): AssetConfig | null {
  return BY_COINGECKO_ID.get(id.trim().toLowerCase()) ?? null;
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

/** Look up an asset config by CoinGecko Pacifica (Solana perp DEX) ticker symbol (e.g. `'SOL-USD'`). */
export function getAssetByCoinGeckoPacificaSymbol(symbol: string): AssetConfig | null {
  return BY_COINGECKO_PACIFICA_SYMBOL.get(symbol.trim().toUpperCase()) ?? null;
}
