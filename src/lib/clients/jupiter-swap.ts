import { getAssetConfig, isAssetSymbol, USDC_DECIMALS, USDC_MINT } from '@/lib/assets';
import {
  atomicToDecimal,
  toAtomicAmountString,
  type JupiterRedisClient,
} from '@/lib/clients/jupiter';
import { isValidSolanaAddress, shortenSolanaAddress } from '@/lib/clients/solana-rpc';
import type { DbClient } from '@/lib/db';
import { getServerEnv } from '@/lib/env';
import { computeSpotLegCostFromQuote } from '@/lib/math';
import {
  acquireJupiterToken,
  REDIS_KEYS,
  recordApiCall,
  type AcquireJupiterTokenOptions,
  type RedisJsonClient,
  type RedisLedgerClient,
} from '@/lib/redis';
import { loadMatrixWithFallback } from '@/lib/server/matrix-service';
import type { ApiLedgerEntry, AssetSymbol, TradeSide } from '@/lib/types';

const ORDER_REQUEST_TIMEOUT_MS = 15_000;
const EXECUTE_REQUEST_TIMEOUT_MS = 25_000;
const INTERACTIVE_RATE_LIMIT_MAX_WAIT_MS = 25_000;
const INTERACTIVE_PRIORITY_TTL_SEC = 4;
const UNSIGNED_INT_REGEX = /^\d+$/;
const BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

export type JupiterSwapRedisClient = JupiterRedisClient &
  Partial<RedisJsonClient> &
  Partial<RedisLedgerClient>;

export type JupiterSwapErrorCode =
  | 'INVALID_INPUT'
  | 'RATE_LIMITED'
  | 'MATRIX_COLD'
  | 'JUPITER_UNAVAILABLE'
  | 'STORAGE_UNAVAILABLE';

export class JupiterSwapError extends Error {
  public readonly status: number;
  public readonly code: JupiterSwapErrorCode;

  constructor(status: number, code: JupiterSwapErrorCode, message: string) {
    super(message);
    this.name = 'JupiterSwapError';
    this.status = status;
    this.code = code;
  }
}

export interface RequestJupiterSwapOrderInput {
  asset: AssetSymbol;
  side: TradeSide;
  amountUsd: number;
  inputAtomicAmount?: string;
  taker: string;
  /**
   * Required Redis client used for MANDATORY distributed `rl:jup` <= 1 RPS rate limiting
   * and API ledger logging. Cannot be null or omitted.
   */
  redis: JupiterSwapRedisClient;
  db?: DbClient | null;
  rateLimitOptions?: AcquireJupiterTokenOptions;
}

export interface JupiterSwapOrderResult {
  asset: AssetSymbol;
  side: TradeSide;
  amountUsd: number;
  taker: string;
  requestId: string;
  transaction: string | null;
  inAmount: string;
  outAmount: string;
  inAmountDecimal: number;
  outAmountDecimal: number;
  inputMint: string;
  outputMint: string;
  feeBps: number | null;
  router: string | null;
  swapType: string | null;
  priceImpactPct: number | null;
  midPrice: number | null;
  costBps: number | null;
  errorCode: number | string | null;
  errorMessage: string | null;
}

export interface ExecuteJupiterSwapInput {
  signedTransaction: string;
  requestId: string;
  /**
   * Required Redis client used for MANDATORY distributed `rl:jup` <= 1 RPS rate limiting
   * and API ledger logging. Cannot be null or omitted.
   */
  redis: JupiterSwapRedisClient;
  rateLimitOptions?: AcquireJupiterTokenOptions;
}

export interface JupiterSwapExecuteResult {
  status: string;
  code: number | null;
  signature: string | null;
  slot: number | null;
  solscanUrl: string | null;
  inputAmountResult: string | null;
  outputAmountResult: string | null;
  error: string | null;
}

interface RawJupiterV2OrderResponse {
  requestId?: unknown;
  transaction?: unknown;
  inAmount?: unknown;
  outAmount?: unknown;
  inputMint?: unknown;
  outputMint?: unknown;
  feeBps?: unknown;
  router?: unknown;
  swapType?: unknown;
  priceImpactPct?: unknown;
  priceImpact?: unknown;
  errorCode?: unknown;
  errorMessage?: unknown;
  error?: unknown;
}

interface RawJupiterV2ExecuteResponse {
  status?: unknown;
  code?: unknown;
  signature?: unknown;
  slot?: unknown;
  inputAmountResult?: unknown;
  outputAmountResult?: unknown;
  error?: unknown;
  errorMessage?: unknown;
}

function sanitizeSecret(message: string, secret: string): string {
  if (!secret) {
    return message;
  }
  return message.split(secret).join('[REDACTED]');
}

function formatError(err: unknown, secret: string): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return sanitizeSecret(raw, secret);
}

function hasJsonGet(
  redis: JupiterSwapRedisClient | null | undefined,
): redis is JupiterSwapRedisClient & RedisJsonClient {
  return Boolean(
    redis && typeof redis.get === 'function' && typeof redis.set === 'function',
  );
}

function hasLedgerMethods(
  redis: JupiterSwapRedisClient | null | undefined,
): redis is JupiterSwapRedisClient & RedisLedgerClient {
  return Boolean(
    redis && typeof redis.pipeline === 'function' && typeof redis.lrange === 'function',
  );
}

async function safeRecordLedger(
  redis: JupiterSwapRedisClient | null | undefined,
  entry: ApiLedgerEntry,
): Promise<void> {
  if (!hasLedgerMethods(redis)) {
    return;
  }
  try {
    await recordApiCall(redis, entry);
  } catch {
    // Non-fatal: ledger recording must never break swap operations.
  }
}

/**
 * Signal a short-lived Redis priority hint so background collector quote sweeps
 * yield between requests and let interactive wallet swaps acquire `rl:jup` promptly.
 */
async function signalInteractiveJupiterPriority(
  redis: JupiterSwapRedisClient | null | undefined,
): Promise<void> {
  if (!hasJsonGet(redis)) {
    return;
  }
  try {
    await redis.set(REDIS_KEYS.RL_JUP_PRIORITY, '1', 'EX', INTERACTIVE_PRIORITY_TTL_SEC);
  } catch {
    // Non-fatal: priority hint is best-effort.
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseErrorCode(value: unknown): number | string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  return nonEmptyString(value);
}

function parseSlot(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === 'string' && UNSIGNED_INT_REGEX.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

export function isValidBase64String(value: string): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length < 32 || trimmed.length % 4 !== 0) {
    return false;
  }
  return BASE64_REGEX.test(trimmed);
}

/**
 * Request an executable Jupiter Swap V2 order (`GET /swap/v2/order?taker=...`) for a connected Solana wallet.
 *
 * - Enforces mandatory distributed Redis rate limiting (`acquireJupiterToken` on `rl:jup` <= 1 RPS) BEFORE `fetch()`.
 * - Resolves live CoinGecko spot mid price via `loadMatrixWithFallback` (returns 503 `MATRIX_COLD` when unavailable
 *   and `inputAtomicAmount` is not explicitly provided).
 * - Computes `costBps` via `computeSpotLegCostFromQuote` without double-counting Jupiter's `feeBps`.
 * - Honestly preserves `transaction: null` + `errorCode`/`errorMessage` when Jupiter returns HTTP 200 for an
 *   unfunded/insufficient-balance taker.
 * - Logs every Jupiter call to Redis `ledger` (`source: 'jupiter'`) with shortened taker address.
 */
export async function requestJupiterSwapOrder(
  input: RequestJupiterSwapOrderInput,
): Promise<JupiterSwapOrderResult> {
  if (!isAssetSymbol(input.asset)) {
    throw new JupiterSwapError(
      400,
      'INVALID_INPUT',
      `Unsupported asset symbol: "${String(input.asset)}"`,
    );
  }
  if (input.side !== 'buy' && input.side !== 'sell') {
    throw new JupiterSwapError(
      400,
      'INVALID_INPUT',
      `Swap side must be "buy" or "sell", received "${String(input.side)}"`,
    );
  }
  if (
    typeof input.amountUsd !== 'number' ||
    !Number.isFinite(input.amountUsd) ||
    input.amountUsd < 1 ||
    input.amountUsd > 100_000
  ) {
    throw new JupiterSwapError(
      400,
      'INVALID_INPUT',
      'amountUsd must be a finite number between 1 and 100000',
    );
  }

  const taker = typeof input.taker === 'string' ? input.taker.trim() : '';
  if (!isValidSolanaAddress(taker)) {
    throw new JupiterSwapError(
      400,
      'INVALID_INPUT',
      'taker must be a valid Solana base58 public key',
    );
  }

  if (input.inputAtomicAmount !== undefined) {
    if (
      typeof input.inputAtomicAmount !== 'string' ||
      !UNSIGNED_INT_REGEX.test(input.inputAtomicAmount) ||
      BigInt(input.inputAtomicAmount) <= 0n
    ) {
      throw new JupiterSwapError(
        400,
        'INVALID_INPUT',
        'inputAtomicAmount must be a positive base-10 integer string',
      );
    }
  }

  if (!input.redis || typeof input.redis.eval !== 'function') {
    throw new JupiterSwapError(
      503,
      'STORAGE_UNAVAILABLE',
      'requestJupiterSwapOrder requires a valid Redis client for mandatory rl:jup rate limiting',
    );
  }

  const cfg = getAssetConfig(input.asset);
  const inputMint = input.side === 'buy' ? USDC_MINT : cfg.solanaMint;
  const outputMint = input.side === 'buy' ? cfg.solanaMint : USDC_MINT;
  const inputDecimals = input.side === 'buy' ? USDC_DECIMALS : cfg.decimals;
  const outputDecimals = input.side === 'buy' ? cfg.decimals : USDC_DECIMALS;

  // Load live mid price from Redis/Turso carry matrix (zero extra upstream calls).
  const matrix = await loadMatrixWithFallback({
    redis: hasJsonGet(input.redis) ? input.redis : null,
    db: input.db,
  }).catch(() => null);

  const rawMid =
    matrix?.payload.assets[input.asset]?.spotMidPrice ??
    matrix?.payload.longTailScanner?.find((entry) => entry.symbol === input.asset)?.spotMidPrice;
  const midPrice =
    typeof rawMid === 'number' && Number.isFinite(rawMid) && rawMid > 0 ? rawMid : null;

  if (midPrice === null && input.inputAtomicAmount === undefined) {
    throw new JupiterSwapError(
      503,
      'MATRIX_COLD',
      `Carry matrix mid price for ${input.asset} is not yet populated by the collector`,
    );
  }

  let amountAtomic: string;
  if (input.inputAtomicAmount !== undefined) {
    amountAtomic = input.inputAtomicAmount;
  } else if (input.side === 'buy') {
    amountAtomic = toAtomicAmountString(input.amountUsd, USDC_DECIMALS);
  } else {
    amountAtomic = toAtomicAmountString(input.amountUsd / (midPrice as number), cfg.decimals);
  }

  // MANDATORY RATE LIMIT: Signal interactive priority and acquire `rl:jup` <= 1 RPS token BEFORE any HTTP fetch.
  await signalInteractiveJupiterPriority(input.redis);
  await acquireJupiterToken(input.redis, {
    maxWaitMs: INTERACTIVE_RATE_LIMIT_MAX_WAIT_MS,
    ...input.rateLimitOptions,
  });

  const env = getServerEnv();
  const baseUrl = env.JUPITER_API_BASE_URL.replace(/\/+$/, '');
  const apiKey = env.JUPITER_API_KEY.trim();

  const params = new URLSearchParams({
    inputMint,
    outputMint,
    amount: amountAtomic,
    taker,
  });
  const url = `${baseUrl}/swap/v2/order?${params.toString()}`;
  const endpointLabel = `/swap/v2/order?taker=${shortenSolanaAddress(taker)}&asset=${input.asset}&side=${input.side}`;

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (apiKey.length > 0) {
    headers['x-api-key'] = apiKey;
  }

  const startMs = Date.now();
  let status = 0;
  let ledgerRecorded = false;

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(ORDER_REQUEST_TIMEOUT_MS),
    });

    status = response.status;
    const rawText = await response.text();
    const latencyMs = Math.max(0, Date.now() - startMs);

    if (!response.ok) {
      const snippet = sanitizeSecret(rawText.slice(0, 240), apiKey);
      const errMsg = `Jupiter HTTP ${status} on /swap/v2/order: ${snippet}`;
      ledgerRecorded = true;
      await safeRecordLedger(input.redis, {
        ts: Date.now(),
        source: 'jupiter',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus: 'MISS',
        error: errMsg,
      });
      throw new JupiterSwapError(502, 'JUPITER_UNAVAILABLE', errMsg);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText) as unknown;
    } catch (parseErr) {
      const errMsg = `Jupiter invalid JSON on /swap/v2/order: ${formatError(parseErr, apiKey)}`;
      ledgerRecorded = true;
      await safeRecordLedger(input.redis, {
        ts: Date.now(),
        source: 'jupiter',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus: 'MISS',
        error: errMsg,
      });
      throw new JupiterSwapError(502, 'JUPITER_UNAVAILABLE', errMsg);
    }

    if (!isPlainRecord(parsed)) {
      const errMsg = 'Jupiter /swap/v2/order response was not a JSON object';
      ledgerRecorded = true;
      await safeRecordLedger(input.redis, {
        ts: Date.now(),
        source: 'jupiter',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus: 'MISS',
        error: errMsg,
      });
      throw new JupiterSwapError(502, 'JUPITER_UNAVAILABLE', errMsg);
    }

    const raw = parsed as RawJupiterV2OrderResponse;
    const errorCode = parseErrorCode(raw.errorCode);
    const errorMessage = nonEmptyString(raw.errorMessage) ?? nonEmptyString(raw.error);
    const transaction = nonEmptyString(raw.transaction);
    const requestId = nonEmptyString(raw.requestId) ?? '';

    if (transaction !== null && requestId.length === 0) {
      const errMsg = 'Jupiter /swap/v2/order returned a transaction without requestId';
      ledgerRecorded = true;
      await safeRecordLedger(input.redis, {
        ts: Date.now(),
        source: 'jupiter',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus: 'MISS',
        error: errMsg,
      });
      throw new JupiterSwapError(502, 'JUPITER_UNAVAILABLE', errMsg);
    }

    const hasValidInAmount =
      typeof raw.inAmount === 'string' &&
      UNSIGNED_INT_REGEX.test(raw.inAmount) &&
      BigInt(raw.inAmount) > 0n;
    const hasValidOutAmount =
      typeof raw.outAmount === 'string' &&
      UNSIGNED_INT_REGEX.test(raw.outAmount) &&
      BigInt(raw.outAmount) > 0n;

    if ((!hasValidInAmount || !hasValidOutAmount) && errorMessage === null && errorCode === null) {
      const errMsg = 'Jupiter /swap/v2/order response is missing valid positive inAmount/outAmount';
      ledgerRecorded = true;
      await safeRecordLedger(input.redis, {
        ts: Date.now(),
        source: 'jupiter',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus: 'MISS',
        error: errMsg,
      });
      throw new JupiterSwapError(502, 'JUPITER_UNAVAILABLE', errMsg);
    }

    const inAmount =
      typeof raw.inAmount === 'string' && UNSIGNED_INT_REGEX.test(raw.inAmount)
        ? raw.inAmount
        : amountAtomic;
    const outAmount =
      typeof raw.outAmount === 'string' && UNSIGNED_INT_REGEX.test(raw.outAmount)
        ? raw.outAmount
        : '0';

    const inAmountDecimal = atomicToDecimal(inAmount, inputDecimals);
    const outAmountDecimal = atomicToDecimal(outAmount, outputDecimals);

    const rawFeeBps = parseFiniteNumber(raw.feeBps);
    const feeBps = rawFeeBps !== null && rawFeeBps >= 0 ? rawFeeBps : null;
    const router = nonEmptyString(raw.router);
    const swapType = nonEmptyString(raw.swapType);
    const priceImpactPct =
      parseFiniteNumber(raw.priceImpactPct) ?? parseFiniteNumber(raw.priceImpact);

    let costBps: number | null = null;
    if (midPrice !== null && inAmountDecimal > 0 && outAmountDecimal > 0) {
      // NEVER double-count feeBps — Jupiter Swap V2 already deducts it inside outAmount.
      const legCost = computeSpotLegCostFromQuote({
        side: input.side,
        notionalUsd: input.amountUsd,
        inAmountDecimal,
        outAmountDecimal,
        midPrice,
        reportedJupiterFeeBps: feeBps,
      });
      costBps = legCost.costBps;
    }

    ledgerRecorded = true;
    await safeRecordLedger(input.redis, {
      ts: Date.now(),
      source: 'jupiter',
      endpoint: endpointLabel,
      status,
      latencyMs,
      cacheStatus: 'MISS',
      ...(errorMessage ? { error: sanitizeSecret(errorMessage, apiKey).slice(0, 240) } : {}),
    });

    return {
      asset: input.asset,
      side: input.side,
      amountUsd: input.amountUsd,
      taker,
      requestId,
      transaction,
      inAmount,
      outAmount,
      inAmountDecimal,
      outAmountDecimal,
      inputMint: nonEmptyString(raw.inputMint) ?? inputMint,
      outputMint: nonEmptyString(raw.outputMint) ?? outputMint,
      feeBps,
      router,
      swapType,
      priceImpactPct,
      midPrice,
      costBps,
      errorCode,
      errorMessage: errorMessage ? sanitizeSecret(errorMessage, apiKey) : null,
    };
  } catch (err) {
    if (!ledgerRecorded) {
      const latencyMs = Math.max(0, Date.now() - startMs);
      await safeRecordLedger(input.redis, {
        ts: Date.now(),
        source: 'jupiter',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus: 'MISS',
        error: formatError(err, apiKey).slice(0, 300),
      });
    }

    if (err instanceof JupiterSwapError) {
      throw err;
    }

    throw new JupiterSwapError(
      502,
      'JUPITER_UNAVAILABLE',
      `Jupiter /swap/v2/order request failed: ${formatError(err, apiKey)}`,
    );
  }
}

/**
 * Submit a user-signed Solana transaction to Jupiter Swap V2 (`POST /swap/v2/execute`).
 *
 * - Enforces mandatory distributed Redis rate limiting (`acquireJupiterToken` on `rl:jup` <= 1 RPS) BEFORE `fetch()`.
 * - Attaches `solscanUrl` whenever a transaction `signature` is returned.
 * - Logs every Jupiter execution call to Redis `ledger` (`source: 'jupiter'`, `endpoint: '/swap/v2/execute'`).
 */
export async function executeJupiterSwapTransaction(
  input: ExecuteJupiterSwapInput,
): Promise<JupiterSwapExecuteResult> {
  const signedTransaction =
    typeof input.signedTransaction === 'string' ? input.signedTransaction.trim() : '';
  const requestId = typeof input.requestId === 'string' ? input.requestId.trim() : '';

  if (!isValidBase64String(signedTransaction)) {
    throw new JupiterSwapError(
      400,
      'INVALID_INPUT',
      'signedTransaction must be a valid base64 string of at least 32 characters',
    );
  }

  if (requestId.length === 0) {
    throw new JupiterSwapError(400, 'INVALID_INPUT', 'requestId must be a non-empty string');
  }

  if (!input.redis || typeof input.redis.eval !== 'function') {
    throw new JupiterSwapError(
      503,
      'STORAGE_UNAVAILABLE',
      'executeJupiterSwapTransaction requires a valid Redis client for mandatory rl:jup rate limiting',
    );
  }

  // MANDATORY RATE LIMIT: Signal interactive priority and acquire `rl:jup` <= 1 RPS token BEFORE any HTTP fetch.
  await signalInteractiveJupiterPriority(input.redis);
  await acquireJupiterToken(input.redis, {
    maxWaitMs: INTERACTIVE_RATE_LIMIT_MAX_WAIT_MS,
    ...input.rateLimitOptions,
  });

  const env = getServerEnv();
  const baseUrl = env.JUPITER_API_BASE_URL.replace(/\/+$/, '');
  const apiKey = env.JUPITER_API_KEY.trim();
  const url = `${baseUrl}/swap/v2/execute`;
  const endpointLabel = '/swap/v2/execute';

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (apiKey.length > 0) {
    headers['x-api-key'] = apiKey;
  }

  const startMs = Date.now();
  let status = 0;
  let ledgerRecorded = false;

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        signedTransaction,
        requestId,
      }),
      signal: AbortSignal.timeout(EXECUTE_REQUEST_TIMEOUT_MS),
    });

    status = response.status;
    const rawText = await response.text();
    const latencyMs = Math.max(0, Date.now() - startMs);

    if (!response.ok) {
      const snippet = sanitizeSecret(rawText.slice(0, 240), apiKey);
      const errMsg = `Jupiter HTTP ${status} on /swap/v2/execute: ${snippet}`;
      ledgerRecorded = true;
      await safeRecordLedger(input.redis, {
        ts: Date.now(),
        source: 'jupiter',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus: 'MISS',
        error: errMsg,
      });
      throw new JupiterSwapError(502, 'JUPITER_UNAVAILABLE', errMsg);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText) as unknown;
    } catch (parseErr) {
      const errMsg = `Jupiter invalid JSON on /swap/v2/execute: ${formatError(parseErr, apiKey)}`;
      ledgerRecorded = true;
      await safeRecordLedger(input.redis, {
        ts: Date.now(),
        source: 'jupiter',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus: 'MISS',
        error: errMsg,
      });
      throw new JupiterSwapError(502, 'JUPITER_UNAVAILABLE', errMsg);
    }

    if (!isPlainRecord(parsed)) {
      const errMsg = 'Jupiter /swap/v2/execute response was not a JSON object';
      ledgerRecorded = true;
      await safeRecordLedger(input.redis, {
        ts: Date.now(),
        source: 'jupiter',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus: 'MISS',
        error: errMsg,
      });
      throw new JupiterSwapError(502, 'JUPITER_UNAVAILABLE', errMsg);
    }

    const raw = parsed as RawJupiterV2ExecuteResponse;
    const execStatus = nonEmptyString(raw.status) ?? 'Unknown';
    const code = parseFiniteNumber(raw.code);
    const signature = nonEmptyString(raw.signature);
    const slot = parseSlot(raw.slot);
    const inputAmountResult =
      raw.inputAmountResult !== undefined && raw.inputAmountResult !== null
        ? nonEmptyString(String(raw.inputAmountResult))
        : null;
    const outputAmountResult =
      raw.outputAmountResult !== undefined && raw.outputAmountResult !== null
        ? nonEmptyString(String(raw.outputAmountResult))
        : null;
    const rawError = nonEmptyString(raw.error) ?? nonEmptyString(raw.errorMessage);
    const error = rawError ? sanitizeSecret(rawError, apiKey) : null;
    const solscanUrl = signature ? `https://solscan.io/tx/${signature}` : null;

    ledgerRecorded = true;
    await safeRecordLedger(input.redis, {
      ts: Date.now(),
      source: 'jupiter',
      endpoint: endpointLabel,
      status,
      latencyMs,
      cacheStatus: 'MISS',
      ...(error ? { error: error.slice(0, 240) } : {}),
    });

    return {
      status: execStatus,
      code,
      signature,
      slot,
      solscanUrl,
      inputAmountResult,
      outputAmountResult,
      error,
    };
  } catch (err) {
    if (!ledgerRecorded) {
      const latencyMs = Math.max(0, Date.now() - startMs);
      await safeRecordLedger(input.redis, {
        ts: Date.now(),
        source: 'jupiter',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus: 'MISS',
        error: formatError(err, apiKey).slice(0, 300),
      });
    }

    if (err instanceof JupiterSwapError) {
      throw err;
    }

    throw new JupiterSwapError(
      502,
      'JUPITER_UNAVAILABLE',
      `Jupiter /swap/v2/execute request failed: ${formatError(err, apiKey)}`,
    );
  }
}
