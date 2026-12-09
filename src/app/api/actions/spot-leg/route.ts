import { NextResponse } from 'next/server';
import { z } from 'zod';
import { SOLANA_ACTIONS_HEADERS } from '@/app/actions.json/route';
import { ASSET_REGISTRY, normalizeAssetSymbol } from '@/lib/assets';
import { JupiterSwapError, requestJupiterSwapOrder } from '@/lib/clients/jupiter-swap';
import { isValidSolanaAddress } from '@/lib/clients/solana-rpc';
import { getDbClient, type DbClient } from '@/lib/db';
import { getServerEnv } from '@/lib/env';
import { getRedisClient, JupiterRateLimitTimeoutError } from '@/lib/redis';
import { loadMatrixWithFallback } from '@/lib/server/matrix-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const ACTION_RESPONSE_HEADERS = {
  ...SOLANA_ACTIONS_HEADERS,
  'Cache-Control': 'no-store',
} as const;

const postBodySchema = z.object({
  account: z
    .string()
    .trim()
    .refine(isValidSolanaAddress, 'account must be a valid Solana base58 public key'),
});

function parseAmountUsd(raw: string | null): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1 || n > 100_000) {
    return 25;
  }
  return Math.round(n * 100) / 100;
}

function safeGetRedis() {
  try {
    return getRedisClient();
  } catch {
    return null;
  }
}

function safeGetDb(): DbClient | null {
  try {
    return getDbClient();
  } catch {
    return null;
  }
}

export function OPTIONS(): NextResponse {
  return new NextResponse(null, {
    status: 204,
    headers: ACTION_RESPONSE_HEADERS,
  });
}

/**
 * Solana Actions / Blinks metadata endpoint (`GET /api/actions/spot-leg?asset=SOL&amount=25`).
 * Surfaces live BasisDesk carry context and 1-click non-custodial Jupiter Swap V2 spot-leg actions.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const rawAsset = url.searchParams.get('asset') ?? 'SOL';
  const symbol = normalizeAssetSymbol(rawAsset);

  if (!symbol) {
    return NextResponse.json(
      { message: `Unsupported Solana carry asset "${rawAsset}"` },
      { status: 400, headers: ACTION_RESPONSE_HEADERS },
    );
  }

  const amountUsd = parseAmountUsd(url.searchParams.get('amount'));
  const cfg = ASSET_REGISTRY[symbol];
  const origin = url.origin;
  const icon = `${origin}/brand/basisdesk-logo.png`;

  const matrix = await loadMatrixWithFallback({
    redis: safeGetRedis(),
    db: safeGetDb(),
  }).catch(() => null);

  const hlVenue = matrix?.payload.venues[symbol]?.hyperliquid ?? null;
  const scanner = matrix?.payload.longTailScanner?.find((e) => e.symbol === symbol) ?? null;
  const liveApr = hlVenue?.current?.apr ?? scanner?.liveFundingApr ?? null;
  const aprText =
    liveApr !== null ? `${(liveApr * 100).toFixed(2)}% live Hyperliquid APR` : 'live Hyperliquid carry';

  return NextResponse.json(
    {
      type: 'action',
      icon,
      title: `BasisDesk · Buy ${symbol} Spot Carry Leg`,
      description: `Execute the non-custodial Solana Mainnet USDC -> ${symbol} (${cfg.name}) spot leg via Jupiter Swap V2 (${aprText}). Pair with a short ${cfg.hyperliquidCoin}-PERP hedge on BasisDesk. Computed by BasisDesk · not CoinGecko.`,
      label: `Buy $${amountUsd} ${symbol}`,
      links: {
        actions: [
          {
            type: 'transaction',
            label: `Buy $25 ${symbol}`,
            href: `${origin}/api/actions/spot-leg?asset=${symbol}&amount=25`,
          },
          {
            type: 'transaction',
            label: `Buy $100 ${symbol}`,
            href: `${origin}/api/actions/spot-leg?asset=${symbol}&amount=100`,
          },
          {
            type: 'transaction',
            label: `Buy custom ${symbol}`,
            href: `${origin}/api/actions/spot-leg?asset=${symbol}&amount={amount}`,
            parameters: [
              {
                name: 'amount',
                label: 'USDC amount ($1 - $100,000)',
                required: true,
              },
            ],
          },
        ],
      },
    },
    { status: 200, headers: ACTION_RESPONSE_HEADERS },
  );
}

/**
 * Solana Actions / Blinks transaction builder (`POST /api/actions/spot-leg?asset=SOL&amount=25`).
 * Enforces Mainnet-only cluster guard and distributed `rl:jup <= 1 RPS` rate limiting.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const cluster = getServerEnv().NEXT_PUBLIC_SOLANA_CLUSTER;
  if (cluster !== 'mainnet-beta') {
    return NextResponse.json(
      { message: `BasisDesk Blink swaps require mainnet-beta (current cluster: ${cluster})` },
      { status: 403, headers: ACTION_RESPONSE_HEADERS },
    );
  }

  const url = new URL(request.url);
  const symbol = normalizeAssetSymbol(url.searchParams.get('asset') ?? 'SOL');
  if (!symbol) {
    return NextResponse.json(
      { message: 'Unsupported Solana carry asset' },
      { status: 400, headers: ACTION_RESPONSE_HEADERS },
    );
  }

  const amountUsd = parseAmountUsd(url.searchParams.get('amount'));

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { message: 'Request body must be valid JSON with an account public key' },
      { status: 400, headers: ACTION_RESPONSE_HEADERS },
    );
  }

  const parsed = postBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { message: 'Invalid Solana account public key' },
      { status: 400, headers: ACTION_RESPONSE_HEADERS },
    );
  }

  const redis = safeGetRedis();
  if (!redis) {
    return NextResponse.json(
      { message: 'Rate limiter unavailable; retry shortly' },
      { status: 503, headers: ACTION_RESPONSE_HEADERS },
    );
  }

  try {
    const order = await requestJupiterSwapOrder({
      asset: symbol,
      side: 'buy',
      amountUsd,
      taker: parsed.data.account,
      redis,
      db: safeGetDb(),
    });

    if (!order.transaction) {
      return NextResponse.json(
        { message: order.errorMessage ?? 'Jupiter did not return a signable transaction (check wallet USDC balance)' },
        { status: 422, headers: ACTION_RESPONSE_HEADERS },
      );
    }

    return NextResponse.json(
      {
        type: 'transaction',
        transaction: order.transaction,
        message: `Swap $${amountUsd} USDC -> ${order.outAmountDecimal.toFixed(4)} ${symbol} via Jupiter (${order.router ?? 'Swap V2'}). Pair with a short ${ASSET_REGISTRY[symbol].hyperliquidCoin}-PERP hedge on BasisDesk.`,
      },
      { status: 200, headers: ACTION_RESPONSE_HEADERS },
    );
  } catch (err) {
    if (err instanceof JupiterRateLimitTimeoutError) {
      return NextResponse.json(
        { message: 'Jupiter rate limit busy; please retry in a second' },
        { status: 429, headers: ACTION_RESPONSE_HEADERS },
      );
    }
    if (err instanceof JupiterSwapError) {
      return NextResponse.json(
        { message: err.message },
        { status: err.status, headers: ACTION_RESPONSE_HEADERS },
      );
    }
    return NextResponse.json(
      { message: 'Jupiter Swap V2 Blink transaction build failed' },
      { status: 502, headers: ACTION_RESPONSE_HEADERS },
    );
  }
}
