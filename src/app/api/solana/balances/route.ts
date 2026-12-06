import { NextResponse } from 'next/server';
import {
  fetchWalletBalances,
  isValidSolanaAddress,
  SolanaRpcError,
} from '@/lib/clients/solana-rpc';
import { getDbClient, type DbClient } from '@/lib/db';
import { getRedisClient } from '@/lib/redis';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
} as const;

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

export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const wallet = url.searchParams.get('wallet')?.trim() ?? '';

  if (!wallet || !isValidSolanaAddress(wallet)) {
    return NextResponse.json(
      {
        error: 'Query parameter "wallet" must be a valid Solana base58 public key',
        code: 'INVALID_WALLET',
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const refreshParam = url.searchParams.get('refresh')?.trim().toLowerCase() ?? '0';
  const forceRefresh = refreshParam === '1' || refreshParam === 'true';

  try {
    const result = await fetchWalletBalances({
      wallet,
      redis: safeGetRedisClient(),
      db: safeGetDbClient(),
      forceRefresh,
    });

    return NextResponse.json(result, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (err) {
    if (err instanceof SolanaRpcError) {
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
        error: 'Solana Mainnet RPC balance lookup failed',
        code: 'SOLANA_RPC_UNAVAILABLE',
      },
      { status: 502, headers: NO_STORE_HEADERS },
    );
  }
}
