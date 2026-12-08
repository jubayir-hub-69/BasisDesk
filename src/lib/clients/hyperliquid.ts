import {
  getAssetByHyperliquidCoin,
  getAssetConfig,
} from '@/lib/assets';
import { getServerEnv } from '@/lib/env';
import {
  BPS_PER_UNIT,
  estimateOrderBookDepthAndImpact,
  normalizeFundingRate,
  parseHyperliquidMarginTables,
  resolveHyperliquidAssetMarginTiers,
  type OrderBookLevel,
  type RawHyperliquidMarginTableTuple,
} from '@/lib/math';
import { recordApiCall, type RedisLedgerClient } from '@/lib/redis';
import {
  ALL_TRACKED_ASSETS,
  STANDARD_SIZES_USD,
  type ApiLedgerEntry,
  type AssetSymbol,
  type FundingSnapshotRow,
  type MarginTier,
  type NormalizedFunding,
  type StandardSizeUsd,
  type VenueId,
} from '@/lib/types';

const REQUEST_TIMEOUT_MS = 15_000;
const FUNDING_HISTORY_PAGE_SIZE = 500;
const FUNDING_HISTORY_MAX_PAGES = 100;

const PREDICTED_VENUE_MAP: Readonly<Record<string, VenueId>> = {
  HlPerp: 'hyperliquid',
  BinPerp: 'binance',
  BybitPerp: 'bybit',
};

interface RawHlUniverseEntry {
  name: string;
  szDecimals: number;
  maxLeverage: number;
  marginTableId?: number;
  onlyIsolated?: boolean;
  isDelisted?: boolean;
}

interface RawHlMeta {
  universe: RawHlUniverseEntry[];
  marginTables?: RawHyperliquidMarginTableTuple[];
}

interface RawHlAssetCtx {
  funding: string;
  openInterest: string;
  prevDayPx?: string;
  dayNtlVlm: string;
  premium?: string | null;
  oraclePx: string;
  markPx: string;
  midPx?: string | null;
}

interface RawHlPredictedVenueEntry {
  fundingRate: string;
  nextFundingTime?: number;
  fundingIntervalHours?: number;
}

type RawHlPredictedFundingRow = [
  coin: string,
  venues: Array<[venueCode: string, entry: RawHlPredictedVenueEntry | null]>,
];

interface RawHlFundingHistoryItem {
  coin: string;
  fundingRate: string;
  premium?: string;
  time: number;
}

interface RawHlL2Level {
  px: string;
  sz: string;
  n?: number;
}

interface RawHlL2BookResponse {
  coin: string;
  time: number;
  levels: [RawHlL2Level[], RawHlL2Level[]];
}

export interface HyperliquidAssetMeta {
  asset: AssetSymbol;
  coin: string;
  universeIndex: number;
  szDecimals: number;
  maxLeverage: number;
  marginTableId: number | null;
  priceScale: number;
  marginTiers: MarginTier[];
}

export interface HyperliquidAssetCtxSnapshot {
  asset: AssetSymbol;
  coin: string;
  priceScale: number;
  /** Per-1-spot-token USD mark price (already divided by hyperliquidPriceScale). */
  markPrice: number;
  /** Per-1-spot-token USD oracle price (already divided by hyperliquidPriceScale). */
  oraclePrice: number;
  /** Per-1-spot-token USD mid price, if provided by Hyperliquid. */
  midPrice: number | null;
  /** Raw unscaled Hyperliquid perp contract markPx. */
  rawMarkPrice: number;
  /** Raw unscaled Hyperliquid perp contract oraclePx. */
  rawOraclePrice: number;
  /** Live 1-hour Hyperliquid funding rate (decimal fraction per hour). */
  fundingHourlyRate: number;
  /** Open interest denominated in Hyperliquid perp contracts. */
  openInterestContracts: number;
  /** Open interest in USD (`openInterestContracts * rawMarkPrice`). */
  openInterestUsd: number;
  /** 24-hour notional volume in USD. */
  dayNotionalVolumeUsd: number;
  /** Current funding premium, if provided. */
  premium: number | null;
  /** Applicable maintenance margin tiers resolved from `meta.marginTables` or flat fallback. */
  marginTiers: MarginTier[];
}

export interface HyperliquidMetaAndAssetCtxsResult {
  fetchedAt: number;
  meta: Partial<Record<AssetSymbol, HyperliquidAssetMeta>>;
  assetCtxs: Partial<Record<AssetSymbol, HyperliquidAssetCtxSnapshot>>;
  /** JSON-serializable lookup table of parsed tiered margin tables by `tableId`. */
  marginTables: Record<number, MarginTier[]>;
}

export interface HyperliquidPredictedVenueFunding extends NormalizedFunding {
  nextFundingTime: number | null;
}

export interface HyperliquidPredictedFundingsResult {
  fetchedAt: number;
  byAsset: Partial<
    Record<AssetSymbol, Partial<Record<VenueId, HyperliquidPredictedVenueFunding>>>
  >;
}

export interface HyperliquidL2BookSnapshot {
  asset: AssetSymbol;
  coin: string;
  priceScale: number;
  bookTime: number;
  fetchedAt: number;
  /** Rescaled bids (`price = rawPx / scale`, `size = rawSz * scale`), sorted highest-to-lowest. */
  bids: OrderBookLevel[];
  /** Rescaled asks (`price = rawPx / scale`, `size = rawSz * scale`), sorted lowest-to-highest. */
  asks: OrderBookLevel[];
  bestBid: number | null;
  bestAsk: number | null;
  midPrice: number | null;
  spreadBps: number | null;
  /** Average one-way slippage as decimal fraction (`s_perp`) per standard notional, or `null` if depth is insufficient. */
  slippageRateBySize: Record<StandardSizeUsd, number | null>;
  /** Average one-way slippage in basis points per standard notional, or `null` if depth is insufficient. */
  slippageBpsBySize: Record<StandardSizeUsd, number | null>;
  /** True when the live L2 book lacked cumulative USD depth to fill that notional size. */
  insufficientDepthBySize: Record<StandardSizeUsd, boolean>;
  /** Conservative upward one-way slippage floor (decimal fraction) when depth is insufficient. */
  conservativeSlippageRateBySize: Record<StandardSizeUsd, number | null>;
  /** Minimum cumulative USD depth across bids and asks in the 20-level L2 book. */
  availableDepthUsd: number;
}

function formatError(err: unknown): string {
  if (err instanceof Error) {
    return `${err.name}: ${err.message}`;
  }
  return String(err);
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

async function safeRecordLedger(
  redis: RedisLedgerClient | null | undefined,
  entry: ApiLedgerEntry,
): Promise<void> {
  if (!redis) {
    return;
  }
  try {
    await recordApiCall(redis, entry);
  } catch {
    // Non-fatal: Redis ledger failure must never break upstream market data ingestion.
  }
}

async function postHyperliquidInfo<T>(
  payload: Record<string, unknown>,
  endpointLabel: string,
  redis?: RedisLedgerClient | null,
): Promise<T> {
  const url = getServerEnv().HYPERLIQUID_API_URL;
  const startMs = Date.now();
  let status = 0;
  let ledgerRecorded = false;

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    status = response.status;
    const rawText = await response.text();
    const latencyMs = Math.max(0, Date.now() - startMs);

    if (!response.ok) {
      const snippet = rawText.slice(0, 240);
      const errMsg = `Hyperliquid HTTP ${status} on ${endpointLabel}: ${snippet}`;
      ledgerRecorded = true;
      await safeRecordLedger(redis, {
        ts: Date.now(),
        source: 'hyperliquid',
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
      const errMsg = `Hyperliquid invalid JSON on ${endpointLabel}: ${formatError(parseErr)}`;
      ledgerRecorded = true;
      await safeRecordLedger(redis, {
        ts: Date.now(),
        source: 'hyperliquid',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus: 'MISS',
        error: errMsg,
      });
      throw new Error(errMsg);
    }

    ledgerRecorded = true;
    await safeRecordLedger(redis, {
      ts: Date.now(),
      source: 'hyperliquid',
      endpoint: endpointLabel,
      status,
      latencyMs,
      cacheStatus: 'MISS',
    });

    return parsed as T;
  } catch (err) {
    if (!ledgerRecorded) {
      const latencyMs = Math.max(0, Date.now() - startMs);
      await safeRecordLedger(redis, {
        ts: Date.now(),
        source: 'hyperliquid',
        endpoint: endpointLabel,
        status,
        latencyMs,
        cacheStatus: 'MISS',
        error: formatError(err).slice(0, 300),
      });
    }
    throw err;
  }
}

/**
 * Fetch Hyperliquid `metaAndAssetCtxs` for all canonical BasisDesk assets (`SOL`, `JUP`, `kBONK`, `WIF`).
 *
 * - Resolves maintenance margin tiers via `parseHyperliquidMarginTables` + `resolveHyperliquidAssetMarginTiers`
 *   (automatically handling flat-leverage fallback for WIF where `marginTableId: 5` is omitted from `meta.marginTables`).
 * - Rescales `kBONK` `markPx`, `oraclePx`, and `midPx` by `1 / 1000` so every USD price is per 1 unit of spot token.
 * - Computes USD open interest using exact perp contract notional (`openInterestContracts * rawMarkPx`).
 */
export async function fetchHyperliquidMetaAndAssetCtxs(
  redis?: RedisLedgerClient | null,
): Promise<HyperliquidMetaAndAssetCtxsResult> {
  const data = await postHyperliquidInfo<unknown>(
    { type: 'metaAndAssetCtxs' },
    'POST /info?type=metaAndAssetCtxs',
    redis,
  );

  if (!Array.isArray(data) || data.length < 2) {
    throw new Error('Hyperliquid metaAndAssetCtxs response was not a [meta, assetCtxs] tuple');
  }

  const rawMeta = data[0] as RawHlMeta;
  const rawAssetCtxs = data[1] as RawHlAssetCtx[];

  if (!rawMeta || !Array.isArray(rawMeta.universe) || !Array.isArray(rawAssetCtxs)) {
    throw new Error('Hyperliquid metaAndAssetCtxs payload is missing universe or assetCtxs arrays');
  }

  const marginTablesMap = parseHyperliquidMarginTables(
    Array.isArray(rawMeta.marginTables) ? rawMeta.marginTables : [],
  );
  const marginTablesRecord: Record<number, MarginTier[]> = {};
  for (const [tableId, tiers] of marginTablesMap.entries()) {
    marginTablesRecord[tableId] = tiers;
  }

  const metaByAsset: Partial<Record<AssetSymbol, HyperliquidAssetMeta>> = {};
  const ctxByAsset: Partial<Record<AssetSymbol, HyperliquidAssetCtxSnapshot>> = {};
  const fetchedAt = Date.now();

  for (const symbol of ALL_TRACKED_ASSETS) {
    const cfg = getAssetConfig(symbol);
    const universeIndex = rawMeta.universe.findIndex(
      (entry) => entry && entry.name === cfg.hyperliquidCoin && !entry.isDelisted,
    );

    if (universeIndex < 0) {
      continue;
    }

    const universeEntry = rawMeta.universe[universeIndex];
    const ctx = rawAssetCtxs[universeIndex];
    if (!universeEntry || !ctx) {
      continue;
    }

    const marginTiers = resolveHyperliquidAssetMarginTiers({
      marginTableId:
        typeof universeEntry.marginTableId === 'number' ? universeEntry.marginTableId : null,
      maxLeverage: universeEntry.maxLeverage,
      marginTables: marginTablesMap,
    });

    metaByAsset[symbol] = {
      asset: symbol,
      coin: universeEntry.name,
      universeIndex,
      szDecimals: universeEntry.szDecimals,
      maxLeverage: universeEntry.maxLeverage,
      marginTableId:
        typeof universeEntry.marginTableId === 'number' ? universeEntry.marginTableId : null,
      priceScale: cfg.hyperliquidPriceScale,
      marginTiers,
    };

    const rawMarkPrice = parseFiniteNumber(ctx.markPx);
    const rawOraclePrice = parseFiniteNumber(ctx.oraclePx);
    const rawMidPrice = parseFiniteNumber(ctx.midPx);
    const fundingHourlyRate = parseFiniteNumber(ctx.funding);
    const openInterestContracts = parseFiniteNumber(ctx.openInterest);
    const dayNotionalVolumeUsd = parseFiniteNumber(ctx.dayNtlVlm);
    const premium = parseFiniteNumber(ctx.premium);

    if (
      rawMarkPrice === null ||
      rawMarkPrice <= 0 ||
      rawOraclePrice === null ||
      rawOraclePrice <= 0 ||
      fundingHourlyRate === null ||
      openInterestContracts === null ||
      openInterestContracts < 0 ||
      dayNotionalVolumeUsd === null ||
      dayNotionalVolumeUsd < 0
    ) {
      continue;
    }

    const scale = cfg.hyperliquidPriceScale;
    const markPrice = rawMarkPrice / scale;
    const oraclePrice = rawOraclePrice / scale;
    const midPrice = rawMidPrice !== null && rawMidPrice > 0 ? rawMidPrice / scale : null;
    // Hyperliquid `openInterest` is denominated in perp contracts (e.g., kBONK contracts),
    // and `rawMarkPrice` is USD per 1 perp contract, so `openInterestContracts * rawMarkPrice` is exact USD OI.
    const openInterestUsd = openInterestContracts * rawMarkPrice;

    ctxByAsset[symbol] = {
      asset: symbol,
      coin: universeEntry.name,
      priceScale: scale,
      markPrice,
      oraclePrice,
      midPrice,
      rawMarkPrice,
      rawOraclePrice,
      fundingHourlyRate,
      openInterestContracts,
      openInterestUsd,
      dayNotionalVolumeUsd,
      premium,
      marginTiers,
    };
  }

  return {
    fetchedAt,
    meta: metaByAsset,
    assetCtxs: ctxByAsset,
    marginTables: marginTablesRecord,
  };
}

/**
 * Fetch cross-venue predicted funding rates (`HlPerp`, `BinPerp`, `BybitPerp`) from Hyperliquid.
 *
 * Dynamically reads `fundingIntervalHours` from every venue entry (e.g. 1h on Hyperliquid,
 * 4h on Binance/Bybit for JUP/kBONK/WIF, 8h on SOL) and normalizes via `normalizeFundingRate`.
 * Never hardcodes 8h.
 */
export async function fetchHyperliquidPredictedFundings(
  redis?: RedisLedgerClient | null,
): Promise<HyperliquidPredictedFundingsResult> {
  const data = await postHyperliquidInfo<unknown>(
    { type: 'predictedFundings' },
    'POST /info?type=predictedFundings',
    redis,
  );

  if (!Array.isArray(data)) {
    throw new Error('Hyperliquid predictedFundings response was not an array');
  }

  const fetchedAt = Date.now();
  const byAsset: Partial<
    Record<AssetSymbol, Partial<Record<VenueId, HyperliquidPredictedVenueFunding>>>
  > = {};

  for (const row of data as RawHlPredictedFundingRow[]) {
    if (!Array.isArray(row) || row.length < 2) {
      continue;
    }

    const [coin, venues] = row;
    if (typeof coin !== 'string' || !Array.isArray(venues)) {
      continue;
    }

    const assetCfg = getAssetByHyperliquidCoin(coin);
    if (!assetCfg) {
      continue;
    }

    const assetVenues: Partial<Record<VenueId, HyperliquidPredictedVenueFunding>> =
      byAsset[assetCfg.symbol] ?? {};

    for (const venueTuple of venues) {
      if (!Array.isArray(venueTuple) || venueTuple.length < 2) {
        continue;
      }

      const [venueCode, entry] = venueTuple;
      const venueId = PREDICTED_VENUE_MAP[venueCode];
      if (!venueId || !entry || typeof entry !== 'object') {
        continue;
      }

      const rawRatePerPeriod = parseFiniteNumber(entry.fundingRate);
      const intervalHours = parseFiniteNumber(entry.fundingIntervalHours);
      if (rawRatePerPeriod === null || intervalHours === null || intervalHours <= 0) {
        // Never fall back to hardcoded 8h when live `fundingIntervalHours` is missing or invalid.
        continue;
      }

      const normalized = normalizeFundingRate({
        venue: venueId,
        rawRatePerPeriod,
        intervalHours,
        ts: fetchedAt,
      });

      const rawNextFundingTime = parseFiniteNumber(entry.nextFundingTime);
      // Hyperliquid returns the prior hour boundary for HlPerp; normalize past timestamps
      // forward to the next upcoming UTC settlement hour boundary.
      const nextFundingTime =
        rawNextFundingTime !== null &&
        venueId === 'hyperliquid' &&
        rawNextFundingTime <= fetchedAt
          ? Math.ceil((fetchedAt + 1) / 3_600_000) * 3_600_000
          : rawNextFundingTime;
      assetVenues[venueId] = {
        ...normalized,
        nextFundingTime,
      };
    }

    byAsset[assetCfg.symbol] = assetVenues;
  }

  return {
    fetchedAt,
    byAsset,
  };
}

/**
 * Fetch settled hourly Hyperliquid funding history for `asset` across `[startTimeMs, endTimeMs]`.
 *
 * Automatically paginates in 500-row batches (30 days = ~720 hourly prints across 2 calls),
 * advancing `startTime = lastTs + 1`, deduplicating by `time`, and returning ascending rows.
 */
export async function fetchHyperliquidFundingHistory(
  asset: AssetSymbol,
  startTimeMs: number,
  endTimeMs: number = Date.now(),
  redis?: RedisLedgerClient | null,
): Promise<FundingSnapshotRow[]> {
  const cfg = getAssetConfig(asset);

  if (!Number.isFinite(startTimeMs) || startTimeMs < 0) {
    throw new RangeError(`startTimeMs must be a non-negative finite number, received ${startTimeMs}`);
  }
  if (!Number.isFinite(endTimeMs) || endTimeMs < 0) {
    throw new RangeError(`endTimeMs must be a non-negative finite number, received ${endTimeMs}`);
  }

  const windowStart = Math.floor(startTimeMs);
  const windowEnd = Math.floor(endTimeMs);
  if (windowStart > windowEnd) {
    return [];
  }

  const byTimestamp = new Map<number, FundingSnapshotRow>();
  let cursorStart = windowStart;

  for (let pageIndex = 0; pageIndex < FUNDING_HISTORY_MAX_PAGES; pageIndex += 1) {
    const endpointLabel = `POST /info?type=fundingHistory&coin=${cfg.hyperliquidCoin}`;
    const page = await postHyperliquidInfo<unknown>(
      {
        type: 'fundingHistory',
        coin: cfg.hyperliquidCoin,
        startTime: cursorStart,
        endTime: windowEnd,
      },
      endpointLabel,
      redis,
    );

    if (!Array.isArray(page)) {
      throw new Error(`Hyperliquid fundingHistory response for ${cfg.hyperliquidCoin} was not an array`);
    }

    if (page.length === 0) {
      break;
    }

    let maxPageTs = -Infinity;
    for (const item of page as RawHlFundingHistoryItem[]) {
      if (!item || typeof item !== 'object') {
        continue;
      }

      const ts = parseFiniteNumber(item.time);
      const rate = parseFiniteNumber(item.fundingRate);
      if (ts === null || rate === null) {
        continue;
      }

      if (ts > maxPageTs) {
        maxPageTs = ts;
      }

      if (ts < windowStart || ts > windowEnd) {
        continue;
      }

      byTimestamp.set(ts, {
        asset,
        venue: 'hyperliquid',
        ts,
        ratePerPeriod: rate,
        intervalHours: 1,
        hourlyRate: rate,
        openInterestUsd: null,
      });
    }

    if (page.length < FUNDING_HISTORY_PAGE_SIZE) {
      break;
    }

    if (!Number.isFinite(maxPageTs) || maxPageTs < cursorStart) {
      break;
    }

    cursorStart = Math.floor(maxPageTs) + 1;
    if (cursorStart > windowEnd) {
      break;
    }
  }

  return [...byTimestamp.values()].sort((a, b) => a.ts - b.ts);
}

/**
 * Fetch live Hyperliquid L2 order book for `asset`, rescaling `kBONK` prices by `1 / scale`
 * and sizes by `* scale` so `price * size` is exact USD notional depth, and compute
 * average one-way slippage across `$1,000`, `$10,000`, and `$50,000`.
 */
export async function fetchHyperliquidL2Book(
  asset: AssetSymbol,
  redis?: RedisLedgerClient | null,
): Promise<HyperliquidL2BookSnapshot> {
  const cfg = getAssetConfig(asset);
  const endpointLabel = `POST /info?type=l2Book&coin=${cfg.hyperliquidCoin}`;
  const rawBook = await postHyperliquidInfo<unknown>(
    {
      type: 'l2Book',
      coin: cfg.hyperliquidCoin,
    },
    endpointLabel,
    redis,
  );

  if (
    !rawBook ||
    typeof rawBook !== 'object' ||
    !Array.isArray((rawBook as RawHlL2BookResponse).levels) ||
    (rawBook as RawHlL2BookResponse).levels.length < 2
  ) {
    throw new Error(`Hyperliquid l2Book response for ${cfg.hyperliquidCoin} is missing levels`);
  }

  const book = rawBook as RawHlL2BookResponse;
  const rawBids = Array.isArray(book.levels[0]) ? book.levels[0] : [];
  const rawAsks = Array.isArray(book.levels[1]) ? book.levels[1] : [];
  const scale = cfg.hyperliquidPriceScale;

  const parseLevels = (rawLevels: RawHlL2Level[]): OrderBookLevel[] => {
    const parsed: OrderBookLevel[] = [];
    for (const lvl of rawLevels) {
      if (!lvl || typeof lvl !== 'object') {
        continue;
      }
      const rawPx = parseFiniteNumber(lvl.px);
      const rawSz = parseFiniteNumber(lvl.sz);
      if (rawPx === null || rawSz === null || rawPx <= 0 || rawSz <= 0) {
        continue;
      }
      parsed.push({
        price: rawPx / scale,
        size: rawSz * scale,
      });
    }
    return parsed;
  };

  const bids = parseLevels(rawBids).sort((a, b) => b.price - a.price);
  const asks = parseLevels(rawAsks).sort((a, b) => a.price - b.price);

  const bestBid = bids.length > 0 ? bids[0]!.price : null;
  const bestAsk = asks.length > 0 ? asks[0]!.price : null;
  const midPrice =
    bestBid !== null && bestAsk !== null && bestBid > 0 && bestAsk > 0
      ? (bestBid + bestAsk) / 2
      : null;
  const spreadBps =
    midPrice !== null && bestBid !== null && bestAsk !== null
      ? ((bestAsk - bestBid) / midPrice) * BPS_PER_UNIT
      : null;

  const slippageRateBySize = {} as Record<StandardSizeUsd, number | null>;
  const slippageBpsBySize = {} as Record<StandardSizeUsd, number | null>;
  const insufficientDepthBySize = {} as Record<StandardSizeUsd, boolean>;
  const conservativeSlippageRateBySize = {} as Record<StandardSizeUsd, number | null>;

  let availableDepthUsd = 0;
  let maxFilledSlippageRate = 0;

  for (const sizeUsd of STANDARD_SIZES_USD) {
    if (midPrice === null) {
      slippageRateBySize[sizeUsd] = null;
      slippageBpsBySize[sizeUsd] = null;
      insufficientDepthBySize[sizeUsd] = true;
      conservativeSlippageRateBySize[sizeUsd] = null;
      continue;
    }

    const bidImpact = estimateOrderBookDepthAndImpact(bids, sizeUsd, midPrice);
    const askImpact = estimateOrderBookDepthAndImpact(asks, sizeUsd, midPrice);
    availableDepthUsd = Math.min(bidImpact.availableDepthUsd, askImpact.availableDepthUsd);

    if (bidImpact.slippageBps !== null && askImpact.slippageBps !== null) {
      const avgBps = (bidImpact.slippageBps + askImpact.slippageBps) / 2;
      const rate = avgBps / BPS_PER_UNIT;
      slippageRateBySize[sizeUsd] = rate;
      slippageBpsBySize[sizeUsd] = avgBps;
      insufficientDepthBySize[sizeUsd] = false;
      conservativeSlippageRateBySize[sizeUsd] = rate;
      if (rate > maxFilledSlippageRate) {
        maxFilledSlippageRate = rate;
      }
    } else {
      // L2 book exists but lacks cumulative depth to fill `sizeUsd`:
      // bound slippage conservatively upward (>= smaller filled tiers and worst-level impact).
      const worstBidBps = bidImpact.slippageBps ?? bidImpact.worstLevelSlippageBps ?? 0;
      const worstAskBps = askImpact.slippageBps ?? askImpact.worstLevelSlippageBps ?? 0;
      const worstAvgRate = (worstBidBps + worstAskBps) / 2 / BPS_PER_UNIT;
      const conservativeRate = Math.max(maxFilledSlippageRate, worstAvgRate);
      slippageRateBySize[sizeUsd] = null;
      slippageBpsBySize[sizeUsd] = null;
      insufficientDepthBySize[sizeUsd] = true;
      conservativeSlippageRateBySize[sizeUsd] = conservativeRate > 0 ? conservativeRate : null;
    }
  }

  const fetchedAt = Date.now();
  const bookTime = parseFiniteNumber(book.time) ?? fetchedAt;

  return {
    asset,
    coin: cfg.hyperliquidCoin,
    priceScale: scale,
    bookTime,
    fetchedAt,
    bids,
    asks,
    bestBid,
    bestAsk,
    midPrice,
    spreadBps,
    slippageRateBySize,
    slippageBpsBySize,
    insufficientDepthBySize,
    conservativeSlippageRateBySize,
    availableDepthUsd,
  };
}
