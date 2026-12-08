import type { AssetSymbol, SmartMoneySignal } from '@/lib/types';

export const SPOT_SAFETY_MIN_GT_SCORE = 60;
export const SPOT_SAFETY_MAX_TOP10_EX_LP_PCT = 60;

export const BASISDESK_SAFETY_DISCLAIMER =
  'Spot safety gates and smart-money signals are computed exclusively by BasisDesk from CoinGecko on-chain data, not by CoinGecko, and are for informational purposes only — not financial advice.';

/**
 * Canonical native-wrapper SPL tokens excluded from the mint/freeze authority gate.
 * Wrapped SOL (`So11111111111111111111111111111111111111112`) is Solana's native SOL wrapper.
 */
const CANONICAL_WRAPPED_EXCEPTIONS = new Set<AssetSymbol>(['SOL']);

export interface SpotSafetyGateInput {
  asset: AssetSymbol;
  gtScore: number | null;
  mintAuthorityActive: boolean | null;
  freezeAuthorityActive: boolean | null;
  isHoneypot: boolean | null;
  top10ExLpHolderPct: number | null;
  minGtScore?: number;
  maxTop10ExLpPct?: number;
}

export interface SpotSafetyGateResult {
  passed: boolean;
  riskReasons: string[];
  computedBy: 'BasisDesk';
  disclaimer: string;
}

export interface TopTraderFlowInput {
  address: string;
  realizedPnlUsd: number | null;
  unrealizedPnlUsd: number | null;
  tokenBalance: number | null;
  totalBuyCount: number | null;
  totalSellCount: number | null;
  totalBuyUsd: number | null;
  totalSellUsd: number | null;
}

export interface SmartMoneyFlowResult {
  signal: SmartMoneySignal;
  tradersAnalyzed: number;
  netHoldingCount: number;
  exitingCount: number;
  totalRealizedPnlUsd: number;
  totalUnrealizedPnlUsd: number;
  topWalletAddress: string | null;
  summary: string;
}

/**
 * Deterministic BasisDesk Spot-Leg Safety Gate evaluated from CoinGecko on-chain data.
 * Flags hard risk reasons if a token has active mint/freeze authority (excluding canonical wSOL),
 * honeypot status, GT Score < 60, or Top-10 ex-LP holder concentration > 60%.
 */
export function evaluateSpotSafetyGate(input: SpotSafetyGateInput): SpotSafetyGateResult {
  const minGtScore = input.minGtScore ?? SPOT_SAFETY_MIN_GT_SCORE;
  const maxTop10ExLpPct = input.maxTop10ExLpPct ?? SPOT_SAFETY_MAX_TOP10_EX_LP_PCT;
  const isWrappedException = CANONICAL_WRAPPED_EXCEPTIONS.has(input.asset);

  const riskReasons: string[] = [];

  if (input.isHoneypot === true) {
    riskReasons.push('Honeypot flag detected on spot contract');
  }

  if (input.mintAuthorityActive === true && !isWrappedException) {
    riskReasons.push('Active SPL mint authority');
  }

  if (input.freezeAuthorityActive === true && !isWrappedException) {
    riskReasons.push('Active SPL freeze authority');
  }

  if (
    typeof input.gtScore === 'number' &&
    Number.isFinite(input.gtScore) &&
    input.gtScore < minGtScore
  ) {
    riskReasons.push(`GT Score ${input.gtScore.toFixed(1)} < ${minGtScore}`);
  }

  if (
    typeof input.top10ExLpHolderPct === 'number' &&
    Number.isFinite(input.top10ExLpHolderPct) &&
    input.top10ExLpHolderPct > maxTop10ExLpPct
  ) {
    riskReasons.push(
      `Top-10 ex-LP holders control ${input.top10ExLpHolderPct.toFixed(1)}% (> ${maxTop10ExLpPct}%)`,
    );
  }

  return {
    passed: riskReasons.length === 0,
    riskReasons,
    computedBy: 'BasisDesk',
    disclaimer: BASISDESK_SAFETY_DISCLAIMER,
  };
}

/**
 * Classify smart-money flow across CoinGecko's top profitable Solana wallets for a token
 * (`/onchain/networks/solana/tokens/{mint}/top_traders?traders=20&sort=realized_pnl_usd_desc`).
 */
export function classifySmartMoneyFlow(
  traders: ReadonlyArray<TopTraderFlowInput>,
): SmartMoneyFlowResult {
  if (traders.length === 0) {
    return {
      signal: 'insufficient_data',
      tradersAnalyzed: 0,
      netHoldingCount: 0,
      exitingCount: 0,
      totalRealizedPnlUsd: 0,
      totalUnrealizedPnlUsd: 0,
      topWalletAddress: null,
      summary: 'No top-trader flow records returned by CoinGecko for this mint.',
    };
  }

  let netHoldingCount = 0;
  let accumulatingCount = 0;
  let exitingCount = 0;
  let totalRealizedPnlUsd = 0;
  let totalUnrealizedPnlUsd = 0;
  let topWalletAddress: string | null = null;
  let bestRealized = -Infinity;

  for (const t of traders) {
    const realized =
      typeof t.realizedPnlUsd === 'number' && Number.isFinite(t.realizedPnlUsd)
        ? t.realizedPnlUsd
        : 0;
    const unrealized =
      typeof t.unrealizedPnlUsd === 'number' && Number.isFinite(t.unrealizedPnlUsd)
        ? t.unrealizedPnlUsd
        : 0;
    const balance =
      typeof t.tokenBalance === 'number' && Number.isFinite(t.tokenBalance) ? t.tokenBalance : 0;
    const buyUsd =
      typeof t.totalBuyUsd === 'number' && Number.isFinite(t.totalBuyUsd) ? t.totalBuyUsd : 0;
    const sellUsd =
      typeof t.totalSellUsd === 'number' && Number.isFinite(t.totalSellUsd) ? t.totalSellUsd : 0;

    totalRealizedPnlUsd += realized;
    totalUnrealizedPnlUsd += unrealized;

    if (t.address && realized > bestRealized) {
      bestRealized = realized;
      topWalletAddress = t.address;
    }

    if (balance > 0) {
      netHoldingCount += 1;
      if (buyUsd > sellUsd) {
        accumulatingCount += 1;
      }
    } else {
      exitingCount += 1;
    }
  }

  const n = traders.length;
  const holdingRatio = netHoldingCount / n;
  const accumulatingRatio = accumulatingCount / n;

  let signal: SmartMoneySignal;
  if (accumulatingRatio >= 0.45 && holdingRatio >= 0.55) {
    signal = 'accumulating';
  } else if (holdingRatio >= 0.4) {
    signal = 'holding';
  } else {
    signal = 'exiting';
  }

  const summary =
    signal === 'accumulating'
      ? `${netHoldingCount} of ${n} top realized-PnL wallets still hold spot (${accumulatingCount} net buyers).`
      : signal === 'holding'
        ? `${netHoldingCount} of ${n} top realized-PnL wallets retain spot exposure; ${exitingCount} exited.`
        : `${exitingCount} of ${n} top realized-PnL wallets have exited spot inventory (${netHoldingCount} still holding).`;

  return {
    signal,
    tradersAnalyzed: n,
    netHoldingCount,
    exitingCount,
    totalRealizedPnlUsd: totalRealizedPnlUsd === 0 ? 0 : totalRealizedPnlUsd,
    totalUnrealizedPnlUsd: totalUnrealizedPnlUsd === 0 ? 0 : totalUnrealizedPnlUsd,
    topWalletAddress,
    summary,
  };
}
