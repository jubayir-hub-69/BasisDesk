import { ASSET_REGISTRY, USDC_DECIMALS, USDC_MINT } from '@/lib/assets';
import { atomicToDecimal } from '@/lib/clients/jupiter';
import type { DbClient } from '@/lib/db';
import { getServerEnv } from '@/lib/env';
import {
  getJson,
  recordApiCall,
  setJson,
  type RedisJsonClient,
  type RedisLedgerClient,
} from '@/lib/redis';
import { loadMatrixWithFallback } from '@/lib/server/matrix-service';
import type { ApiLedgerEntry, StandardSizeUsd } from '@/lib/types';

export const SPL_TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' as const;
export const SOLANA_BALANCE_CACHE_TTL_SEC = 15 as const;
export const DEFAULT_SOLANA_RPC_TIMEOUT_MS = 12_000 as const;

const UNSIGNED_INT_REGEX = /^\d+$/;
const UNSIGNED_DECIMAL_REGEX = /^\d+(?:\.\d+)?$/;

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_LOOKUP = (() => {
  const table = new Int8Array(128);
  table.fill(-1);
  for (let i = 0; i < BASE58_ALPHABET.length; i += 1) {
    table[BASE58_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

const SOLANA_PUBKEY_BYTE_LENGTH = 32;

export type WalletTokenSymbol =
  | 'SOL'
  | 'WSOL'
  | 'USDC'
  | 'JUP'
  | 'BONK'
  | 'WIF'
  | 'PUMP'
  | 'FARTCOIN'
  | 'GRASS'
  | 'PYTH'
  | 'JTO'
  | 'MET';

export const TRACKED_WALLET_TOKENS: readonly WalletTokenSymbol[] = [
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
];

interface TrackedSplMintConfig {
  symbol: Exclude<WalletTokenSymbol, 'SOL'>;
  mint: string;
  decimals: number;
}

const TRACKED_SPL_MINTS: readonly TrackedSplMintConfig[] = [
  { symbol: 'USDC', mint: USDC_MINT, decimals: USDC_DECIMALS },
  { symbol: 'WSOL', mint: ASSET_REGISTRY.SOL.solanaMint, decimals: ASSET_REGISTRY.SOL.decimals },
  { symbol: 'JUP', mint: ASSET_REGISTRY.JUP.solanaMint, decimals: ASSET_REGISTRY.JUP.decimals },
  { symbol: 'BONK', mint: ASSET_REGISTRY.BONK.solanaMint, decimals: ASSET_REGISTRY.BONK.decimals },
  { symbol: 'WIF', mint: ASSET_REGISTRY.WIF.solanaMint, decimals: ASSET_REGISTRY.WIF.decimals },
  { symbol: 'PUMP', mint: ASSET_REGISTRY.PUMP.solanaMint, decimals: ASSET_REGISTRY.PUMP.decimals },
  {
    symbol: 'FARTCOIN',
    mint: ASSET_REGISTRY.FARTCOIN.solanaMint,
    decimals: ASSET_REGISTRY.FARTCOIN.decimals,
  },
  { symbol: 'GRASS', mint: ASSET_REGISTRY.GRASS.solanaMint, decimals: ASSET_REGISTRY.GRASS.decimals },
  { symbol: 'PYTH', mint: ASSET_REGISTRY.PYTH.solanaMint, decimals: ASSET_REGISTRY.PYTH.decimals },
  { symbol: 'JTO', mint: ASSET_REGISTRY.JTO.solanaMint, decimals: ASSET_REGISTRY.JTO.decimals },
  { symbol: 'MET', mint: ASSET_REGISTRY.MET.solanaMint, decimals: ASSET_REGISTRY.MET.decimals },
];

const TRACKED_SPL_BY_MINT = new Map<string, TrackedSplMintConfig>(
  TRACKED_SPL_MINTS.map((cfg) => [cfg.mint, cfg]),
);

export type SolanaRpcRedisClient = Partial<RedisJsonClient> & Partial<RedisLedgerClient>;

export interface WalletTokenBalance {
  symbol: WalletTokenSymbol;
  mint: string;
  decimals: number;
  /** Exact base-10 integer atomic balance string (lamports / smallest SPL units). */
  rawAmount: string;
  /** Exact decimal balance derived via BigInt scaling. */
  amount: number;
  /** Exact human-readable decimal string without scientific notation. */
  uiAmountString: string;
  /** Live USD price per token (1.0 for USDC, CoinGecko mid price from matrix, or null when matrix is cold). */
  priceUsd: number | null;
  /** USD value of this token balance (`null` for non-USDC tokens when carry matrix is cold). */
  usdValue: number | null;
}

export interface WalletBalancesResult {
  wallet: string;
  updatedAt: number;
  cached: boolean;
  balances: Record<WalletTokenSymbol, WalletTokenBalance>;
  usdcBalance: number;
  solBalance: number;
  totalTrackedUsd: number;
  suggestedCarryTierUsd: StandardSizeUsd;
}

export interface FetchWalletBalancesInput {
  wallet: string;
  redis?: SolanaRpcRedisClient | null;
  db?: DbClient | null;
  forceRefresh?: boolean;
  timeoutMs?: number;
}

export type SolanaRpcErrorCode = 'INVALID_WALLET' | 'SOLANA_RPC_UNAVAILABLE';

export class SolanaRpcError extends Error {
  public readonly status: number;
  public readonly code: SolanaRpcErrorCode;

  constructor(status: number, code: SolanaRpcErrorCode, message: string) {
    super(message);
    this.name = 'SolanaRpcError';
    this.status = status;
    this.code = code;
  }
}

interface JsonRpcErrorObject {
  code?: number;
  message?: string;
}

interface JsonRpcResponse<T> {
  jsonrpc?: string;
  id?: number | string | null;
  result?: T;
  error?: JsonRpcErrorObject;
}

interface RawGetBalanceResult {
  context?: { slot?: number };
  value?: number;
}

interface RawParsedTokenAmount {
  amount?: string;
  decimals?: number;
  uiAmount?: number | null;
  uiAmountString?: string;
}

interface RawTokenAccountItem {
  pubkey?: string;
  account?: {
    data?: {
      parsed?: {
        info?: {
          mint?: string;
          tokenAmount?: RawParsedTokenAmount;
        };
      };
    };
  };
}

interface RawGetTokenAccountsByOwnerResult {
  context?: { slot?: number };
  value?: RawTokenAccountItem[];
}

export function solanaBalanceCacheKey(wallet: string): string {
  return `sol:bal:${wallet}`;
}

export function shortenSolanaAddress(address: string): string {
  if (address.length <= 10) {
    return address;
  }
  return `${address.slice(0, 4)}...${address.slice(-4)}`;
}

/**
 * Decode a canonical Bitcoin/Solana Base58 string into raw big-endian bytes without
 * external dependencies. Returns `null` on invalid characters or empty input.
 */
function decodeBase58(value: string): Uint8Array | null {
  if (value.length === 0) {
    return null;
  }

  let leadingZeros = 0;
  while (leadingZeros < value.length && value.charCodeAt(leadingZeros) === 49) {
    leadingZeros += 1;
  }

  // Little-endian base-256 accumulator for the non-leading-'1' suffix.
  const bytes: number[] = [];
  for (let i = leadingZeros; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 128) {
      return null;
    }
    const digit = BASE58_LOOKUP[code];
    if (digit === undefined || digit < 0) {
      return null;
    }

    let carry = digit;
    for (let j = 0; j < bytes.length; j += 1) {
      carry += (bytes[j] ?? 0) * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }

  const out = new Uint8Array(leadingZeros + bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    out[leadingZeros + i] = bytes[bytes.length - 1 - i] ?? 0;
  }
  return out;
}

/**
 * Validate a canonical base58-encoded 32-byte Solana public key using a pure,
 * zero-dependency Base58 decoder (matching `@solana/web3.js` `PublicKey` strictly
 * without importing `rpc-websockets` on serverless runtimes).
 */
export function isValidSolanaAddress(address: string): boolean {
  if (typeof address !== 'string') {
    return false;
  }
  if (address.length < 32 || address.length > 44 || address.trim() !== address) {
    return false;
  }
  const decoded = decodeBase58(address);
  return decoded !== null && decoded.byteLength === SOLANA_PUBKEY_BYTE_LENGTH;
}

/**
 * Compute the closest affordable standard BasisDesk carry tier (`1000 | 10000 | 50000`).
 */
export function computeSuggestedCarryTierUsd(availableUsd: number): StandardSizeUsd {
  if (!Number.isFinite(availableUsd) || availableUsd < 10_000) {
    return 1000;
  }
  if (availableUsd >= 50_000) {
    return 50000;
  }
  return 10000;
}

function sanitizeRpcMessage(message: string, rpcUrl: string): string {
  let sanitized = message;
  if (rpcUrl) {
    sanitized = sanitized.split(rpcUrl).join('[REDACTED_RPC_URL]');
    try {
      const parsed = new URL(rpcUrl);
      if (parsed.search) {
        sanitized = sanitized.split(parsed.search).join('[REDACTED_QUERY]');
      }
      if (parsed.pathname && parsed.pathname.length > 1) {
        sanitized = sanitized.split(parsed.pathname).join('/[REDACTED_PATH]');
      }
      if (parsed.username) {
        sanitized = sanitized.split(parsed.username).join('[REDACTED]');
      }
      if (parsed.password) {
        sanitized = sanitized.split(parsed.password).join('[REDACTED]');
      }
    } catch {
      // Ignore URL parse error; full rpcUrl string was already redacted above.
    }
  }
  return sanitized;
}

function formatRpcError(err: unknown, rpcUrl: string): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return sanitizeRpcMessage(raw, rpcUrl);
}

function hasJsonMethods(
  redis: SolanaRpcRedisClient | null | undefined,
): redis is SolanaRpcRedisClient & RedisJsonClient {
  return Boolean(
    redis && typeof redis.get === 'function' && typeof redis.set === 'function',
  );
}

function hasLedgerMethods(
  redis: SolanaRpcRedisClient | null | undefined,
): redis is SolanaRpcRedisClient & RedisLedgerClient {
  return Boolean(
    redis && typeof redis.pipeline === 'function' && typeof redis.lrange === 'function',
  );
}

async function safeRecordLedger(
  redis: SolanaRpcRedisClient | null | undefined,
  entry: ApiLedgerEntry,
): Promise<void> {
  if (!hasLedgerMethods(redis)) {
    return;
  }
  try {
    await recordApiCall(redis, entry);
  } catch {
    // Non-fatal: ledger recording must never break balance lookups.
  }
}

/**
 * Convert an exact base-10 integer atomic string into a clean decimal string
 * (without floating-point error or trailing fractional zeros).
 */
export function formatAtomicToUiString(rawAmount: string, decimals: number): string {
  if (!UNSIGNED_INT_REGEX.test(rawAmount)) {
    throw new RangeError(`rawAmount must be an unsigned integer string, received "${rawAmount}"`);
  }
  const value = BigInt(rawAmount);
  if (value === 0n) {
    return '0';
  }
  if (decimals === 0) {
    return value.toString();
  }
  const scale = 10n ** BigInt(decimals);
  const whole = value / scale;
  const frac = value % scale;
  if (frac === 0n) {
    return whole.toString();
  }
  const fracStr = frac.toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${whole.toString()}.${fracStr}`;
}

function parseUiDecimalStringToAtomic(uiAmountString: string, decimals: number): bigint | null {
  const trimmed = uiAmountString.trim();
  if (!UNSIGNED_DECIMAL_REGEX.test(trimmed)) {
    return null;
  }
  const [wholePart = '0', fracPart = ''] = trimmed.split('.');
  const normalizedFrac =
    fracPart.length >= decimals
      ? fracPart.slice(0, decimals)
      : fracPart.padEnd(decimals, '0');
  return BigInt(`${wholePart}${normalizedFrac}`);
}

function extractTokenAccountAtomic(
  tokenAmount: RawParsedTokenAmount | undefined,
  expectedDecimals: number,
): bigint {
  if (!tokenAmount) {
    return 0n;
  }

  const reportedDecimals =
    typeof tokenAmount.decimals === 'number' &&
    Number.isInteger(tokenAmount.decimals) &&
    tokenAmount.decimals >= 0 &&
    tokenAmount.decimals <= 18
      ? tokenAmount.decimals
      : expectedDecimals;

  if (typeof tokenAmount.amount === 'string' && UNSIGNED_INT_REGEX.test(tokenAmount.amount)) {
    const raw = BigInt(tokenAmount.amount);
    if (reportedDecimals === expectedDecimals) {
      return raw;
    }
    if (reportedDecimals > expectedDecimals) {
      return raw / 10n ** BigInt(reportedDecimals - expectedDecimals);
    }
    return raw * 10n ** BigInt(expectedDecimals - reportedDecimals);
  }

  if (typeof tokenAmount.uiAmountString === 'string') {
    const parsed = parseUiDecimalStringToAtomic(tokenAmount.uiAmountString, expectedDecimals);
    if (parsed !== null) {
      return parsed;
    }
  }

  return 0n;
}

function parsePositivePrice(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  return null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidCachedWalletBalances(
  value: unknown,
  expectedWallet: string,
): value is WalletBalancesResult {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (value.wallet !== expectedWallet) {
    return false;
  }
  if (typeof value.updatedAt !== 'number' || !Number.isFinite(value.updatedAt)) {
    return false;
  }
  if (
    typeof value.usdcBalance !== 'number' ||
    typeof value.solBalance !== 'number' ||
    typeof value.totalTrackedUsd !== 'number'
  ) {
    return false;
  }
  if (
    value.suggestedCarryTierUsd !== 1000 &&
    value.suggestedCarryTierUsd !== 10000 &&
    value.suggestedCarryTierUsd !== 50000
  ) {
    return false;
  }
  if (!isPlainRecord(value.balances)) {
    return false;
  }
  for (const sym of TRACKED_WALLET_TOKENS) {
    const entry = value.balances[sym];
    if (
      !isPlainRecord(entry) ||
      entry.symbol !== sym ||
      typeof entry.rawAmount !== 'string' ||
      typeof entry.amount !== 'number'
    ) {
      return false;
    }
  }
  return true;
}

async function callSolanaJsonRpc<T>(params: {
  rpcUrl: string;
  method: 'getBalance' | 'getTokenAccountsByOwner';
  rpcParams: unknown[];
  id: number;
  wallet: string;
  redis?: SolanaRpcRedisClient | null;
  forceRefresh: boolean;
  timeoutMs: number;
}): Promise<T> {
  const endpointLabel = `POST /solana-rpc#${params.method}?wallet=${shortenSolanaAddress(params.wallet)}`;
  const cacheStatus = params.forceRefresh ? 'BYPASS' : 'MISS';
  const startMs = Date.now();
  let status = 0;
  let ledgerRecorded = false;

  try {
    const response = await fetch(params.rpcUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: params.id,
        method: params.method,
        params: params.rpcParams,
      }),
      signal: AbortSignal.timeout(params.timeoutMs),
    });

    status = response.status;
    const rawText = await response.text();
    const latencyMs = Math.max(0, Date.now() - startMs);

    if (!response.ok) {
      const snippet = sanitizeRpcMessage(rawText.slice(0, 240), params.rpcUrl);
      const errMsg = `Solana RPC HTTP ${status} on ${params.method}: ${snippet}`;
      ledgerRecorded = true;
      await safeRecordLedger(params.redis, {
        ts: Date.now(),
        source: 'solana_rpc',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus,
        error: errMsg,
      });
      throw new SolanaRpcError(502, 'SOLANA_RPC_UNAVAILABLE', errMsg);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText) as unknown;
    } catch (parseErr) {
      const errMsg = `Solana RPC invalid JSON on ${params.method}: ${formatRpcError(parseErr, params.rpcUrl)}`;
      ledgerRecorded = true;
      await safeRecordLedger(params.redis, {
        ts: Date.now(),
        source: 'solana_rpc',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus,
        error: errMsg,
      });
      throw new SolanaRpcError(502, 'SOLANA_RPC_UNAVAILABLE', errMsg);
    }

    if (!isPlainRecord(parsed)) {
      const errMsg = `Solana RPC response on ${params.method} was not an object`;
      ledgerRecorded = true;
      await safeRecordLedger(params.redis, {
        ts: Date.now(),
        source: 'solana_rpc',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus,
        error: errMsg,
      });
      throw new SolanaRpcError(502, 'SOLANA_RPC_UNAVAILABLE', errMsg);
    }

    const rpcResponse = parsed as JsonRpcResponse<T>;
    if (rpcResponse.error) {
      const rpcErrDetail = sanitizeRpcMessage(
        `${rpcResponse.error.code ?? 'RPC_ERROR'}: ${rpcResponse.error.message ?? 'Unknown RPC error'}`,
        params.rpcUrl,
      );
      const errMsg = `Solana RPC error on ${params.method}: ${rpcErrDetail}`;
      ledgerRecorded = true;
      await safeRecordLedger(params.redis, {
        ts: Date.now(),
        source: 'solana_rpc',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus,
        error: errMsg,
      });
      throw new SolanaRpcError(502, 'SOLANA_RPC_UNAVAILABLE', errMsg);
    }

    if (rpcResponse.result === undefined) {
      const errMsg = `Solana RPC response on ${params.method} is missing result`;
      ledgerRecorded = true;
      await safeRecordLedger(params.redis, {
        ts: Date.now(),
        source: 'solana_rpc',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus,
        error: errMsg,
      });
      throw new SolanaRpcError(502, 'SOLANA_RPC_UNAVAILABLE', errMsg);
    }

    ledgerRecorded = true;
    await safeRecordLedger(params.redis, {
      ts: Date.now(),
      source: 'solana_rpc',
      endpoint: endpointLabel,
      status,
      latencyMs,
      cacheStatus,
    });

    return rpcResponse.result;
  } catch (err) {
    if (!ledgerRecorded) {
      const latencyMs = Math.max(0, Date.now() - startMs);
      const safeErr = formatRpcError(err, params.rpcUrl).slice(0, 300);
      await safeRecordLedger(params.redis, {
        ts: Date.now(),
        source: 'solana_rpc',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus,
        error: safeErr,
      });
    }

    if (err instanceof SolanaRpcError) {
      throw err;
    }

    throw new SolanaRpcError(
      502,
      'SOLANA_RPC_UNAVAILABLE',
      `Solana RPC request failed on ${params.method}: ${formatRpcError(err, params.rpcUrl)}`,
    );
  }
}

function buildTokenBalance(params: {
  symbol: WalletTokenSymbol;
  mint: string;
  decimals: number;
  atomic: bigint;
  priceUsd: number | null;
}): WalletTokenBalance {
  const rawAmount = params.atomic.toString();
  const amount = atomicToDecimal(rawAmount, params.decimals);
  const uiAmountString = formatAtomicToUiString(rawAmount, params.decimals);
  const usdValue = params.priceUsd !== null ? amount * params.priceUsd : null;

  return {
    symbol: params.symbol,
    mint: params.mint,
    decimals: params.decimals,
    rawAmount,
    amount: amount === 0 ? 0 : amount,
    uiAmountString,
    priceUsd: params.priceUsd,
    usdValue: usdValue === 0 ? 0 : usdValue,
  };
}

/**
 * Fetch real Solana mainnet native SOL + tracked SPL token balances (`USDC`, `WSOL`, `JUP`, `BONK`, `WIF`)
 * via server-side `SOLANA_RPC_URL` with 15s Redis caching (`sol:bal:${wallet}`) and live mid-price valuation.
 */
export async function fetchWalletBalances(
  input: FetchWalletBalancesInput,
): Promise<WalletBalancesResult> {
  const wallet = typeof input.wallet === 'string' ? input.wallet.trim() : '';
  if (!isValidSolanaAddress(wallet)) {
    throw new SolanaRpcError(
      400,
      'INVALID_WALLET',
      'Invalid Solana wallet address (expected a canonical base58 public key)',
    );
  }

  const forceRefresh = input.forceRefresh === true;
  const timeoutMs = input.timeoutMs ?? DEFAULT_SOLANA_RPC_TIMEOUT_MS;
  const cacheKey = solanaBalanceCacheKey(wallet);

  if (!forceRefresh && hasJsonMethods(input.redis)) {
    const cacheStartMs = Date.now();
    try {
      const cached = await getJson<unknown>(input.redis, cacheKey);
      if (isValidCachedWalletBalances(cached, wallet)) {
        const latencyMs = Math.max(0, Date.now() - cacheStartMs);
        await safeRecordLedger(input.redis, {
          ts: Date.now(),
          source: 'solana_rpc',
          endpoint: `GET /solana-rpc#cachedBalances?wallet=${shortenSolanaAddress(wallet)}`,
          status: 200,
          latencyMs,
          cacheStatus: 'HIT',
        });
        return {
          ...cached,
          cached: true,
        };
      }
    } catch {
      // Redis cache read failure degrades gracefully to live Solana RPC fetch.
    }
  }

  const rpcUrl = getServerEnv().SOLANA_RPC_URL;

  const matrixPromise = loadMatrixWithFallback({
    redis: hasJsonMethods(input.redis) ? input.redis : null,
    db: input.db,
  }).catch(() => null);

  const [balanceResult, tokenAccountsResult, matrix] = await Promise.all([
    callSolanaJsonRpc<RawGetBalanceResult>({
      rpcUrl,
      method: 'getBalance',
      rpcParams: [wallet, { commitment: 'confirmed' }],
      id: 1,
      wallet,
      redis: input.redis,
      forceRefresh,
      timeoutMs,
    }),
    callSolanaJsonRpc<RawGetTokenAccountsByOwnerResult>({
      rpcUrl,
      method: 'getTokenAccountsByOwner',
      rpcParams: [
        wallet,
        { programId: SPL_TOKEN_PROGRAM_ID },
        { encoding: 'jsonParsed', commitment: 'confirmed' },
      ],
      id: 2,
      wallet,
      redis: input.redis,
      forceRefresh,
      timeoutMs,
    }),
    matrixPromise,
  ]);

  const rawLamports = balanceResult?.value;
  if (
    typeof rawLamports !== 'number' ||
    !Number.isFinite(rawLamports) ||
    rawLamports < 0
  ) {
    throw new SolanaRpcError(
      502,
      'SOLANA_RPC_UNAVAILABLE',
      'Solana RPC getBalance response did not contain a valid non-negative lamport value',
    );
  }

  if (!Array.isArray(tokenAccountsResult?.value)) {
    throw new SolanaRpcError(
      502,
      'SOLANA_RPC_UNAVAILABLE',
      'Solana RPC getTokenAccountsByOwner response did not contain a valid accounts array',
    );
  }

  const splAtomicTotals: Record<Exclude<WalletTokenSymbol, 'SOL'>, bigint> = {
    WSOL: 0n,
    USDC: 0n,
    JUP: 0n,
    BONK: 0n,
    WIF: 0n,
    PUMP: 0n,
    FARTCOIN: 0n,
    GRASS: 0n,
    PYTH: 0n,
    JTO: 0n,
    MET: 0n,
  };

  for (const item of tokenAccountsResult.value) {
    const info = item?.account?.data?.parsed?.info;
    const mint = info?.mint;
    if (typeof mint !== 'string') {
      continue;
    }
    const tracked = TRACKED_SPL_BY_MINT.get(mint);
    if (!tracked) {
      continue;
    }
    splAtomicTotals[tracked.symbol] += extractTokenAccountAtomic(
      info?.tokenAmount,
      tracked.decimals,
    );
  }

  const solMidPrice = parsePositivePrice(matrix?.payload.assets.SOL?.spotMidPrice);
  const priceFor = (sym: Exclude<WalletTokenSymbol, 'SOL' | 'WSOL' | 'USDC'>): number | null =>
    parsePositivePrice(matrix?.payload.assets[sym]?.spotMidPrice);

  const balances: Record<WalletTokenSymbol, WalletTokenBalance> = {
    SOL: buildTokenBalance({
      symbol: 'SOL',
      mint: ASSET_REGISTRY.SOL.solanaMint,
      decimals: ASSET_REGISTRY.SOL.decimals,
      atomic: BigInt(Math.trunc(rawLamports)),
      priceUsd: solMidPrice,
    }),
    WSOL: buildTokenBalance({
      symbol: 'WSOL',
      mint: ASSET_REGISTRY.SOL.solanaMint,
      decimals: ASSET_REGISTRY.SOL.decimals,
      atomic: splAtomicTotals.WSOL,
      priceUsd: solMidPrice,
    }),
    USDC: buildTokenBalance({
      symbol: 'USDC',
      mint: USDC_MINT,
      decimals: USDC_DECIMALS,
      atomic: splAtomicTotals.USDC,
      priceUsd: 1.0,
    }),
    JUP: buildTokenBalance({
      symbol: 'JUP',
      mint: ASSET_REGISTRY.JUP.solanaMint,
      decimals: ASSET_REGISTRY.JUP.decimals,
      atomic: splAtomicTotals.JUP,
      priceUsd: priceFor('JUP'),
    }),
    BONK: buildTokenBalance({
      symbol: 'BONK',
      mint: ASSET_REGISTRY.BONK.solanaMint,
      decimals: ASSET_REGISTRY.BONK.decimals,
      atomic: splAtomicTotals.BONK,
      priceUsd: priceFor('BONK'),
    }),
    WIF: buildTokenBalance({
      symbol: 'WIF',
      mint: ASSET_REGISTRY.WIF.solanaMint,
      decimals: ASSET_REGISTRY.WIF.decimals,
      atomic: splAtomicTotals.WIF,
      priceUsd: priceFor('WIF'),
    }),
    PUMP: buildTokenBalance({
      symbol: 'PUMP',
      mint: ASSET_REGISTRY.PUMP.solanaMint,
      decimals: ASSET_REGISTRY.PUMP.decimals,
      atomic: splAtomicTotals.PUMP,
      priceUsd: priceFor('PUMP'),
    }),
    FARTCOIN: buildTokenBalance({
      symbol: 'FARTCOIN',
      mint: ASSET_REGISTRY.FARTCOIN.solanaMint,
      decimals: ASSET_REGISTRY.FARTCOIN.decimals,
      atomic: splAtomicTotals.FARTCOIN,
      priceUsd: priceFor('FARTCOIN'),
    }),
    GRASS: buildTokenBalance({
      symbol: 'GRASS',
      mint: ASSET_REGISTRY.GRASS.solanaMint,
      decimals: ASSET_REGISTRY.GRASS.decimals,
      atomic: splAtomicTotals.GRASS,
      priceUsd: priceFor('GRASS'),
    }),
    PYTH: buildTokenBalance({
      symbol: 'PYTH',
      mint: ASSET_REGISTRY.PYTH.solanaMint,
      decimals: ASSET_REGISTRY.PYTH.decimals,
      atomic: splAtomicTotals.PYTH,
      priceUsd: priceFor('PYTH'),
    }),
    JTO: buildTokenBalance({
      symbol: 'JTO',
      mint: ASSET_REGISTRY.JTO.solanaMint,
      decimals: ASSET_REGISTRY.JTO.decimals,
      atomic: splAtomicTotals.JTO,
      priceUsd: priceFor('JTO'),
    }),
    MET: buildTokenBalance({
      symbol: 'MET',
      mint: ASSET_REGISTRY.MET.solanaMint,
      decimals: ASSET_REGISTRY.MET.decimals,
      atomic: splAtomicTotals.MET,
      priceUsd: priceFor('MET'),
    }),
  };

  let totalTrackedUsd = 0;
  for (const sym of TRACKED_WALLET_TOKENS) {
    const val = balances[sym].usdValue;
    if (typeof val === 'number' && Number.isFinite(val)) {
      totalTrackedUsd += val;
    }
  }
  if (totalTrackedUsd === 0) {
    totalTrackedUsd = 0;
  }

  const result: WalletBalancesResult = {
    wallet,
    updatedAt: Date.now(),
    cached: false,
    balances,
    usdcBalance: balances.USDC.amount,
    solBalance: balances.SOL.amount,
    totalTrackedUsd,
    suggestedCarryTierUsd: computeSuggestedCarryTierUsd(totalTrackedUsd),
  };

  if (hasJsonMethods(input.redis)) {
    try {
      await setJson(input.redis, cacheKey, result, SOLANA_BALANCE_CACHE_TTL_SEC);
    } catch {
      // Non-fatal: cache write failure must not fail balance retrieval.
    }
  }

  return result;
}
