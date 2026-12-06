import { getAssetConfig, USDC_DECIMALS, USDC_MINT } from '@/lib/assets';
import { getServerEnv } from '@/lib/env';
import { computeSpotLegCostFromQuote } from '@/lib/math';
import {
  acquireJupiterToken,
  recordApiCall,
  type AcquireJupiterTokenOptions,
  type RedisEvalClient,
  type RedisLedgerClient,
} from '@/lib/redis';
import type {
  ApiLedgerEntry,
  AssetSymbol,
  QuoteSnapshotRow,
  TradeSide,
} from '@/lib/types';

const REQUEST_TIMEOUT_MS = 15_000;
const UNSIGNED_INT_REGEX = /^\d+$/;

export type JupiterRedisClient = RedisEvalClient & Partial<RedisLedgerClient>;

export interface FetchJupiterCarryQuoteInput {
  asset: AssetSymbol;
  sizeUsd: number;
  side: TradeSide;
  /** Verified reference CoinGecko spot mid price in USD per 1 base token. */
  midPrice: number;
  /**
   * Required Redis client used for MANDATORY distributed rate limiting (`rl:jup` <= 1 RPS)
   * and API ledger recording. Cannot be omitted or null.
   */
  redis: JupiterRedisClient;
  /** Optional explicit atomic input amount (e.g. exact bought token lamports for sell leg). */
  inputAtomicAmount?: string;
  /** Optional overrides for `acquireJupiterToken` (primarily for unit tests). */
  rateLimitOptions?: AcquireJupiterTokenOptions;
}

interface RawJupiterOrderResponse {
  inAmount?: string;
  outAmount?: string;
  feeBps?: number | null;
  router?: string | null;
  inputMint?: string;
  outputMint?: string;
}

function assertPositiveFinite(value: number, name: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number, received ${String(value)}`);
  }
}

function assertValidDecimals(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new RangeError(`decimals must be an integer in [0, 18], received ${decimals}`);
  }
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

function hasLedgerMethods(
  redis: JupiterRedisClient | null | undefined,
): redis is JupiterRedisClient & RedisLedgerClient {
  return Boolean(
    redis &&
      typeof redis.pipeline === 'function' &&
      typeof redis.lrange === 'function',
  );
}

async function safeRecordLedger(
  redis: JupiterRedisClient | null | undefined,
  entry: ApiLedgerEntry,
): Promise<void> {
  if (!hasLedgerMethods(redis)) {
    return;
  }
  try {
    await recordApiCall(redis, entry);
  } catch {
    // Non-fatal: Redis ledger failure must never break quote retrieval.
  }
}

/**
 * Convert a positive decimal quantity into an exact base-10 atomic integer string
 * using `BigInt` scaling (eliminating floating-point precision loss and scientific
 * notation such as `"2.638e+16"` for large BONK atomic amounts).
 */
export function toAtomicAmountString(decimalAmount: number, decimals: number): string {
  assertPositiveFinite(decimalAmount, 'decimalAmount');
  assertValidDecimals(decimals);

  // Use toFixed(decimals) for standard ranges (< 1e21); if exponential notation ever occurs,
  // shift decimal digits cleanly using string manipulation + BigInt.
  const fixed = decimalAmount.toFixed(decimals);
  let digits: string;

  if (!fixed.includes('e') && !fixed.includes('E')) {
    digits = fixed.replace('.', '');
  } else {
    const expStr = decimalAmount.toExponential(15);
    const [mantissa, expPart] = expStr.split(/[eE]/);
    const exponent = Number(expPart);
    const [intPart = '0', fracPart = ''] = (mantissa ?? '0').split('.');
    const combined = `${intPart}${fracPart}`;
    const totalShift = exponent + decimals - fracPart.length;

    if (totalShift >= 0) {
      digits = `${combined}${'0'.repeat(totalShift)}`;
    } else {
      const cutIndex = combined.length + totalShift;
      digits = cutIndex > 0 ? combined.slice(0, cutIndex) : '0';
    }
  }

  const atomic = BigInt(digits);
  if (atomic <= 0n) {
    throw new RangeError(
      `Computed atomic amount must be > 0 (decimalAmount=${decimalAmount}, decimals=${decimals})`,
    );
  }

  return atomic.toString();
}

/**
 * Convert an exact base-10 atomic integer string into a JS decimal number using `BigInt`
 * division + remainder assembly to avoid intermediate floating-point overflow.
 */
export function atomicToDecimal(atomicAmount: string, decimals: number): number {
  assertValidDecimals(decimals);

  if (typeof atomicAmount !== 'string' || !UNSIGNED_INT_REGEX.test(atomicAmount)) {
    throw new RangeError(`atomicAmount must be an unsigned integer string, received "${String(atomicAmount)}"`);
  }

  const raw = BigInt(atomicAmount);
  if (decimals === 0) {
    return Number(raw.toString());
  }

  const scale = 10n ** BigInt(decimals);
  const whole = raw / scale;
  const frac = raw % scale;
  const decimalStr = `${whole.toString()}.${frac.toString().padStart(decimals, '0')}`;
  const value = Number(decimalStr);

  if (!Number.isFinite(value)) {
    throw new RangeError(`Converted decimal amount is not finite for atomicAmount="${atomicAmount}"`);
  }

  return value;
}

/**
 * Fetch a live Jupiter Swap V2 quote (`GET /swap/v2/order`, WITHOUT `taker`) for a BasisDesk carry leg.
 *
 * - Unconditionally enforces the distributed Redis token bucket (`await acquireJupiterToken(redis)`)
 *   BEFORE every HTTP request (throws if `redis` is missing).
 * - Uses exact `BigInt` atomic integer scaling (`USDC_DECIMALS = 6` for `buy`, asset decimals `9/6/5/6` for `sell`).
 * - Computes `costBps` via `computeSpotLegCostFromQuote` from `@/lib/math`, NEVER double-counting Jupiter's
 *   `feeBps` (already deducted inside `outAmount`, verified live in `docs/day1-findings.md`).
 * - Logs a real `ApiLedgerEntry` (`source: 'jupiter'`) to Redis via `recordApiCall`.
 */
export async function fetchJupiterCarryQuote(
  input: FetchJupiterCarryQuoteInput,
): Promise<QuoteSnapshotRow> {
  const cfg = getAssetConfig(input.asset);
  assertPositiveFinite(input.sizeUsd, 'sizeUsd');
  assertPositiveFinite(input.midPrice, 'midPrice');

  if (input.side !== 'buy' && input.side !== 'sell') {
    throw new RangeError(`side must be "buy" or "sell", received "${String(input.side)}"`);
  }

  const inputMint = input.side === 'buy' ? USDC_MINT : cfg.solanaMint;
  const outputMint = input.side === 'buy' ? cfg.solanaMint : USDC_MINT;
  const inputDecimals = input.side === 'buy' ? USDC_DECIMALS : cfg.decimals;
  const outputDecimals = input.side === 'buy' ? cfg.decimals : USDC_DECIMALS;

  let amountAtomic: string;
  if (input.inputAtomicAmount !== undefined) {
    if (!UNSIGNED_INT_REGEX.test(input.inputAtomicAmount) || BigInt(input.inputAtomicAmount) <= 0n) {
      throw new RangeError(
        `inputAtomicAmount must be a positive integer string, received "${input.inputAtomicAmount}"`,
      );
    }
    amountAtomic = input.inputAtomicAmount;
  } else if (input.side === 'buy') {
    amountAtomic = toAtomicAmountString(input.sizeUsd, USDC_DECIMALS);
  } else {
    amountAtomic = toAtomicAmountString(input.sizeUsd / input.midPrice, cfg.decimals);
  }

  // MANDATORY RATE LIMIT: Unconditionally require Redis and acquire `rl:jup` <= 1 RPS token before HTTP.
  if (!input.redis || typeof input.redis.eval !== 'function') {
    throw new Error(
      'fetchJupiterCarryQuote requires a valid Redis client for mandatory rl:jup rate limiting',
    );
  }
  await acquireJupiterToken(input.redis, input.rateLimitOptions);

  const env = getServerEnv();
  const baseUrl = env.JUPITER_API_BASE_URL.replace(/\/+$/, '');
  const apiKey = env.JUPITER_API_KEY.trim();

  const params = new URLSearchParams({
    inputMint,
    outputMint,
    amount: amountAtomic,
  });
  const url = `${baseUrl}/swap/v2/order?${params.toString()}`;
  const endpointLabel = `GET /swap/v2/order?asset=${input.asset}&side=${input.side}&sizeUsd=${input.sizeUsd}`;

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
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    status = response.status;
    const rawText = await response.text();
    const latencyMs = Math.max(0, Date.now() - startMs);

    if (!response.ok) {
      const snippet = sanitizeMessage(rawText.slice(0, 240), apiKey);
      const errMsg = `Jupiter HTTP ${status} on ${endpointLabel}: ${snippet}`;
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
      throw new Error(errMsg);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText) as unknown;
    } catch (parseErr) {
      const errMsg = `Jupiter invalid JSON on ${endpointLabel}: ${formatError(parseErr, apiKey)}`;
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
      throw new Error(errMsg);
    }

    if (!parsed || typeof parsed !== 'object') {
      const errMsg = `Jupiter response on ${endpointLabel} was not an object`;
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
      throw new Error(errMsg);
    }

    const order = parsed as RawJupiterOrderResponse;
    if (
      typeof order.inAmount !== 'string' ||
      !UNSIGNED_INT_REGEX.test(order.inAmount) ||
      BigInt(order.inAmount) <= 0n ||
      typeof order.outAmount !== 'string' ||
      !UNSIGNED_INT_REGEX.test(order.outAmount) ||
      BigInt(order.outAmount) <= 0n
    ) {
      const errMsg = `Jupiter response on ${endpointLabel} is missing valid positive inAmount/outAmount`;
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
      throw new Error(errMsg);
    }

    const feeBps =
      typeof order.feeBps === 'number' && Number.isFinite(order.feeBps) && order.feeBps >= 0
        ? order.feeBps
        : null;
    const router =
      typeof order.router === 'string' && order.router.trim().length > 0
        ? order.router.trim()
        : null;

    const inAmountDecimal = atomicToDecimal(order.inAmount, inputDecimals);
    const outAmountDecimal = atomicToDecimal(order.outAmount, outputDecimals);

    // IMPORTANT: `computeSpotLegCostFromQuote` NEVER adds `reportedJupiterFeeBps` a second time,
    // because Jupiter Swap V2 already deducts `feeBps` from top-level `outAmount`.
    const legCost = computeSpotLegCostFromQuote({
      side: input.side,
      notionalUsd: input.sizeUsd,
      inAmountDecimal,
      outAmountDecimal,
      midPrice: input.midPrice,
      reportedJupiterFeeBps: feeBps,
    });

    const fetchedAt = Date.now();
    ledgerRecorded = true;
    await safeRecordLedger(input.redis, {
      ts: fetchedAt,
      source: 'jupiter',
      endpoint: endpointLabel,
      status,
      latencyMs,
      cacheStatus: 'MISS',
    });

    return {
      asset: input.asset,
      sizeUsd: input.sizeUsd,
      side: input.side,
      ts: fetchedAt,
      inAmount: order.inAmount,
      outAmount: order.outAmount,
      feeBps,
      router,
      midPrice: input.midPrice,
      costBps: legCost.costBps,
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
    throw err;
  }
}
