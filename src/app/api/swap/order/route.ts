import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  JupiterSwapError,
  requestJupiterSwapOrder,
} from '@/lib/clients/jupiter-swap';
import { isValidSolanaAddress } from '@/lib/clients/solana-rpc';
import { getDbClient, type DbClient } from '@/lib/db';
import { getServerEnv } from '@/lib/env';
import { getRedisClient, JupiterRateLimitTimeoutError } from '@/lib/redis';

import { ALL_TRACKED_ASSETS, type AssetSymbol } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
} as const;

const TRACKED_ASSET_ENUM = ALL_TRACKED_ASSETS as unknown as readonly [AssetSymbol, ...AssetSymbol[]];

const swapOrderBodySchema = z.object({
  asset: z.enum(TRACKED_ASSET_ENUM),
  side: z.enum(['buy', 'sell']),
  amountUsd: z.number().finite().min(1).max(100_000),
  inputAtomicAmount: z
    .string()
    .regex(/^\d+$/, 'inputAtomicAmount must be an unsigned base-10 integer string')
    .refine((value) => BigInt(value) > 0n, 'inputAtomicAmount must be greater than zero')
    .optional(),
  taker: z
    .string()
    .trim()
    .refine(isValidSolanaAddress, 'taker must be a valid Solana base58 public key'),
});

function safeGetRedisClient() {
  try {
    return getRedisClient();
  } catch {
    return null;
  }
}

function safeGetDbClient(): DbClient | null {
  try {
    return getDbClient();
  } catch {
    return null;
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const cluster = getServerEnv().NEXT_PUBLIC_SOLANA_CLUSTER;
  if (cluster !== 'mainnet-beta') {
    return NextResponse.json(
      {
        error: `Spot swap execution is restricted to Solana mainnet-beta (current cluster: ${cluster})`,
        code: 'MAINNET_ONLY',
      },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      {
        error: 'Request body must be valid JSON',
        code: 'INVALID_INPUT',
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const parsed = swapOrderBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    const issueSummary = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
      .join('; ');
    return NextResponse.json(
      {
        error: issueSummary || 'Invalid swap order request',
        code: 'INVALID_INPUT',
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const redis = safeGetRedisClient();
  if (!redis) {
    return NextResponse.json(
      {
        error: 'Redis rate limiter is unavailable; cannot safely issue Jupiter swap order',
        code: 'STORAGE_UNAVAILABLE',
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const order = await requestJupiterSwapOrder({
      asset: parsed.data.asset,
      side: parsed.data.side,
      amountUsd: parsed.data.amountUsd,
      inputAtomicAmount: parsed.data.inputAtomicAmount,
      taker: parsed.data.taker,
      redis,
      db: safeGetDbClient(),
    });

    return NextResponse.json(order, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (err) {
    if (err instanceof JupiterRateLimitTimeoutError) {
      const retryAfterSec = Math.max(1, Math.ceil(err.retryAfterMs / 1000));
      return NextResponse.json(
        {
          error: 'Jupiter swap rate limit reached; please retry shortly',
          code: 'RATE_LIMITED',
          retryAfterMs: err.retryAfterMs,
        },
        {
          status: 429,
          headers: {
            ...NO_STORE_HEADERS,
            'Retry-After': String(retryAfterSec),
          },
        },
      );
    }

    if (err instanceof JupiterSwapError) {
      return NextResponse.json(
        {
          error: err.message,
          code: err.code,
        },
        { status: err.status, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(
      {
        error: 'Jupiter Swap V2 order request failed',
        code: 'JUPITER_UNAVAILABLE',
      },
      { status: 502, headers: NO_STORE_HEADERS },
    );
  }
}
