import { NextResponse } from 'next/server';
import { getAssetBySolanaMint } from '@/lib/assets';
import { isValidSolanaAddress } from '@/lib/clients/solana-rpc';
import { getServerEnv, requireEnvKey } from '@/lib/env';
import { BPS_PER_UNIT } from '@/lib/math';
import {
  cgWalletKey,
  getJson,
  getRedisClient,
  recordApiCall,
  REDIS_TTLS_SEC,
  setJson,
} from '@/lib/redis';
import { loadMatrixWithFallback } from '@/lib/server/matrix-service';
import type { AssetSymbol } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;
const WSOL_MINT = 'So11111111111111111111111111111111111111112';

interface RawWalletBalanceItem {
  network?: string;
  address?: string | null;
  token_type?: string | null;
  name?: string | null;
  symbol?: string | null;
  balance?: string | number | null;
  price_usd?: string | number | null;
  value_usd?: string | number | null;
}

interface RawCoinGeckoWalletBalancesResponse {
  data?: {
    attributes?: {
      wallet_address?: string;
      total_value_usd?: string | number | null;
      balances?: RawWalletBalanceItem[];
    };
  };
}

export interface WalletCarryHolding {
  symbol: AssetSymbol;
  name: string;
  solanaMint: string;
  balance: number;
  priceUsd: number;
  valueUsd: number;
  liveFundingApr: number | null;
  trailing7dFundingApr: number | null;
  /** Estimated one-way spot buy friction saved by hedging existing spot inventory. */
  buyFrictionSavedUsd: number | null;
  /** Days shaved off carry breakeven by eliminating the spot buy leg. */
  breakevenImprovementDays: number | null;
}

export interface WalletCarryScannerPayload {
  wallet: string;
  updatedAt: number;
  cached: boolean;
  totalWalletUsd: number;
  trackedHoldings: WalletCarryHolding[];
  computedBy: 'BasisDesk';
}

function toFinite(val: unknown): number | null {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'string' && val.trim().length > 0) {
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const wallet = (url.searchParams.get('wallet') ?? '').trim();

  if (!isValidSolanaAddress(wallet)) {
    return NextResponse.json(
      { error: 'Invalid Solana wallet address', code: 'INVALID_WALLET' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  let redis: ReturnType<typeof getRedisClient> | null = null;
  try {
    redis = getRedisClient();
  } catch {
    redis = null;
  }

  const cacheKey = cgWalletKey(wallet);
  if (redis) {
    const cached = await getJson<WalletCarryScannerPayload>(redis, cacheKey).catch(() => null);
    if (cached && cached.wallet === wallet) {
      return NextResponse.json(
        { ...cached, cached: true },
        { status: 200, headers: NO_STORE_HEADERS },
      );
    }
  }

  let apiKey: string;
  try {
    apiKey = requireEnvKey('COINGECKO_API_KEY');
  } catch {
    return NextResponse.json(
      { error: 'CoinGecko API configuration unavailable', code: 'UPSTREAM_UNAVAILABLE' },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const baseUrl = getServerEnv().COINGECKO_API_BASE_URL.replace(/\/+$/, '');
  const endpointPath = `/onchain/wallets/${encodeURIComponent(wallet)}/balances?networks=solana`;
  const fullUrl = `${baseUrl}${endpointPath}`;
  const startedAt = Date.now();

  let rawBalances: RawCoinGeckoWalletBalancesResponse;
  try {
    const response = await fetch(fullUrl, {
      method: 'GET',
      headers: {
        'x-cg-pro-api-key': apiKey,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(12_000),
    });

    const latencyMs = Math.max(0, Date.now() - startedAt);
    const text = await response.text();

    if (redis) {
      await recordApiCall(redis, {
        ts: Date.now(),
        source: 'coingecko',
        endpoint: `GET /onchain/wallets/{wallet}/balances?networks=solana`,
        status: response.status,
        latencyMs,
        cacheStatus: 'MISS',
        ...(response.ok ? {} : { error: `HTTP ${response.status}` }),
      }).catch(() => undefined);
    }

    if (!response.ok) {
      return NextResponse.json(
        { error: `CoinGecko Wallet API returned HTTP ${response.status}`, code: 'UPSTREAM_ERROR' },
        { status: 502, headers: NO_STORE_HEADERS },
      );
    }

    rawBalances = JSON.parse(text) as RawCoinGeckoWalletBalancesResponse;
  } catch {
    return NextResponse.json(
      { error: 'Could not reach CoinGecko Wallet Balances API', code: 'UPSTREAM_ERROR' },
      { status: 502, headers: NO_STORE_HEADERS },
    );
  }

  const matrix = await loadMatrixWithFallback({ redis }).catch(() => null);
  const items = rawBalances.data?.attributes?.balances ?? [];
  const totalWalletUsd = toFinite(rawBalances.data?.attributes?.total_value_usd) ?? 0;

  // Aggregate native SOL + wSOL and match every SPL mint against our 27-asset registry
  const bySymbol = new Map<AssetSymbol, { balance: number; valueUsd: number; priceUsd: number; mint: string; name: string }>();
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const isNativeSol =
      item.token_type === 'native' ||
      (typeof item.symbol === 'string' && item.symbol.toUpperCase() === 'SOL' && !item.address);
    const mint = isNativeSol ? WSOL_MINT : (item.address ?? '');
    const cfg = getAssetBySolanaMint(mint);
    if (!cfg) continue;

    const balance = toFinite(item.balance) ?? 0;
    const valueUsd = toFinite(item.value_usd) ?? 0;
    const priceUsd = toFinite(item.price_usd) ?? (balance > 0 ? valueUsd / balance : 0);
    if (balance <= 0 || valueUsd < 1) continue;

    const prev = bySymbol.get(cfg.symbol);
    if (prev) {
      prev.balance += balance;
      prev.valueUsd += valueUsd;
    } else {
      bySymbol.set(cfg.symbol, {
        balance,
        valueUsd,
        priceUsd,
        mint: cfg.solanaMint,
        name: cfg.name,
      });
    }
  }

  const trackedHoldings: WalletCarryHolding[] = [];
  for (const [symbol, holding] of bySymbol.entries()) {
    const hlVenue = matrix?.payload.venues[symbol]?.hyperliquid ?? null;
    const scannerEntry =
      matrix?.payload.longTailScanner?.find((e) => e.symbol === symbol) ?? null;
    const liveFundingApr = hlVenue?.current?.apr ?? scannerEntry?.liveFundingApr ?? null;
    const trailing7dFundingApr =
      hlVenue?.trailing7dApr ?? scannerEntry?.trailing7dFundingApr ?? null;

    // Match closest quote tier to estimate buy-side Jupiter friction saved
    const tierSize = holding.valueUsd >= 25_000 ? 50000 : holding.valueUsd >= 3_500 ? 10000 : 1000;
    const pair = matrix?.payload.quotes[symbol]?.[tierSize] ?? null;
    const buyLegBps =
      typeof pair?.buyLegCostBps === 'number' && Number.isFinite(pair.buyLegCostBps) && pair.buyLegCostBps >= 0
        ? pair.buyLegCostBps
        : pair?.roundTripCostBps != null
          ? Math.max(0, pair.roundTripCostBps) / 2
          : null;

    const buyFrictionSavedUsd =
      buyLegBps !== null ? (buyLegBps / BPS_PER_UNIT) * holding.valueUsd : null;

    const effectiveApr = trailing7dFundingApr ?? liveFundingApr;
    const dailyFundingUsd =
      effectiveApr !== null && effectiveApr > 0 ? (holding.valueUsd * effectiveApr) / 365 : null;
    const breakevenImprovementDays =
      buyFrictionSavedUsd !== null && dailyFundingUsd !== null && dailyFundingUsd > 0
        ? buyFrictionSavedUsd / dailyFundingUsd
        : null;

    trackedHoldings.push({
      symbol,
      name: holding.name,
      solanaMint: holding.mint,
      balance: holding.balance,
      priceUsd: holding.priceUsd,
      valueUsd: holding.valueUsd,
      liveFundingApr,
      trailing7dFundingApr,
      buyFrictionSavedUsd,
      breakevenImprovementDays,
    });
  }

  trackedHoldings.sort((a, b) => b.valueUsd - a.valueUsd);

  const payload: WalletCarryScannerPayload = {
    wallet,
    updatedAt: Date.now(),
    cached: false,
    totalWalletUsd,
    trackedHoldings,
    computedBy: 'BasisDesk',
  };

  if (redis) {
    await setJson(redis, cacheKey, payload, REDIS_TTLS_SEC.CG_WALLET_BALANCES).catch(
      () => undefined,
    );
  }

  return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
}
