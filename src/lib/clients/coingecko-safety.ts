import { getAssetConfig } from '@/lib/assets';
import { getServerEnv, requireEnvKey } from '@/lib/env';
import {
  classifySmartMoneyFlow,
  evaluateSpotSafetyGate,
  type TopTraderFlowInput,
} from '@/lib/math/safety';
import {
  cgSafetyKey,
  getJson,
  recordApiCall,
  REDIS_TTLS_SEC,
  setJson,
  type RedisJsonClient,
  type RedisLedgerClient,
} from '@/lib/redis';
import type { ApiLedgerEntry, AssetSymbol, SpotSafetySnapshot } from '@/lib/types';

const REQUEST_TIMEOUT_MS = 12_000;

export type SpotSafetyRedisClient = Partial<RedisJsonClient> & Partial<RedisLedgerClient>;

interface RawTokenInfoResponse {
  data?: {
    attributes?: {
      gt_score?: number | string | null;
      gt_score_details?: {
        pool?: number | string | null;
        transaction?: number | string | null;
        creation?: number | string | null;
        info?: number | string | null;
        holders?: number | string | null;
      } | null;
      gt_verified?: boolean | null;
      mint_authority?: string | boolean | null;
      freeze_authority?: string | boolean | null;
      is_honeypot?: string | boolean | null;
      developer_holding_percentage?: number | string | null;
      holders?: {
        count?: number | string | null;
        distribution_percentage?: {
          top_10?: number | string | null;
        } | null;
      } | null;
    };
  };
}

interface RawTopHolderItem {
  rank?: number;
  address?: string;
  label?: string | null;
  percentage?: number | string | null;
}

interface RawTopHoldersResponse {
  data?: {
    attributes?: {
      holders?: RawTopHolderItem[];
    };
  };
}

interface RawTopTraderItem {
  address?: string;
  realized_pnl_usd?: number | string | null;
  unrealized_pnl_usd?: number | string | null;
  token_balance?: number | string | null;
  total_buy_count?: number | string | null;
  total_sell_count?: number | string | null;
  total_buy_usd?: number | string | null;
  total_sell_usd?: number | string | null;
}

interface RawTopTradersResponse {
  data?: {
    attributes?: {
      traders?: RawTopTraderItem[];
    };
  };
}

interface RawWalletPnlResponse {
  data?: {
    attributes?: {
      total_realized_pnl_usd?: number | string | null;
      total_unrealized_pnl_usd?: number | string | null;
    };
  };
}

function assertServerOnly(): void {
  if (typeof window !== 'undefined') {
    throw new Error('src/lib/clients/coingecko-safety.ts is server-only.');
  }
}

function parseFinite(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseYesNoBool(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const norm = value.trim().toLowerCase();
    if (norm === 'yes' || norm === 'true' || norm === 'active') return true;
    if (norm === 'no' || norm === 'false' || norm === 'revoked' || norm === 'none') return false;
  }
  return null;
}

function isLiquidityPoolLabel(label: string | null | undefined): boolean {
  if (!label) return false;
  const norm = label.trim().toLowerCase();
  return (
    norm === 'lp' ||
    norm.includes('liquidity') ||
    norm.includes('pool') ||
    norm.includes('raydium') ||
    norm.includes('orca') ||
    norm.includes('meteora') ||
    norm.includes('vault') ||
    norm.includes('amm')
  );
}

function sanitizeMessage(message: string, secret: string): string {
  return secret ? message.split(secret).join('[REDACTED]') : message;
}

async function safeRecordLedger(
  redis: SpotSafetyRedisClient | null | undefined,
  entry: ApiLedgerEntry,
): Promise<void> {
  if (!redis || typeof redis.pipeline !== 'function' || typeof redis.lrange !== 'function') {
    return;
  }
  try {
    await recordApiCall(redis as RedisLedgerClient, entry);
  } catch {
    // Non-fatal
  }
}

async function fetchCgOnchainJson<T>(
  pathWithQuery: string,
  redis?: SpotSafetyRedisClient | null,
): Promise<T | null> {
  assertServerOnly();
  const baseUrl = getServerEnv().COINGECKO_API_BASE_URL.replace(/\/+$/, '');
  const apiKey = requireEnvKey('COINGECKO_API_KEY');
  const url = `${baseUrl}${pathWithQuery}`;
  const endpointLabel = `GET ${pathWithQuery}`;
  const startMs = Date.now();

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'x-cg-pro-api-key': apiKey,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const latencyMs = Math.max(0, Date.now() - startMs);
    const rawText = await response.text();

    if (!response.ok) {
      await safeRecordLedger(redis, {
        ts: Date.now(),
        source: 'coingecko',
        endpoint: endpointLabel,
        status: response.status,
        latencyMs,
        cacheStatus: 'MISS',
        error: sanitizeMessage(`HTTP ${response.status}: ${rawText.slice(0, 180)}`, apiKey),
      });
      return null;
    }

    const parsed = JSON.parse(rawText) as T;
    await safeRecordLedger(redis, {
      ts: Date.now(),
      source: 'coingecko',
      endpoint: endpointLabel,
      status: response.status,
      latencyMs,
      cacheStatus: 'MISS',
    });
    return parsed;
  } catch (err) {
    const latencyMs = Math.max(0, Date.now() - startMs);
    const msg = sanitizeMessage(err instanceof Error ? err.message : String(err), apiKey);
    await safeRecordLedger(redis, {
      ts: Date.now(),
      source: 'coingecko',
      endpoint: endpointLabel,
      status: 0,
      latencyMs,
      cacheStatus: 'MISS',
      error: msg.slice(0, 240),
    });
    return null;
  }
}

/**
 * Fetch and evaluate the CoinGecko On-Chain Spot Safety Gate + Smart-Money Flow
 * for a Solana SPL token, cached 6 hours in Redis at `cg:safety:{asset}`.
 *
 * Calls:
 * - `GET /onchain/networks/solana/tokens/{mint}/info`
 * - `GET /onchain/networks/solana/tokens/{mint}/top_holders?holders=20`
 * - `GET /onchain/networks/solana/tokens/{mint}/top_traders?traders=20&sort=realized_pnl_usd_desc`
 * - Optional `GET /onchain/wallets/{topTraderAddress}/pnl?networks=solana`
 */
export async function fetchCoinGeckoSpotSafety(
  asset: AssetSymbol,
  redis?: SpotSafetyRedisClient | null,
  options?: { forceRefresh?: boolean; skipWalletPnl?: boolean },
): Promise<SpotSafetySnapshot | null> {
  assertServerOnly();
  const cfg = getAssetConfig(asset);
  const cacheKey = cgSafetyKey(asset);

  if (!options?.forceRefresh && redis && typeof redis.get === 'function') {
    const cached = await getJson<SpotSafetySnapshot>(redis as RedisJsonClient, cacheKey).catch(
      () => null,
    );
    if (cached && cached.asset === asset && cached.solanaMint === cfg.solanaMint) {
      return cached;
    }
  }

  const mint = encodeURIComponent(cfg.solanaMint);
  const [infoRaw, holdersRaw, tradersRaw] = await Promise.all([
    fetchCgOnchainJson<RawTokenInfoResponse>(
      `/onchain/networks/solana/tokens/${mint}/info`,
      redis,
    ),
    fetchCgOnchainJson<RawTopHoldersResponse>(
      `/onchain/networks/solana/tokens/${mint}/top_holders?holders=20`,
      redis,
    ),
    fetchCgOnchainJson<RawTopTradersResponse>(
      `/onchain/networks/solana/tokens/${mint}/top_traders?traders=20&sort=realized_pnl_usd_desc`,
      redis,
    ),
  ]);

  if (!infoRaw && !holdersRaw && !tradersRaw) {
    return null;
  }

  const infoAttr = infoRaw?.data?.attributes;
  const gtScore = parseFinite(infoAttr?.gt_score);
  const detailsRaw = infoAttr?.gt_score_details;
  const gtScoreDetails = detailsRaw
    ? {
        pool: parseFinite(detailsRaw.pool),
        transaction: parseFinite(detailsRaw.transaction),
        creation: parseFinite(detailsRaw.creation),
        info: parseFinite(detailsRaw.info),
        holders: parseFinite(detailsRaw.holders),
      }
    : null;
  const gtVerified = typeof infoAttr?.gt_verified === 'boolean' ? infoAttr.gt_verified : null;
  const mintAuthorityActive = parseYesNoBool(infoAttr?.mint_authority);
  const freezeAuthorityActive = parseYesNoBool(infoAttr?.freeze_authority);
  const isHoneypot = parseYesNoBool(infoAttr?.is_honeypot);
  const holderCount = parseFinite(infoAttr?.holders?.count);
  const top10HolderPct = parseFinite(infoAttr?.holders?.distribution_percentage?.top_10);
  const developerHoldingPct = parseFinite(infoAttr?.developer_holding_percentage);

  // Compute Top 10 ex-LP Holder Concentration % from live `/top_holders?holders=20`
  const rawHolders = holdersRaw?.data?.attributes?.holders ?? [];
  let top10ExLpHolderPct: number | null = null;
  if (Array.isArray(rawHolders) && rawHolders.length > 0) {
    const nonLpHolders = rawHolders.filter((h) => !isLiquidityPoolLabel(h.label)).slice(0, 10);
    if (nonLpHolders.length > 0) {
      let sum = 0;
      let validCount = 0;
      for (const h of nonLpHolders) {
        const pct = parseFinite(h.percentage);
        if (pct !== null && pct >= 0) {
          sum += pct;
          validCount += 1;
        }
      }
      if (validCount > 0) {
        top10ExLpHolderPct = Number(Math.min(100, sum).toFixed(2));
      }
    }
  }

  // Evaluate smart-money flow across top 20 profitable Solana wallets
  const rawTraders = tradersRaw?.data?.attributes?.traders ?? [];
  const parsedTraders: TopTraderFlowInput[] = [];
  for (const t of rawTraders) {
    if (!t || typeof t !== 'object' || typeof t.address !== 'string') {
      continue;
    }
    parsedTraders.push({
      address: t.address,
      realizedPnlUsd: parseFinite(t.realized_pnl_usd),
      unrealizedPnlUsd: parseFinite(t.unrealized_pnl_usd),
      tokenBalance: parseFinite(t.token_balance),
      totalBuyCount: parseFinite(t.total_buy_count),
      totalSellCount: parseFinite(t.total_sell_count),
      totalBuyUsd: parseFinite(t.total_buy_usd),
      totalSellUsd: parseFinite(t.total_sell_usd),
    });
  }

  const smartFlow = classifySmartMoneyFlow(parsedTraders);

  // Optional live cross-check of the #1 realized-PnL wallet via CoinGecko Wallet PnL API
  let topWalletVerifiedPnlUsd: number | null = null;
  if (!options?.skipWalletPnl && smartFlow.topWalletAddress) {
    const walletPnlRaw = await fetchCgOnchainJson<RawWalletPnlResponse>(
      `/onchain/wallets/${encodeURIComponent(smartFlow.topWalletAddress)}/pnl?networks=solana`,
      redis,
    );
    const totalRealized = parseFinite(walletPnlRaw?.data?.attributes?.total_realized_pnl_usd);
    if (totalRealized !== null) {
      topWalletVerifiedPnlUsd = totalRealized;
    }
  }

  const gate = evaluateSpotSafetyGate({
    asset,
    gtScore,
    mintAuthorityActive,
    freezeAuthorityActive,
    isHoneypot,
    top10ExLpHolderPct,
  });

  const snapshot: SpotSafetySnapshot = {
    asset,
    solanaMint: cfg.solanaMint,
    fetchedAt: Date.now(),
    gtScore,
    gtScoreDetails,
    gtVerified,
    mintAuthorityActive,
    freezeAuthorityActive,
    isHoneypot,
    holderCount,
    top10HolderPct,
    top10ExLpHolderPct,
    developerHoldingPct,
    smartMoney: {
      signal: smartFlow.signal,
      tradersAnalyzed: smartFlow.tradersAnalyzed,
      netHoldingCount: smartFlow.netHoldingCount,
      exitingCount: smartFlow.exitingCount,
      totalRealizedPnlUsd: smartFlow.totalRealizedPnlUsd,
      totalUnrealizedPnlUsd: smartFlow.totalUnrealizedPnlUsd,
      topWalletAddress: smartFlow.topWalletAddress,
      topWalletVerifiedPnlUsd,
      summary: smartFlow.summary,
    },
    riskReasons: gate.riskReasons,
    passed: gate.passed,
    computedBy: gate.computedBy,
    disclaimer: gate.disclaimer,
  };

  if (redis && typeof redis.set === 'function') {
    await setJson(redis as RedisJsonClient, cacheKey, snapshot, REDIS_TTLS_SEC.CG_SAFETY).catch(
      () => undefined,
    );
  }

  return snapshot;
}
