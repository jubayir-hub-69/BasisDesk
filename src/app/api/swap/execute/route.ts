import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  executeJupiterSwapTransaction,
  isValidBase64String,
  JupiterSwapError,
} from '@/lib/clients/jupiter-swap';
import { getServerEnv } from '@/lib/env';
import { getRedisClient, JupiterRateLimitTimeoutError } from '@/lib/redis';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
} as const;

const swapExecuteBodySchema = z.object({
  signedTransaction: z
    .string()
    .trim()
    .min(32, 'signedTransaction must be at least 32 characters')
    .refine(isValidBase64String, 'signedTransaction must be valid base64'),
  requestId: z.string().trim().min(1, 'requestId is required'),
});

function safeGetRedisClient() {
  try {
    return getRedisClient();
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

  const parsed = swapExecuteBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    const issueSummary = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
      .join('; ');
    return NextResponse.json(
      {
        error: issueSummary || 'Invalid swap execute request',
        code: 'INVALID_INPUT',
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const redis = safeGetRedisClient();
  if (!redis) {
    return NextResponse.json(
      {
        error: 'Redis rate limiter is unavailable; cannot safely execute Jupiter swap',
        code: 'STORAGE_UNAVAILABLE',
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const result = await executeJupiterSwapTransaction({
      signedTransaction: parsed.data.signedTransaction,
      requestId: parsed.data.requestId,
      redis,
    });

    return NextResponse.json(result, {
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
        error: 'Jupiter Swap V2 execution request failed',
        code: 'JUPITER_UNAVAILABLE',
      },
      { status: 502, headers: NO_STORE_HEADERS },
    );
  }
}
