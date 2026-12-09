import { ASSET_REGISTRY, USDC_DECIMALS } from '@/lib/assets';
import { STANDARD_SIZES_USD, type AssetSymbol, type StandardSizeUsd } from '@/lib/types';

/** Tokens returned by `GET /api/solana/balances`. */
export const TRACKED_TOKENS = [
  'SOL',
  'WSOL',
  'USDC',
  'JUP',
  'BONK',
  'WIF',
  'PUMP',
  'FARTCOIN',
  'GRASS',
  'PYTH',
  'JTO',
  'MET',
] as const;
export type TrackedToken = (typeof TRACKED_TOKENS)[number];

/** Tokens surfaced in the wallet panel (non-primary tokens render only when held > 0). */
export const DISPLAY_TOKENS: readonly TrackedToken[] = [
  'USDC',
  'SOL',
  'JUP',
  'BONK',
  'WIF',
  'PUMP',
  'FARTCOIN',
  'GRASS',
  'PYTH',
  'JTO',
  'MET',
];

export type SwapSide = 'buy' | 'sell';

export interface TokenBalance {
  symbol: TrackedToken;
  /** Human (UI) amount, e.g. 12.5 SOL. `null` when the upstream value was absent. */
  amount: number | null;
  /** Live USD price per token (`null` when the matrix is cold). */
  priceUsd: number | null;
  /** USD value using live CoinGecko mids (`null` when the matrix is cold). */
  usdValue: number | null;
}

export interface WalletBalances {
  wallet: string;
  updatedAt: number | null;
  cached: boolean;
  tokens: Record<TrackedToken, TokenBalance>;
  usdcBalance: number | null;
  solBalance: number | null;
  totalTrackedUsd: number | null;
  suggestedCarryTierUsd: StandardSizeUsd | null;
}

function toNum(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function firstNum(record: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const n = toNum(record[key]);
    if (n !== null) return n;
  }
  return null;
}

function normalizeToken(symbol: TrackedToken, raw: unknown): TokenBalance {
  if (raw === null || raw === undefined) {
    return { symbol, amount: null, priceUsd: null, usdValue: null };
  }
  if (typeof raw === 'number' || typeof raw === 'string') {
    return { symbol, amount: toNum(raw), priceUsd: symbol === 'USDC' ? 1 : null, usdValue: null };
  }
  if (typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    return {
      symbol,
      amount: firstNum(rec, ['uiAmount', 'amountDecimal', 'uiAmountString', 'balance', 'amount']),
      priceUsd: firstNum(rec, ['priceUsd', 'usdPrice', 'price']) ?? (symbol === 'USDC' ? 1 : null),
      usdValue: firstNum(rec, ['usdValue', 'valueUsd', 'usd']),
    };
  }
  return { symbol, amount: null, priceUsd: null, usdValue: null };
}

/** Defensive parser for `GET /api/solana/balances` — never invents a balance. */
export function parseWalletBalances(body: unknown, wallet: string): WalletBalances {
  const rec = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const rawBalances = (rec.balances && typeof rec.balances === 'object'
    ? rec.balances
    : {}) as Record<string, unknown>;

  const tokens = Object.fromEntries(
    TRACKED_TOKENS.map((sym) => [sym, normalizeToken(sym, rawBalances[sym])]),
  ) as Record<TrackedToken, TokenBalance>;

  const tier = toNum(rec.suggestedCarryTierUsd);
  const suggestedCarryTierUsd =
    tier !== null && (STANDARD_SIZES_USD as readonly number[]).includes(tier)
      ? (tier as StandardSizeUsd)
      : null;

  return {
    wallet: typeof rec.wallet === 'string' ? rec.wallet : wallet,
    updatedAt: toNum(rec.updatedAt),
    cached: rec.cached === true,
    tokens,
    usdcBalance: toNum(rec.usdcBalance) ?? tokens.USDC.amount,
    solBalance: toNum(rec.solBalance) ?? tokens.SOL.amount,
    totalTrackedUsd: toNum(rec.totalTrackedUsd),
    suggestedCarryTierUsd,
  };
}

/** `Ab12…9xYz` */
export function shortAddress(address: string, head = 4, tail = 4): string {
  return address.length > head + tail + 1 ? `${address.slice(0, head)}…${address.slice(-tail)}` : address;
}

/** Token quantities that stay legible from BONK (1e7) to SOL (0.0042). */
export function formatTokenAmount(value: number | null | undefined, symbol?: string): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (value === 0) return symbol === 'USDC' ? '0.00' : '0';
  const abs = Math.abs(value);
  let digits: number;
  if (symbol === 'USDC') digits = 2;
  else if (abs >= 1_000_000) digits = 0;
  else if (abs >= 1_000) digits = 2;
  else if (abs >= 1) digits = 4;
  else digits = Math.min(9, Math.max(4, -Math.floor(Math.log10(abs)) + 3));
  return value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

export function tokenDecimals(symbol: AssetSymbol | 'USDC'): number {
  return symbol === 'USDC' ? USDC_DECIMALS : ASSET_REGISTRY[symbol].decimals;
}

/** Atomic integer string -> UI number using exact BigInt split (no float drift on the integer part). */
export function atomicToUi(raw: string | number | null | undefined, decimals: number): number | null {
  if (raw === null || raw === undefined) return null;
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    const n = Number(str);
    return Number.isFinite(n) ? n : null;
  }
  const padded = str.padStart(decimals + 1, '0');
  const whole = padded.slice(0, padded.length - decimals);
  const frac = decimals > 0 ? padded.slice(-decimals) : '';
  const n = Number(frac ? `${whole}.${frac}` : whole);
  return Number.isFinite(n) ? n : null;
}

/** Browser-native base64 -> bytes (no Node `Buffer`). */
export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Browser-native bytes -> base64 (chunked to avoid call-stack limits). */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export function solscanAccountUrl(address: string): string {
  return `https://solscan.io/account/${address}`;
}
