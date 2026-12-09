import crypto from 'node:crypto';
import { z } from 'zod';
import { fetchHyperliquidFundingHistory } from '@/lib/clients/hyperliquid';
import {
  closePaperPosition,
  createPaperPosition,
  getDbClient,
  getPaperFundingForPosition,
  getPaperPosition,
  insertDecisionLog,
  insertPaperFundingIdempotent,
  listPaperPositionsByOwner,
  type DbClient,
} from '@/lib/db';
import {
  BPS_PER_UNIT,
  computeCapitalRequiredUsd,
  computeShortLiquidationPriceRiseFraction,
  DEFAULT_PERP_SLIPPAGE,
  HYPERLIQUID_TAKER_FEE,
  resolveMaintenanceMarginRate,
  type PerpSlippageSource,
} from '@/lib/math';
import {
  getJson,
  getRedisClient,
  onDemandAssetKey,
  type RedisJsonClient,
  type RedisLedgerClient,
} from '@/lib/redis';
import {
  loadAssetDetail,
  loadMatrixWithFallback,
  type AssetDetailPayload,
} from '@/lib/server/matrix-service';
import {
  ALL_TRACKED_ASSETS,
  ASSETS,
  STANDARD_SIZES_USD,
  type AssetSymbol,
  type FundingSnapshotRow,
  type MatrixAssetSnapshot,
  type MatrixSnapshotPayload,
  type PaperFundingRow,
  type PaperPositionRow,
  type QuoteSnapshotRow,
  type StandardSizeUsd,
  type TradeSide,
} from '@/lib/types';

export type BlotterRedisClient = RedisJsonClient & RedisLedgerClient;

export type BlotterErrorCode =
  | 'INVALID_INPUT'
  | 'MATRIX_COLD'
  | 'POSITION_NOT_FOUND'
  | 'FORBIDDEN'
  | 'ALREADY_CLOSED'
  | 'HYPERLIQUID_UNAVAILABLE'
  | 'STORAGE_UNAVAILABLE';

export class BlotterError extends Error {
  readonly status: number;
  readonly code: BlotterErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: BlotterErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'BlotterError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const TRACKED_ASSET_ENUM = ALL_TRACKED_ASSETS as unknown as readonly [AssetSymbol, ...AssetSymbol[]];

export const openPaperPositionInputSchema = z.object({
  asset: z.preprocess(
    (value) => (typeof value === 'string' ? value.trim().toUpperCase() : value),
    z.enum(TRACKED_ASSET_ENUM),
  ),
  sizeUsd: z.number().finite().min(100).max(1_000_000),
  leverage: z.number().finite().min(1).max(5),
});

export type OpenPaperPositionInput = z.infer<typeof openPaperPositionInputSchema>;

export interface SideFrictionBreakdown {
  side: TradeSide;
  sizeUsd: number;
  matchedQuoteSizeUsd: StandardSizeUsd;
  spotCostBps: number;
  spotCostUsd: number;
  perpFeeRate: number;
  perpFeeUsd: number;
  perpSlippageRate: number;
  perpSlippageUsd: number;
  perpSlippageSource: PerpSlippageSource;
  perpCostUsd: number;
  totalCostUsd: number;
  /** Jupiter Swap V2 platform fee is already reflected inside `costBps`; never double-counted. */
  feeIncludedInQuote: true;
  reportedJupiterFeeBps: number | null;
}

export interface EnrichedPaperPosition extends PaperPositionRow {
  status: 'open' | 'closed';
  accruedFundingUsd: number;
  fundingPrintCount: number;
  /** Live spot mid price for open positions; recorded `exitSpot` for closed positions. */
  markSpot: number | null;
  /** Live perp mark price for open positions; recorded `exitPerp` for closed positions. */
  markPerp: number | null;
  spotPnlUsd: number | null;
  perpPnlUsd: number | null;
  basisPnlUsd: number | null;
  /** Estimated live exit cost (Jupiter sell + HL taker/slippage) for open positions; null when closed. */
  estimatedExitCostUsd: number | null;
  netPnlUsd: number | null;
  capitalRequiredUsd: number;
  /** Percentage return on capital: `(netPnlUsd / capitalRequiredUsd) * 100`. */
  returnPct: number | null;
  maintenanceMarginRate: number | null;
  /** Upward perp price rise % from `entryPerp` that triggers short liquidation. */
  liquidationRisePct: number | null;
  /** Exact perp liquidation price `entryPerp * (1 + x_liq)`. */
  liquidationPrice: number | null;
  /** Remaining % rise from live `markPerp` to `liquidationPrice` (open positions only). */
  distanceToLiqPct: number | null;
}

export interface PaperBlotterSummary {
  openCount: number;
  closedCount: number;
  totalNotionalUsd: number;
  totalAccruedFundingUsd: number;
  totalNetPnlUsd: number;
}

export interface ListBlotterPositionsResult {
  ownerId: string;
  updatedAt: number | null;
  stale: boolean;
  positions: EnrichedPaperPosition[];
  summary: PaperBlotterSummary;
}

export type ReconciledFundingPrintSource = 'already_accrued' | 'synced_from_hyperliquid';

export interface ReconciledFundingPrint {
  ts: number;
  hourlyRate: number;
  amountUsd: number;
  source: ReconciledFundingPrintSource;
}

export interface FundingReconciliationReport {
  positionId: string;
  asset: AssetSymbol;
  windowStart: number;
  windowEnd: number;
  preReconcileTotalUsd: number;
  exchangeSettledTotalUsd: number;
  newlySyncedCount: number;
  totalSettledPrints: number;
  discrepancyBeforeSyncUsd: number;
  discrepancyAfterSyncUsd: number;
  prints: ReconciledFundingPrint[];
}

export interface BlotterServiceDeps {
  db?: DbClient;
  redis?: BlotterRedisClient | null;
  nowMs?: number;
  fetchFundingHistory?: (
    asset: AssetSymbol,
    startTimeMs: number,
    endTimeMs: number,
    redis?: RedisLedgerClient | null,
  ) => Promise<FundingSnapshotRow[]>;
}

export interface PositionWithReconciliationResult {
  position: EnrichedPaperPosition;
  reconciliation: FundingReconciliationReport;
}

const DISCREPANCY_EPSILON_USD = 1e-12;

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function snapNearZero(value: number): number {
  return Math.abs(value) < DISCREPANCY_EPSILON_USD ? 0 : normalizeZero(value);
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function resolveDb(explicit: DbClient | undefined): DbClient {
  if (explicit) {
    return explicit;
  }
  try {
    return getDbClient();
  } catch {
    throw new BlotterError(
      503,
      'STORAGE_UNAVAILABLE',
      'Paper blotter database storage is unavailable',
    );
  }
}

function resolveOptionalRedis(
  explicit: BlotterRedisClient | null | undefined,
): BlotterRedisClient | null {
  if (explicit !== undefined) {
    return explicit;
  }
  try {
    return getRedisClient();
  } catch {
    return null;
  }
}

/**
 * Select the closest standard-size quote (`$1,000` / `$10,000` / `$50,000`) from the live
 * carry matrix that has a valid quote for the requested `side`.
 * Never fabricates a quote when none exists.
 */
function selectClosestQuoteForSide(
  matrix: MatrixSnapshotPayload,
  asset: AssetSymbol,
  sizeUsd: number,
  side: TradeSide,
): {
  matchedSizeUsd: StandardSizeUsd;
  quote: QuoteSnapshotRow;
  impliedLegCostBps: number | null;
} | null {
  const assetQuotes = matrix.quotes[asset];
  if (!assetQuotes) {
    return null;
  }

  let best: {
    matchedSizeUsd: StandardSizeUsd;
    quote: QuoteSnapshotRow;
    impliedLegCostBps: number | null;
    distance: number;
  } | null = null;

  for (const candidateSize of STANDARD_SIZES_USD) {
    const pair = assetQuotes[candidateSize];
    const quote = pair ? pair[side] : null;
    if (!quote || typeof quote.costBps !== 'number' || !Number.isFinite(quote.costBps)) {
      continue;
    }

    const pairImpliedBps = side === 'buy' ? pair?.buyLegCostBps : pair?.sellLegCostBps;
    let impliedLegCostBps: number | null =
      typeof pairImpliedBps === 'number' && Number.isFinite(pairImpliedBps) && pairImpliedBps >= 0
        ? pairImpliedBps
        : null;

    if (
      impliedLegCostBps === null &&
      quote.costBps < 0 &&
      typeof pair?.roundTripCostBps === 'number' &&
      Number.isFinite(pair.roundTripCostBps)
    ) {
      impliedLegCostBps = normalizeZero(Math.max(0, pair.roundTripCostBps) / 2);
    }

    const distance = Math.abs(candidateSize - sizeUsd);
    if (
      best === null ||
      distance < best.distance ||
      (distance === best.distance && candidateSize > best.matchedSizeUsd)
    ) {
      best = {
        matchedSizeUsd: candidateSize,
        quote,
        impliedLegCostBps,
        distance,
      };
    }
  }

  return best
    ? {
        matchedSizeUsd: best.matchedSizeUsd,
        quote: best.quote,
        impliedLegCostBps: best.impliedLegCostBps,
      }
    : null;
}

/**
 * Resolve one-way Hyperliquid perp slippage rate and source for `matchedSizeUsd` from the live
 * matrix snapshot (`perpSlippageSourceBySize` / per-size verdict), falling back explicitly to
 * `DEFAULT_PERP_SLIPPAGE` (2 bps) only when L2 orderbook slippage is absent for that specific size.
 */
function resolvePerpSlippageForSize(
  matrix: MatrixSnapshotPayload,
  asset: AssetSymbol,
  matchedSizeUsd: StandardSizeUsd,
): { rate: number; source: PerpSlippageSource } {
  const assetSnap: MatrixAssetSnapshot | null = matrix.assets[asset] ?? null;
  const verdictForSize =
    matrix.verdicts[asset]?.[matchedSizeUsd]?.[2] ??
    matrix.verdicts[asset]?.[matchedSizeUsd]?.[3] ??
    matrix.verdicts[asset]?.[matchedSizeUsd]?.[5];
  const explicitSizeSource: PerpSlippageSource | undefined =
    assetSnap?.perpSlippageSourceBySize?.[matchedSizeUsd] ?? verdictForSize?.perpSlippageSource;

  const bps = assetSnap?.perpSlippageBpsBySize?.[matchedSizeUsd];
  if (typeof bps === 'number' && Number.isFinite(bps) && bps >= 0) {
    const inferredSource: PerpSlippageSource =
      explicitSizeSource ??
      (assetSnap?.perpSlippageSource === 'orderbook' ||
      Math.abs(bps - DEFAULT_PERP_SLIPPAGE * BPS_PER_UNIT) > 1e-9
        ? 'orderbook'
        : 'assumption_2bps');
    return {
      rate: normalizeZero(bps / BPS_PER_UNIT),
      source: inferredSource,
    };
  }

  return {
    rate: DEFAULT_PERP_SLIPPAGE,
    source: 'assumption_2bps',
  };
}

/**
 * Compute one-way entry (`'buy'`) or exit (`'sell'`) execution friction in USD from live
 * cached Jupiter quotes + Hyperliquid perp taker fee & slippage.
 *
 * - Entry (`'buy'`): Jupiter buy quote `costBps` + 1-way HL perp entry (`HYPERLIQUID_TAKER_FEE + s_perp`)
 * - Exit (`'sell'`): Jupiter sell quote `costBps` + 1-way HL perp exit (`HYPERLIQUID_TAKER_FEE + s_perp`)
 * - NEVER double-counts Jupiter `feeBps` (already included inside `costBps`).
 * - Returns `null` if no live quote exists for that asset and side.
 */
export function computeSideFrictionUsd(params: {
  matrix: MatrixSnapshotPayload;
  asset: AssetSymbol;
  sizeUsd: number;
  side: TradeSide;
}): SideFrictionBreakdown | null {
  const { matrix, asset, sizeUsd, side } = params;
  if (!isPositiveFinite(sizeUsd)) {
    return null;
  }

  const selected = selectClosestQuoteForSide(matrix, asset, sizeUsd, side);
  if (!selected) {
    return null;
  }

  const { rate: perpSlippageRate, source: perpSlippageSource } = resolvePerpSlippageForSize(
    matrix,
    asset,
    selected.matchedSizeUsd,
  );

  const rawSpotCostBps = selected.impliedLegCostBps ?? selected.quote.costBps;
  const spotCostBps = normalizeZero(Math.max(0, rawSpotCostBps));
  const spotCostUsd = normalizeZero((spotCostBps / BPS_PER_UNIT) * sizeUsd);
  const perpFeeRate = HYPERLIQUID_TAKER_FEE;
  const perpFeeUsd = normalizeZero(sizeUsd * perpFeeRate);
  const perpSlippageUsd = normalizeZero(sizeUsd * perpSlippageRate);
  const perpCostUsd = normalizeZero(sizeUsd * (perpFeeRate + perpSlippageRate));
  const totalCostUsd = normalizeZero(spotCostUsd + perpCostUsd);

  return {
    side,
    sizeUsd,
    matchedQuoteSizeUsd: selected.matchedSizeUsd,
    spotCostBps,
    spotCostUsd,
    perpFeeRate,
    perpFeeUsd,
    perpSlippageRate,
    perpSlippageUsd,
    perpSlippageSource,
    perpCostUsd,
    totalCostUsd,
    feeIncludedInQuote: true,
    reportedJupiterFeeBps: selected.quote.feeBps,
  };
}

function closestStandardSize(sizeUsd: number): StandardSizeUsd {
  let best: StandardSizeUsd = STANDARD_SIZES_USD[0];
  let bestDist = Math.abs(best - sizeUsd);
  for (const candidate of STANDARD_SIZES_USD) {
    const dist = Math.abs(candidate - sizeUsd);
    if (dist < bestDist || (dist === bestDist && candidate > best)) {
      best = candidate;
      bestDist = dist;
    }
  }
  return best;
}

function mergeOnDemandDetailIntoMatrix(
  base: MatrixSnapshotPayload,
  detail: AssetDetailPayload,
): MatrixSnapshotPayload {
  if (!detail.asset) {
    return base;
  }
  const sym = detail.symbol;
  return {
    ...base,
    assets: { ...base.assets, [sym]: detail.asset },
    quotes: { ...base.quotes, [sym]: detail.quotes },
    venues: { ...base.venues, [sym]: detail.venues },
    verdicts: { ...base.verdicts, [sym]: detail.verdicts },
    spotSafetyByAsset: {
      ...base.spotSafetyByAsset,
      ...(detail.spotSafety ? { [sym]: detail.spotSafety } : {}),
    },
  };
}

async function resolveEffectiveMatrixForAsset(params: {
  matrix: MatrixSnapshotPayload;
  asset: AssetSymbol;
  sizeUsd: number;
  redis: BlotterRedisClient | null;
  db: DbClient;
  nowMs: number;
}): Promise<MatrixSnapshotPayload> {
  const { matrix, asset, sizeUsd, redis, db, nowMs } = params;
  if (matrix.assets[asset]) {
    return matrix;
  }
  const detail = await loadAssetDetail({
    symbol: asset,
    redis: redis ?? undefined,
    db,
    nowMs,
    allowOnDemandFetch: true,
    requestedSizeUsd: closestStandardSize(sizeUsd),
  }).catch(() => null);
  return detail ? mergeOnDemandDetailIntoMatrix(matrix, detail) : matrix;
}

function formatSignedUsdForLog(value: number): string {
  const normalized = normalizeZero(value);
  return normalized < 0
    ? `-$${Math.abs(normalized).toFixed(2)}`
    : `$${normalized.toFixed(2)}`;
}

/**
 * Enrich a persisted `PaperPositionRow` with accrued Hyperliquid funding, live/exit
 * mark-to-market basis PnL, net PnL, return on capital, and liquidation headroom.
 *
 * Gracefully handles a null matrix for closed positions (and returns null mark/PnL
 * fields for open positions when live market prices are absent rather than fabricating).
 */
export function enrichPaperPosition(
  pos: PaperPositionRow,
  fundingRows: readonly PaperFundingRow[],
  matrix: MatrixSnapshotPayload | null,
): EnrichedPaperPosition {
  const isClosed = pos.closedAt !== null;
  const accruedFundingUsd = normalizeZero(
    fundingRows.reduce((sum, row) => sum + row.amountUsd, 0),
  );
  const fundingPrintCount = fundingRows.length;
  const capitalRequiredUsd = computeCapitalRequiredUsd(pos.sizeUsd, pos.leverage);

  const assetSnap = matrix?.assets[pos.asset] ?? null;
  const scannerSnap =
    !assetSnap && matrix?.longTailScanner
      ? (matrix.longTailScanner.find((row) => row.symbol === pos.asset) ?? null)
      : null;

  const markSpot = isClosed
    ? isPositiveFinite(pos.exitSpot)
      ? pos.exitSpot
      : null
    : isPositiveFinite(assetSnap?.spotMidPrice)
      ? assetSnap.spotMidPrice
      : isPositiveFinite(scannerSnap?.spotMidPrice)
        ? scannerSnap.spotMidPrice
        : null;

  const markPerp = isClosed
    ? isPositiveFinite(pos.exitPerp)
      ? pos.exitPerp
      : null
    : isPositiveFinite(assetSnap?.perpMarkPrice)
      ? assetSnap.perpMarkPrice
      : isPositiveFinite(scannerSnap?.perpMarkPrice)
        ? scannerSnap.perpMarkPrice
        : null;

  const spotPnlUsd =
    markSpot !== null && isPositiveFinite(pos.entrySpot)
      ? normalizeZero(pos.sizeUsd * ((markSpot - pos.entrySpot) / pos.entrySpot))
      : null;

  // Short perpetual leg: profits when perp mark drops below entryPerp.
  const perpPnlUsd =
    markPerp !== null && isPositiveFinite(pos.entryPerp)
      ? normalizeZero(pos.sizeUsd * ((pos.entryPerp - markPerp) / pos.entryPerp))
      : null;

  const basisPnlUsd =
    spotPnlUsd !== null && perpPnlUsd !== null ? normalizeZero(spotPnlUsd + perpPnlUsd) : null;

  const estimatedExitFriction =
    !isClosed && matrix
      ? computeSideFrictionUsd({
          matrix,
          asset: pos.asset,
          sizeUsd: pos.sizeUsd,
          side: 'sell',
        })
      : null;
  const estimatedExitCostUsd = !isClosed ? (estimatedExitFriction?.totalCostUsd ?? null) : null;

  const exitFrictionForNet = isClosed
    ? typeof pos.exitCostUsd === 'number' && Number.isFinite(pos.exitCostUsd)
      ? pos.exitCostUsd
      : null
    : estimatedExitCostUsd;

  const netPnlUsd =
    basisPnlUsd !== null && exitFrictionForNet !== null
      ? normalizeZero(basisPnlUsd + accruedFundingUsd - pos.entryCostUsd - exitFrictionForNet)
      : null;

  const returnPct =
    netPnlUsd !== null && capitalRequiredUsd > 0
      ? normalizeZero((netPnlUsd / capitalRequiredUsd) * 100)
      : null;

  let maintenanceMarginRate: number | null = null;
  let liquidationRisePct: number | null = null;
  let liquidationPrice: number | null = null;
  let distanceToLiqPct: number | null = null;

  if (assetSnap && Array.isArray(assetSnap.marginTiers) && assetSnap.marginTiers.length > 0) {
    try {
      const mmr = resolveMaintenanceMarginRate(pos.sizeUsd, assetSnap.marginTiers);
      const xLiq = computeShortLiquidationPriceRiseFraction(pos.leverage, mmr);
      maintenanceMarginRate = mmr;
      liquidationRisePct = normalizeZero(xLiq * 100);
      if (isPositiveFinite(pos.entryPerp)) {
        liquidationPrice = normalizeZero(pos.entryPerp * (1 + xLiq));
        if (!isClosed && markPerp !== null) {
          distanceToLiqPct = normalizeZero(((liquidationPrice - markPerp) / markPerp) * 100);
        }
      }
    } catch {
      // Leave liquidation metrics null if venue margin tiers cannot cover notional.
    }
  }

  return {
    ...pos,
    status: isClosed ? 'closed' : 'open',
    accruedFundingUsd,
    fundingPrintCount,
    markSpot,
    markPerp,
    spotPnlUsd,
    perpPnlUsd,
    basisPnlUsd,
    estimatedExitCostUsd,
    netPnlUsd,
    capitalRequiredUsd,
    returnPct,
    maintenanceMarginRate,
    liquidationRisePct,
    liquidationPrice,
    distanceToLiqPct,
  };
}

/**
 * Open a new paper carry position for `ownerId` strictly using live cached market
 * prices and Jupiter buy-leg execution friction from `loadMatrixWithFallback`.
 * Throws `BlotterError(503, 'MATRIX_COLD', ...)` if the matrix or quotes are unavailable.
 */
export async function openPaperPosition(
  ownerId: string,
  rawInput: unknown,
  deps: BlotterServiceDeps = {},
): Promise<EnrichedPaperPosition> {
  const parsed = openPaperPositionInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new BlotterError(400, 'INVALID_INPUT', 'Invalid paper position request', {
      supportedAssets: ASSETS,
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }

  const { asset, sizeUsd, leverage } = parsed.data;
  const nowMs = deps.nowMs ?? Date.now();
  const db = resolveDb(deps.db);
  const redis = resolveOptionalRedis(deps.redis);

  const matrixResult = await loadMatrixWithFallback({ redis, db, nowMs });
  if (!matrixResult) {
    throw new BlotterError(
      503,
      'MATRIX_COLD',
      'Carry matrix not yet populated by collector; cannot lock live entry prices',
    );
  }

  const effectiveMatrix = await resolveEffectiveMatrixForAsset({
    matrix: matrixResult.payload,
    asset,
    sizeUsd,
    redis,
    db,
    nowMs,
  });

  const assetSnap = effectiveMatrix.assets[asset];
  if (
    !assetSnap ||
    !isPositiveFinite(assetSnap.spotMidPrice) ||
    !isPositiveFinite(assetSnap.perpMarkPrice)
  ) {
    throw new BlotterError(
      503,
      'MATRIX_COLD',
      `Live spot or perpetual market price unavailable for ${asset}`,
    );
  }

  const entryFriction = computeSideFrictionUsd({
    matrix: effectiveMatrix,
    asset,
    sizeUsd,
    side: 'buy',
  });
  if (!entryFriction) {
    throw new BlotterError(
      503,
      'MATRIX_COLD',
      `Live Jupiter buy quote unavailable for ${asset}; cannot lock entry friction`,
    );
  }

  const created = await createPaperPosition(db, {
    id: crypto.randomUUID(),
    ownerId,
    asset,
    sizeUsd,
    leverage,
    openedAt: nowMs,
    entrySpot: assetSnap.spotMidPrice,
    entryPerp: assetSnap.perpMarkPrice,
    entryCostUsd: entryFriction.totalCostUsd,
  });

  const enriched = enrichPaperPosition(created, [], effectiveMatrix);

  // Persist auditable decision log snapshot (non-fatal)
  const matchedVerdict =
    effectiveMatrix.verdicts[asset]?.[entryFriction.matchedQuoteSizeUsd]?.[
      leverage <= 2.5 ? 2 : leverage <= 4 ? 3 : 5
    ] ?? null;
  const hlVenue = effectiveMatrix.venues[asset]?.hyperliquid ?? null;
  const safety = effectiveMatrix.spotSafetyByAsset?.[asset] ?? null;
  await insertDecisionLog(db, {
    ownerId,
    ts: nowMs,
    action: 'open_paper',
    asset,
    sizeUsd,
    leverage,
    horizonDays: 30,
    verdict: matchedVerdict?.label ?? 'NO CARRY',
    ruleFired: matchedVerdict?.ruleFired ?? 'Opened paper carry position from live matrix',
    apr7d: hlVenue?.trailing7dApr ?? null,
    aprLive: hlVenue?.current?.apr ?? null,
    frictionBps:
      matchedVerdict?.totalFrictionUsd != null && matchedVerdict.sizeUsd > 0
        ? (matchedVerdict.totalFrictionUsd / matchedVerdict.sizeUsd) * BPS_PER_UNIT
        : (entryFriction.totalCostUsd / sizeUsd) * BPS_PER_UNIT * 2,
    gtScore: safety?.gtScore ?? null,
    top10ExLpPct: safety?.top10ExLpHolderPct ?? null,
    liquidationRisePct: enriched.liquidationRisePct,
    positionId: created.id,
  }).catch(() => undefined);

  return enriched;
}

/**
 * List all paper positions belonging strictly to `ownerId`, enriched with accrued
 * funding rows, live mark-to-market PnL, liquidation headroom, and portfolio summary.
 */
export async function listEnrichedPositions(
  ownerId: string,
  deps: BlotterServiceDeps = {},
): Promise<ListBlotterPositionsResult> {
  const nowMs = deps.nowMs ?? Date.now();
  const db = resolveDb(deps.db);
  const redis = resolveOptionalRedis(deps.redis);

  const [positions, matrixResult] = await Promise.all([
    listPaperPositionsByOwner(db, ownerId),
    loadMatrixWithFallback({ redis, db, nowMs }).catch(() => null),
  ]);

  const fundingByPosition = await Promise.all(
    positions.map((pos) => getPaperFundingForPosition(db, pos.id)),
  );

  let matrixPayload: MatrixSnapshotPayload | null = matrixResult?.payload ?? null;
  if (matrixPayload && redis) {
    const missingOpenAssets = [
      ...new Set(
        positions
          .filter((pos) => pos.closedAt === null && !matrixPayload!.assets[pos.asset])
          .map((pos) => pos.asset),
      ),
    ];
    if (missingOpenAssets.length > 0) {
      const cachedDetails = await Promise.all(
        missingOpenAssets.map((sym) =>
          getJson<AssetDetailPayload>(redis, onDemandAssetKey(sym)).catch(() => null),
        ),
      );
      for (const detail of cachedDetails) {
        if (detail && detail.asset && matrixPayload) {
          matrixPayload = mergeOnDemandDetailIntoMatrix(matrixPayload, detail);
        }
      }
    }
  }
  const enriched = positions.map((pos, index) =>
    enrichPaperPosition(pos, fundingByPosition[index] ?? [], matrixPayload),
  );

  let openCount = 0;
  let closedCount = 0;
  let totalNotionalUsd = 0;
  let totalAccruedFundingUsd = 0;
  let totalNetPnlUsd = 0;

  for (const pos of enriched) {
    if (pos.closedAt === null) {
      openCount += 1;
      totalNotionalUsd += pos.sizeUsd;
    } else {
      closedCount += 1;
    }
    totalAccruedFundingUsd += pos.accruedFundingUsd;
    if (pos.netPnlUsd !== null) {
      totalNetPnlUsd += pos.netPnlUsd;
    }
  }

  return {
    ownerId,
    updatedAt: matrixPayload?.updatedAt ?? null,
    stale: matrixResult ? matrixResult.stale : true,
    positions: enriched,
    summary: {
      openCount,
      closedCount,
      totalNotionalUsd: normalizeZero(totalNotionalUsd),
      totalAccruedFundingUsd: normalizeZero(totalAccruedFundingUsd),
      totalNetPnlUsd: normalizeZero(totalNetPnlUsd),
    },
  };
}

/**
 * Reconcile a paper position's accrued funding against REAL settled Hyperliquid hourly
 * `fundingHistory` prints across `[position.openedAt, endTs]`.
 *
 * - Reads existing `paper_funding` rows BEFORE inserting missing prints so
 *   `preReconcileTotalUsd` and `discrepancyBeforeSyncUsd` are exact.
 * - Inserts missing settled prints idempotently (`INSERT OR IGNORE`).
 * - Never fabricates hourly prints if Hyperliquid is unreachable.
 */
export async function reconcilePositionFunding(params: {
  db: DbClient;
  redis?: RedisLedgerClient | null;
  position: PaperPositionRow;
  endTs: number;
  fetchFundingHistory?: BlotterServiceDeps['fetchFundingHistory'];
}): Promise<FundingReconciliationReport> {
  const { db, redis, position } = params;
  const windowStart = position.openedAt;
  const windowEnd = Math.max(windowStart, Math.floor(params.endTs));
  const fetcher = params.fetchFundingHistory ?? fetchHyperliquidFundingHistory;

  const existingRows = await getPaperFundingForPosition(db, position.id);
  const existingByTs = new Map<number, PaperFundingRow>();
  for (const row of existingRows) {
    existingByTs.set(row.ts, row);
  }
  const preReconcileTotalUsd = normalizeZero(
    existingRows.reduce((sum, row) => sum + row.amountUsd, 0),
  );

  let rawHistory: FundingSnapshotRow[];
  try {
    rawHistory = await fetcher(position.asset, windowStart, windowEnd, redis ?? null);
  } catch {
    throw new BlotterError(
      502,
      'HYPERLIQUID_UNAVAILABLE',
      `Failed to fetch settled Hyperliquid funding history for ${position.asset}`,
    );
  }

  const settledByTs = new Map<number, FundingSnapshotRow>();
  for (const row of rawHistory) {
    if (
      typeof row.ts === 'number' &&
      Number.isFinite(row.ts) &&
      row.ts >= windowStart &&
      row.ts <= windowEnd &&
      typeof row.hourlyRate === 'number' &&
      Number.isFinite(row.hourlyRate)
    ) {
      settledByTs.set(row.ts, row);
    }
  }

  const settledPrints = [...settledByTs.values()].sort((a, b) => a.ts - b.ts);

  const newRows: PaperFundingRow[] = [];
  const prints: ReconciledFundingPrint[] = [];
  let exchangeSettledTotalUsd = 0;

  for (const settled of settledPrints) {
    const amountUsd = normalizeZero(position.sizeUsd * settled.hourlyRate);
    exchangeSettledTotalUsd += amountUsd;

    const alreadyAccrued = existingByTs.get(settled.ts);
    if (alreadyAccrued) {
      prints.push({
        ts: settled.ts,
        hourlyRate: settled.hourlyRate,
        amountUsd: normalizeZero(alreadyAccrued.amountUsd),
        source: 'already_accrued',
      });
    } else {
      newRows.push({
        positionId: position.id,
        ts: settled.ts,
        hourlyRate: settled.hourlyRate,
        amountUsd,
      });
      prints.push({
        ts: settled.ts,
        hourlyRate: settled.hourlyRate,
        amountUsd,
        source: 'synced_from_hyperliquid',
      });
    }
  }

  exchangeSettledTotalUsd = normalizeZero(exchangeSettledTotalUsd);

  const newlySyncedCount =
    newRows.length > 0 ? await insertPaperFundingIdempotent(db, newRows) : 0;

  const postRows =
    newlySyncedCount > 0 ? await getPaperFundingForPosition(db, position.id) : existingRows;
  const postReconcileTotalUsd = normalizeZero(
    postRows.reduce((sum, row) => sum + row.amountUsd, 0),
  );

  const discrepancyBeforeSyncUsd = snapNearZero(exchangeSettledTotalUsd - preReconcileTotalUsd);
  const discrepancyAfterSyncUsd = snapNearZero(exchangeSettledTotalUsd - postReconcileTotalUsd);

  return {
    positionId: position.id,
    asset: position.asset,
    windowStart,
    windowEnd,
    preReconcileTotalUsd,
    exchangeSettledTotalUsd,
    newlySyncedCount,
    totalSettledPrints: settledPrints.length,
    discrepancyBeforeSyncUsd,
    discrepancyAfterSyncUsd,
    prints,
  };
}

/**
 * Reconcile a single position owned by `ownerId` against live Hyperliquid settled
 * funding prints and return both the refreshed `EnrichedPaperPosition` and reconciliation receipt.
 */
export async function reconcilePaperPositionById(
  ownerId: string,
  positionId: string,
  deps: BlotterServiceDeps = {},
): Promise<PositionWithReconciliationResult> {
  const id = positionId.trim();
  if (!id) {
    throw new BlotterError(400, 'INVALID_INPUT', 'Position id is required');
  }

  const nowMs = deps.nowMs ?? Date.now();
  const db = resolveDb(deps.db);
  const redis = resolveOptionalRedis(deps.redis);

  const existing = await getPaperPosition(db, id);
  if (!existing) {
    throw new BlotterError(404, 'POSITION_NOT_FOUND', 'Paper position not found');
  }
  if (existing.ownerId !== ownerId) {
    throw new BlotterError(
      403,
      'FORBIDDEN',
      'You do not have permission to reconcile this paper position',
    );
  }

  const endTs = existing.closedAt !== null ? existing.closedAt : Math.max(existing.openedAt, nowMs);
  const reconciliation = await reconcilePositionFunding({
    db,
    redis,
    position: existing,
    endTs,
    fetchFundingHistory: deps.fetchFundingHistory,
  });

  const [fundingRows, matrixResult] = await Promise.all([
    getPaperFundingForPosition(db, existing.id),
    loadMatrixWithFallback({ redis, db, nowMs }).catch(() => null),
  ]);

  const enriched = enrichPaperPosition(existing, fundingRows, matrixResult?.payload ?? null);

  return {
    position: enriched,
    reconciliation,
  };
}

/**
 * Atomically close an open paper position owned by `ownerId`:
 * 1. Verifies existence (404), ownership (403), and open state (409).
 * 2. Locks live exit spot, exit perp, and real sell-side exit friction from `loadMatrixWithFallback` (503 if cold).
 * 3. Reconciles accrued funding against REAL Hyperliquid `fundingHistory` prints up to `closedAt`.
 * 4. Executes atomic close in Turso (`WHERE closed_at IS NULL`, 409 on race).
 */
export async function closePaperPositionWithReconciliation(
  ownerId: string,
  positionId: string,
  deps: BlotterServiceDeps = {},
): Promise<PositionWithReconciliationResult> {
  const id = positionId.trim();
  if (!id) {
    throw new BlotterError(400, 'INVALID_INPUT', 'Position id is required');
  }

  const nowMs = deps.nowMs ?? Date.now();
  const db = resolveDb(deps.db);
  const redis = resolveOptionalRedis(deps.redis);

  const existing = await getPaperPosition(db, id);
  if (!existing) {
    throw new BlotterError(404, 'POSITION_NOT_FOUND', 'Paper position not found');
  }
  if (existing.ownerId !== ownerId) {
    throw new BlotterError(
      403,
      'FORBIDDEN',
      'You do not have permission to close this paper position',
    );
  }
  if (existing.closedAt !== null) {
    throw new BlotterError(409, 'ALREADY_CLOSED', 'Paper position is already closed');
  }

  const matrixResult = await loadMatrixWithFallback({ redis, db, nowMs });
  if (!matrixResult) {
    throw new BlotterError(
      503,
      'MATRIX_COLD',
      'Carry matrix not yet populated by collector; cannot lock live exit prices',
    );
  }

  const effectiveMatrix = await resolveEffectiveMatrixForAsset({
    matrix: matrixResult.payload,
    asset: existing.asset,
    sizeUsd: existing.sizeUsd,
    redis,
    db,
    nowMs,
  });

  const assetSnap = effectiveMatrix.assets[existing.asset];
  if (
    !assetSnap ||
    !isPositiveFinite(assetSnap.spotMidPrice) ||
    !isPositiveFinite(assetSnap.perpMarkPrice)
  ) {
    throw new BlotterError(
      503,
      'MATRIX_COLD',
      `Live spot or perpetual market price unavailable for ${existing.asset}`,
    );
  }

  const exitFriction = computeSideFrictionUsd({
    matrix: effectiveMatrix,
    asset: existing.asset,
    sizeUsd: existing.sizeUsd,
    side: 'sell',
  });
  if (!exitFriction) {
    throw new BlotterError(
      503,
      'MATRIX_COLD',
      `Live Jupiter sell quote unavailable for ${existing.asset}; cannot lock exit friction`,
    );
  }

  const closedAt = Math.max(existing.openedAt, nowMs);

  const reconciliation = await reconcilePositionFunding({
    db,
    redis,
    position: existing,
    endTs: closedAt,
    fetchFundingHistory: deps.fetchFundingHistory,
  });

  const closedRow = await closePaperPosition(db, existing.id, ownerId, {
    closedAt,
    exitSpot: assetSnap.spotMidPrice,
    exitPerp: assetSnap.perpMarkPrice,
    exitCostUsd: exitFriction.totalCostUsd,
  });

  if (!closedRow) {
    throw new BlotterError(409, 'ALREADY_CLOSED', 'Paper position is already closed');
  }

  const fundingRows = await getPaperFundingForPosition(db, closedRow.id);
  const enrichedClosed = enrichPaperPosition(closedRow, fundingRows, effectiveMatrix);

  const matchedVerdict =
    effectiveMatrix.verdicts[existing.asset]?.[exitFriction.matchedQuoteSizeUsd]?.[
      existing.leverage <= 2.5 ? 2 : existing.leverage <= 4 ? 3 : 5
    ] ?? null;
  const hlVenue = effectiveMatrix.venues[existing.asset]?.hyperliquid ?? null;
  const safety = effectiveMatrix.spotSafetyByAsset?.[existing.asset] ?? null;
  await insertDecisionLog(db, {
    ownerId,
    ts: closedAt,
    action: 'close_paper',
    asset: existing.asset,
    sizeUsd: existing.sizeUsd,
    leverage: existing.leverage,
    horizonDays: 30,
    verdict: matchedVerdict?.label ?? 'CLOSED',
    ruleFired: `Closed & reconciled paper trade (${reconciliation.totalSettledPrints} HL prints, realized net ${enrichedClosed.netPnlUsd !== null ? formatSignedUsdForLog(enrichedClosed.netPnlUsd) : 'N/A'})`,
    apr7d: hlVenue?.trailing7dApr ?? null,
    aprLive: hlVenue?.current?.apr ?? null,
    frictionBps:
      ((existing.entryCostUsd + exitFriction.totalCostUsd) / existing.sizeUsd) * BPS_PER_UNIT,
    gtScore: safety?.gtScore ?? null,
    top10ExLpPct: safety?.top10ExLpHolderPct ?? null,
    liquidationRisePct: enrichedClosed.liquidationRisePct,
    positionId: existing.id,
  }).catch(() => undefined);

  return {
    position: enrichedClosed,
    reconciliation,
  };
}
