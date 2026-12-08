export type CoreAssetSymbol = 'SOL' | 'JUP' | 'BONK' | 'WIF';

export type DeepLongTailAssetSymbol =
  | 'PUMP'
  | 'FARTCOIN'
  | 'GRASS'
  | 'PYTH'
  | 'JTO'
  | 'MET';

export type ScannerOnlyAssetSymbol =
  | 'TRUMP'
  | 'PENGU'
  | 'RENDER'
  | 'MELANIA'
  | 'W'
  | 'GOAT'
  | 'GRIFFAIN'
  | 'POPCAT'
  | 'PNUT'
  | 'MOODENG'
  | 'ME'
  | 'BOME'
  | 'TNSR'
  | 'IO'
  | 'LAYER'
  | 'SPX'
  | 'BIO';

export type DeepAssetSymbol = CoreAssetSymbol | DeepLongTailAssetSymbol;

export type AssetSymbol = DeepAssetSymbol | ScannerOnlyAssetSymbol;

export type AssetTier = 'core' | 'deep_long_tail' | 'scanner_long_tail';

export type StandardSizeUsd = 1000 | 10000 | 50000;

export type LeverageTier = 2 | 3 | 5;

export type TradeSide = 'buy' | 'sell';

export type VenueId = 'hyperliquid' | 'binance' | 'bybit' | 'pacifica';

export type PerpSlippageSource =
  | 'orderbook'
  | 'insufficient_depth'
  | 'assumption_2bps';

export type VerdictLabel =
  | 'VIABLE CARRY'
  | 'CAUTION · FLIPPING'
  | 'LOW LIQUIDITY'
  | 'HIGH FRICTION'
  | 'SQUEEZE DANGER'
  | 'SPOT RISK GATE'
  | 'NO CARRY';

export const CORE_ASSETS: readonly CoreAssetSymbol[] = ['SOL', 'JUP', 'BONK', 'WIF'];

export const DEEP_LONG_TAIL_ASSETS: readonly DeepLongTailAssetSymbol[] = [
  'PUMP',
  'FARTCOIN',
  'GRASS',
  'PYTH',
  'JTO',
  'MET',
];

/** Tier-2 deep-quoted Carry Matrix universe (10 verified Solana SPL perps: 4 core + 6 long-tail). */
export const ASSETS: readonly DeepAssetSymbol[] = [
  ...CORE_ASSETS,
  ...DEEP_LONG_TAIL_ASSETS,
];

/** Tier-1 screened long-tail Solana perps (17 markets, 0 background Jupiter calls, on-demand detail quotes). */
export const SCANNER_ONLY_ASSETS: readonly ScannerOnlyAssetSymbol[] = [
  'TRUMP',
  'PENGU',
  'RENDER',
  'MELANIA',
  'W',
  'GOAT',
  'GRIFFAIN',
  'POPCAT',
  'PNUT',
  'MOODENG',
  'ME',
  'BOME',
  'TNSR',
  'IO',
  'LAYER',
  'SPX',
  'BIO',
];

/** Complete 27-asset Solana-ecosystem perp universe verified live on Hyperliquid + CoinGecko + Solana Mainnet. */
export const ALL_TRACKED_ASSETS: readonly AssetSymbol[] = [
  ...ASSETS,
  ...SCANNER_ONLY_ASSETS,
];

export const STANDARD_SIZES_USD: readonly StandardSizeUsd[] = [1000, 10000, 50000];

export const STANDARD_LEVERAGES: readonly LeverageTier[] = [2, 3, 5];

export interface MarginTier {
  lowerBoundUsd: number;
  maxLeverage: number;
  maintenanceMarginRate: number;
  maintenanceDeductionUsd?: number;
}

export interface AssetConfig {
  symbol: AssetSymbol;
  name: string;
  tier: AssetTier;
  solanaMint: string;
  decimals: number;
  hyperliquidCoin: string;
  hyperliquidPriceScale: number;
  coingeckoId: string;
  coingeckoUnderlyingId: string;
  coingeckoHyperliquidSymbol: string;
  coingeckoBinanceSymbol: string;
  coingeckoPacificaSymbol?: string;
}

export interface NormalizedFunding {
  venue: VenueId;
  rawRatePerPeriod: number;
  intervalHours: number;
  hourlyRate: number;
  dailyRate: number;
  apr: number;
  ts: number;
}

export interface FundingSnapshotRow {
  asset: AssetSymbol;
  venue: VenueId;
  ts: number;
  ratePerPeriod: number;
  intervalHours: number;
  hourlyRate: number;
  openInterestUsd: number | null;
}

export interface QuoteSnapshotRow {
  asset: AssetSymbol;
  sizeUsd: number;
  side: TradeSide;
  ts: number;
  inAmount: string;
  outAmount: string;
  feeBps: number | null;
  router: string | null;
  midPrice: number;
  costBps: number;
}

export interface PaperPositionRow {
  id: string;
  ownerId: string;
  asset: AssetSymbol;
  sizeUsd: number;
  leverage: number;
  openedAt: number;
  entrySpot: number;
  entryPerp: number;
  entryCostUsd: number;
  closedAt: number | null;
  exitSpot: number | null;
  exitPerp: number | null;
  exitCostUsd: number | null;
}

export interface PaperFundingRow {
  positionId: string;
  ts: number;
  hourlyRate: number;
  amountUsd: number;
}

export type ApiSource = 'coingecko' | 'hyperliquid' | 'jupiter' | 'solana_rpc';

export type CacheStatus = 'HIT' | 'MISS' | 'BYPASS' | 'STALE';

export interface ApiLedgerEntry {
  ts: number;
  source: ApiSource;
  endpoint: string;
  status: number;
  latencyMs: number;
  cacheStatus: CacheStatus;
  error?: string;
}

export interface MatrixVenueSnapshot {
  venue: VenueId;
  current: NormalizedFunding | null;
  trailing7dHourlyRate: number | null;
  trailing7dApr: number | null;
  trailing7dSampleCount: number;
  openInterestUsd: number | null;
  oiChange24hPct: number | null;
  fundingPercentile30d: number | null;
  markPrice: number | null;
  oraclePrice: number | null;
}

export interface MatrixQuotePairSnapshot {
  sizeUsd: StandardSizeUsd;
  buy: QuoteSnapshotRow | null;
  sell: QuoteSnapshotRow | null;
  roundTripCostBps: number | null;
  roundTripCostUsd: number | null;
  /** Non-negative single-leg buy cost in bps measured against Jupiter's own implied mid. */
  buyLegCostBps?: number | null;
  /** Non-negative single-leg sell cost in bps measured against Jupiter's own implied mid. */
  sellLegCostBps?: number | null;
  /** Jupiter implied spot mid `(effectiveBuyPrice + effectiveSellPrice) / 2`. */
  jupiterImpliedMid?: number | null;
  /** Informational signed divergence `(jupiterImpliedMid - cgMid) / cgMid * 10_000` in bps. */
  oracleDivergenceBps?: number | null;
  updatedAt: number | null;
}

export interface MatrixVerdictSnapshot {
  sizeUsd: StandardSizeUsd;
  leverage: LeverageTier;
  label: VerdictLabel;
  ruleFired: string;
  breakevenDays: number | null;
  net30dUsd: number | null;
  annualizedRoc: number | null;
  dailyFundingUsd: number | null;
  totalFrictionUsd: number | null;
  liquidationRisePct: number | null;
  capitalRequiredUsd?: number | null;
  return30d?: number | null;
  spotCostUsd?: number | null;
  perpFeeUsd?: number | null;
  perpSlippageUsd?: number | null;
  perpSlippageSource?: PerpSlippageSource;
  currentFundingApr?: number | null;
  trailing7dFundingApr?: number | null;
  computedBy: 'BasisDesk';
  disclaimer: string;
}

export interface MatrixAssetSnapshot {
  symbol: AssetSymbol;
  spotMidPrice: number | null;
  perpMarkPrice: number | null;
  perpOraclePrice: number | null;
  basisBps: number | null;
  openInterestUsd: number | null;
  oiChange1hPct?: number | null;
  oiChange24hPct: number | null;
  fundingPercentile30d: number | null;
  marginTiers: MarginTier[];
  perpSlippageBpsBySize?: Partial<Record<StandardSizeUsd, number>>;
  perpSlippageSourceBySize?: Partial<Record<StandardSizeUsd, PerpSlippageSource>>;
  perpSlippageSource?: PerpSlippageSource;
  /** Minimum cumulative USD depth across Hyperliquid L2 bids and asks (20 levels). */
  perpBookDepthUsd?: number | null;
  hyperliquidCoin?: string;
  hyperliquidPriceScale?: number;
  updatedAt: number;
}

export type SmartMoneySignal = 'accumulating' | 'holding' | 'exiting' | 'insufficient_data';

export interface SpotSafetySnapshot {
  asset: AssetSymbol;
  solanaMint: string;
  fetchedAt: number;
  gtScore: number | null;
  gtScoreDetails: {
    pool: number | null;
    transaction: number | null;
    creation: number | null;
    info: number | null;
    holders: number | null;
  } | null;
  gtVerified: boolean | null;
  mintAuthorityActive: boolean | null;
  freezeAuthorityActive: boolean | null;
  isHoneypot: boolean | null;
  holderCount: number | null;
  top10HolderPct: number | null;
  top10ExLpHolderPct: number | null;
  developerHoldingPct: number | null;
  smartMoney: {
    signal: SmartMoneySignal;
    tradersAnalyzed: number;
    netHoldingCount: number;
    exitingCount: number;
    totalRealizedPnlUsd: number;
    totalUnrealizedPnlUsd: number;
    topWalletAddress: string | null;
    topWalletVerifiedPnlUsd: number | null;
    summary: string;
  };
  riskReasons: string[];
  passed: boolean;
  computedBy: 'BasisDesk';
  disclaimer: string;
}

export interface LongTailScannerEntry {
  symbol: AssetSymbol;
  name: string;
  tier: AssetTier;
  solanaMint: string;
  hyperliquidCoin: string;
  hyperliquidPriceScale: number;
  spotMidPrice: number | null;
  perpMarkPrice: number | null;
  basisBps: number | null;
  liveFundingApr: number | null;
  trailing7dFundingApr: number | null;
  openInterestUsd: number | null;
  dayNotionalVolumeUsd: number | null;
  oiChange24hPct: number | null;
  marketCapUsd: number | null;
  priceChange24hPct: number | null;
  hasDeepQuotes: boolean;
  verdictLabel: VerdictLabel | null;
  gtScore: number | null;
  spotRiskFlagged: boolean;
}

export interface CoinGeckoWsTelemetry {
  connected: boolean;
  mode: 'websocket' | 'rest_fallback';
  subscribedTokens: number;
  ticksReceived: number;
  lastTickAt: number | null;
  lastConnectedAt: number | null;
  reconnectCount: number;
  creditsEstimated: number;
  updatedAt: number;
}

export interface MatrixSnapshotPayload {
  updatedAt: number;
  stale: boolean;
  dataSource?: 'redis' | 'turso_fallback';
  sourceTimestamps?: {
    coingecko: number | null;
    hyperliquid: number | null;
    jupiter: number | null;
    percentile: number | null;
  };
  assets: Partial<Record<AssetSymbol, MatrixAssetSnapshot>>;
  quotes: Partial<
    Record<AssetSymbol, Partial<Record<StandardSizeUsd, MatrixQuotePairSnapshot>>>
  >;
  venues: Partial<Record<AssetSymbol, Partial<Record<VenueId, MatrixVenueSnapshot>>>>;
  verdicts: Partial<
    Record<
      AssetSymbol,
      Partial<Record<StandardSizeUsd, Partial<Record<LeverageTier, MatrixVerdictSnapshot>>>>
    >
  >;
  /** Full 27-asset Tier-1 + Tier-2 Solana-ecosystem perp scanner snapshot. */
  longTailScanner?: LongTailScannerEntry[];
  /** Cached CoinGecko on-chain spot safety gate snapshots keyed by asset. */
  spotSafetyByAsset?: Partial<Record<AssetSymbol, SpotSafetySnapshot>>;
}
