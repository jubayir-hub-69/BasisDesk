export type AssetSymbol = 'SOL' | 'JUP' | 'BONK' | 'WIF';

export type StandardSizeUsd = 1000 | 10000 | 50000;

export type LeverageTier = 2 | 3 | 5;

export type TradeSide = 'buy' | 'sell';

export type VenueId = 'hyperliquid' | 'binance' | 'bybit';

export type VerdictLabel =
  | 'VIABLE CARRY'
  | 'HIGH FRICTION'
  | 'SQUEEZE DANGER'
  | 'NO CARRY';

export const ASSETS: readonly AssetSymbol[] = ['SOL', 'JUP', 'BONK', 'WIF'];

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
  solanaMint: string;
  decimals: number;
  hyperliquidCoin: string;
  hyperliquidPriceScale: number;
  coingeckoId: string;
  coingeckoUnderlyingId: string;
  coingeckoHyperliquidSymbol: string;
  coingeckoBinanceSymbol: string;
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
  perpSlippageSource?: 'orderbook' | 'assumption_2bps';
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
  perpSlippageSourceBySize?: Partial<Record<StandardSizeUsd, 'orderbook' | 'assumption_2bps'>>;
  perpSlippageSource?: 'orderbook' | 'assumption_2bps';
  hyperliquidCoin?: string;
  hyperliquidPriceScale?: number;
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
}
