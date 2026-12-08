import crypto from 'node:crypto';
import type { Client, InStatement, Row } from '@libsql/client';
import type {
  AssetSymbol,
  FundingSnapshotRow,
  MatrixSnapshotPayload,
  PaperFundingRow,
  PaperPositionRow,
  QuoteSnapshotRow,
  TradeSide,
  VenueId,
} from '@/lib/types';

const BATCH_CHUNK_SIZE = 500;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export interface FundingPercentileResult {
  percentile: number | null;
  sampleCount: number;
  windowFromTs: number;
  windowToTs: number;
}

export interface TrailingFundingDbAverageResult {
  averageHourlyRate: number | null;
  sampleCount: number;
  windowFromTs: number;
  windowToTs: number;
}

export interface MatrixSnapshotRecord {
  updatedAt: number;
  payload: MatrixSnapshotPayload;
}

export interface CreatePaperPositionInput {
  id?: string;
  ownerId?: string;
  asset: AssetSymbol;
  sizeUsd: number;
  leverage: number;
  openedAt: number;
  entrySpot: number;
  entryPerp: number;
  entryCostUsd: number;
}

export interface ClosePaperPositionInput {
  closedAt: number;
  exitSpot: number;
  exitPerp: number;
  exitCostUsd: number;
}

function asNumber(value: unknown): number {
  return Number(value);
}

function asNullableNumber(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

function asString(value: unknown): string {
  return String(value);
}

function asNullableString(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function mapFundingRow(row: Row): FundingSnapshotRow {
  return {
    asset: asString(row.asset) as AssetSymbol,
    venue: asString(row.venue) as VenueId,
    ts: asNumber(row.ts),
    ratePerPeriod: asNumber(row.rate_per_period),
    intervalHours: asNumber(row.interval_hours),
    hourlyRate: asNumber(row.hourly_rate),
    openInterestUsd: asNullableNumber(row.open_interest_usd),
  };
}

function mapQuoteRow(row: Row): QuoteSnapshotRow {
  return {
    asset: asString(row.asset) as AssetSymbol,
    sizeUsd: asNumber(row.size_usd),
    side: asString(row.side) as TradeSide,
    ts: asNumber(row.ts),
    inAmount: asString(row.in_amount),
    outAmount: asString(row.out_amount),
    feeBps: asNullableNumber(row.fee_bps),
    router: asNullableString(row.router),
    midPrice: asNumber(row.mid_price),
    costBps: asNumber(row.cost_bps),
  };
}

function mapPaperPositionRow(row: Row): PaperPositionRow {
  return {
    id: asString(row.id),
    ownerId: asString(row.owner_id),
    asset: asString(row.asset) as AssetSymbol,
    sizeUsd: asNumber(row.size_usd),
    leverage: asNumber(row.leverage),
    openedAt: asNumber(row.opened_at),
    entrySpot: asNumber(row.entry_spot),
    entryPerp: asNumber(row.entry_perp),
    entryCostUsd: asNumber(row.entry_cost_usd),
    closedAt: asNullableNumber(row.closed_at),
    exitSpot: asNullableNumber(row.exit_spot),
    exitPerp: asNullableNumber(row.exit_perp),
    exitCostUsd: asNullableNumber(row.exit_cost_usd),
  };
}

function mapPaperFundingRow(row: Row): PaperFundingRow {
  return {
    positionId: asString(row.position_id),
    ts: asNumber(row.ts),
    hourlyRate: asNumber(row.hourly_rate),
    amountUsd: asNumber(row.amount_usd),
  };
}

async function executeChunkedWriteBatch(
  db: Client,
  statements: readonly InStatement[],
): Promise<number> {
  if (statements.length === 0) {
    return 0;
  }
  let totalAffected = 0;
  for (let i = 0; i < statements.length; i += BATCH_CHUNK_SIZE) {
    const chunk = statements.slice(i, i + BATCH_CHUNK_SIZE);
    const results = await db.batch(chunk, 'write');
    for (const res of results) {
      totalAffected += res.rowsAffected;
    }
  }
  return totalAffected;
}

// ---------------------------------------------------------------------------
// Funding Snapshots
// ---------------------------------------------------------------------------

export async function upsertFundingSnapshots(
  db: Client,
  rows: readonly FundingSnapshotRow[],
): Promise<number> {
  if (rows.length === 0) {
    return 0;
  }
  const statements: InStatement[] = rows.map((row) => ({
    sql: `INSERT OR REPLACE INTO funding_snapshot (
      asset, venue, ts, rate_per_period, interval_hours, hourly_rate, open_interest_usd
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [
      row.asset,
      row.venue,
      row.ts,
      row.ratePerPeriod,
      row.intervalHours,
      row.hourlyRate,
      row.openInterestUsd,
    ],
  }));
  return executeChunkedWriteBatch(db, statements);
}

export async function getFundingRange(
  db: Client,
  asset: AssetSymbol,
  venue: VenueId,
  fromTs: number,
  toTs: number,
): Promise<FundingSnapshotRow[]> {
  const result = await db.execute({
    sql: `SELECT asset, venue, ts, rate_per_period, interval_hours, hourly_rate, open_interest_usd
          FROM funding_snapshot
          WHERE asset = ? AND venue = ? AND ts >= ? AND ts <= ?
          ORDER BY ts ASC`,
    args: [asset, venue, fromTs, toTs],
  });
  return result.rows.map(mapFundingRow);
}

export async function getLatestFunding(
  db: Client,
  asset: AssetSymbol,
  venue: VenueId,
): Promise<FundingSnapshotRow | null> {
  const result = await db.execute({
    sql: `SELECT asset, venue, ts, rate_per_period, interval_hours, hourly_rate, open_interest_usd
          FROM funding_snapshot
          WHERE asset = ? AND venue = ?
          ORDER BY ts DESC
          LIMIT 1`,
    args: [asset, venue],
  });
  const row = result.rows[0];
  return row ? mapFundingRow(row) : null;
}

/**
 * Compute the empirical 30-day funding percentile (0..100) for `currentHourlyRate`
 * using the midpoint rank `(count_lt + 0.5 * count_eq) / sampleCount * 100`.
 * Queries only the primary-key range `(asset, venue, ts >= nowTs - 30d)`.
 */
export async function computeFundingPercentile30d(
  db: Client,
  asset: AssetSymbol,
  venue: VenueId,
  currentHourlyRate: number,
  nowTs: number = Date.now(),
): Promise<FundingPercentileResult> {
  const windowFromTs = nowTs - THIRTY_DAYS_MS;
  const result = await db.execute({
    sql: `SELECT
            COUNT(*) AS sample_count,
            SUM(CASE WHEN hourly_rate < ? THEN 1 ELSE 0 END) AS lt_count,
            SUM(CASE WHEN hourly_rate = ? THEN 1 ELSE 0 END) AS eq_count
          FROM funding_snapshot
          WHERE asset = ? AND venue = ? AND ts >= ? AND ts <= ?`,
    args: [currentHourlyRate, currentHourlyRate, asset, venue, windowFromTs, nowTs],
  });

  const row = result.rows[0];
  const sampleCount = row ? asNumber(row.sample_count) : 0;
  if (sampleCount === 0) {
    return {
      percentile: null,
      sampleCount: 0,
      windowFromTs,
      windowToTs: nowTs,
    };
  }

  const ltCount = asNumber(row.lt_count ?? 0);
  const eqCount = asNumber(row.eq_count ?? 0);
  const rawPercentile = ((ltCount + 0.5 * eqCount) / sampleCount) * 100;
  const percentile = Math.min(100, Math.max(0, rawPercentile));

  return {
    percentile,
    sampleCount,
    windowFromTs,
    windowToTs: nowTs,
  };
}

/**
 * Compute the arithmetic mean hourly funding rate over `[fromTs, toTs]`
 * strictly via an indexed primary-key range query `(asset, venue, ts)`.
 * Returns `{ averageHourlyRate: null, sampleCount: 0 }` when no rows exist.
 */
export async function computeTrailingFundingAverage(
  db: Client,
  asset: AssetSymbol,
  venue: VenueId,
  fromTs: number,
  toTs: number,
): Promise<TrailingFundingDbAverageResult> {
  const result = await db.execute({
    sql: `SELECT
            COUNT(*) AS sample_count,
            AVG(hourly_rate) AS avg_hourly_rate
          FROM funding_snapshot
          WHERE asset = ? AND venue = ? AND ts >= ? AND ts <= ?`,
    args: [asset, venue, fromTs, toTs],
  });

  const row = result.rows[0];
  const sampleCount = row ? asNumber(row.sample_count) : 0;
  if (
    sampleCount === 0 ||
    !row ||
    row.avg_hourly_rate === null ||
    row.avg_hourly_rate === undefined
  ) {
    return {
      averageHourlyRate: null,
      sampleCount: 0,
      windowFromTs: fromTs,
      windowToTs: toTs,
    };
  }

  const rawAvg = asNumber(row.avg_hourly_rate);
  const averageHourlyRate = Number.isFinite(rawAvg) ? (rawAvg === 0 ? 0 : rawAvg) : null;

  return {
    averageHourlyRate,
    sampleCount,
    windowFromTs: fromTs,
    windowToTs: toTs,
  };
}

// ---------------------------------------------------------------------------
// Quote Snapshots
// ---------------------------------------------------------------------------

export async function upsertQuoteSnapshots(
  db: Client,
  rows: readonly QuoteSnapshotRow[],
): Promise<number> {
  if (rows.length === 0) {
    return 0;
  }
  const statements: InStatement[] = rows.map((row) => ({
    sql: `INSERT OR REPLACE INTO quote_snapshot (
      asset, size_usd, side, ts, in_amount, out_amount, fee_bps, router, mid_price, cost_bps
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      row.asset,
      row.sizeUsd,
      row.side,
      row.ts,
      row.inAmount,
      row.outAmount,
      row.feeBps,
      row.router,
      row.midPrice,
      row.costBps,
    ],
  }));
  return executeChunkedWriteBatch(db, statements);
}

export async function getLatestQuote(
  db: Client,
  asset: AssetSymbol,
  sizeUsd: number,
  side: TradeSide,
): Promise<QuoteSnapshotRow | null> {
  const result = await db.execute({
    sql: `SELECT asset, size_usd, side, ts, in_amount, out_amount, fee_bps, router, mid_price, cost_bps
          FROM quote_snapshot
          WHERE asset = ? AND size_usd = ? AND side = ?
          ORDER BY ts DESC
          LIMIT 1`,
    args: [asset, sizeUsd, side],
  });
  const row = result.rows[0];
  return row ? mapQuoteRow(row) : null;
}

// ---------------------------------------------------------------------------
// Matrix Snapshot Fallback (Single-Row Store)
// ---------------------------------------------------------------------------

export async function saveMatrixSnapshot(
  db: Client,
  updatedAt: number,
  payload: MatrixSnapshotPayload,
): Promise<void> {
  await db.execute({
    sql: `INSERT OR REPLACE INTO matrix_snapshot (id, updated_at, payload_json)
          VALUES (1, ?, ?)`,
    args: [updatedAt, JSON.stringify(payload)],
  });
}

export async function getLatestMatrixSnapshot(
  db: Client,
): Promise<MatrixSnapshotRecord | null> {
  const result = await db.execute({
    sql: `SELECT updated_at, payload_json
          FROM matrix_snapshot
          WHERE id = 1`,
    args: [],
  });
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  const payload = JSON.parse(asString(row.payload_json)) as MatrixSnapshotPayload;
  return {
    updatedAt: asNumber(row.updated_at),
    payload,
  };
}

// ---------------------------------------------------------------------------
// Multi-User Paper Blotter
// ---------------------------------------------------------------------------

export async function createPaperPosition(
  db: Client,
  input: CreatePaperPositionInput,
): Promise<PaperPositionRow> {
  const id = input.id?.trim() || crypto.randomUUID();
  const ownerId = input.ownerId?.trim() || 'anonymous';

  await db.execute({
    sql: `INSERT INTO paper_position (
      id, owner_id, asset, size_usd, leverage, opened_at,
      entry_spot, entry_perp, entry_cost_usd,
      closed_at, exit_spot, exit_perp, exit_cost_usd
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL)`,
    args: [
      id,
      ownerId,
      input.asset,
      input.sizeUsd,
      input.leverage,
      input.openedAt,
      input.entrySpot,
      input.entryPerp,
      input.entryCostUsd,
    ],
  });

  return {
    id,
    ownerId,
    asset: input.asset,
    sizeUsd: input.sizeUsd,
    leverage: input.leverage,
    openedAt: input.openedAt,
    entrySpot: input.entrySpot,
    entryPerp: input.entryPerp,
    entryCostUsd: input.entryCostUsd,
    closedAt: null,
    exitSpot: null,
    exitPerp: null,
    exitCostUsd: null,
  };
}

export async function listPaperPositionsByOwner(
  db: Client,
  ownerId: string,
): Promise<PaperPositionRow[]> {
  const result = await db.execute({
    sql: `SELECT id, owner_id, asset, size_usd, leverage, opened_at,
                 entry_spot, entry_perp, entry_cost_usd,
                 closed_at, exit_spot, exit_perp, exit_cost_usd
          FROM paper_position
          WHERE owner_id = ?
          ORDER BY opened_at DESC`,
    args: [ownerId],
  });
  return result.rows.map(mapPaperPositionRow);
}

export async function listOpenPaperPositions(db: Client): Promise<PaperPositionRow[]> {
  const result = await db.execute({
    sql: `SELECT id, owner_id, asset, size_usd, leverage, opened_at,
                 entry_spot, entry_perp, entry_cost_usd,
                 closed_at, exit_spot, exit_perp, exit_cost_usd
          FROM paper_position
          WHERE closed_at IS NULL
          ORDER BY opened_at DESC`,
    args: [],
  });
  return result.rows.map(mapPaperPositionRow);
}

export async function getPaperPosition(
  db: Client,
  id: string,
  ownerId?: string,
): Promise<PaperPositionRow | null> {
  const result =
    ownerId !== undefined
      ? await db.execute({
          sql: `SELECT id, owner_id, asset, size_usd, leverage, opened_at,
                       entry_spot, entry_perp, entry_cost_usd,
                       closed_at, exit_spot, exit_perp, exit_cost_usd
                FROM paper_position
                WHERE id = ? AND owner_id = ?`,
          args: [id, ownerId],
        })
      : await db.execute({
          sql: `SELECT id, owner_id, asset, size_usd, leverage, opened_at,
                       entry_spot, entry_perp, entry_cost_usd,
                       closed_at, exit_spot, exit_perp, exit_cost_usd
                FROM paper_position
                WHERE id = ?`,
          args: [id],
        });
  const row = result.rows[0];
  return row ? mapPaperPositionRow(row) : null;
}

/**
 * Atomically close an open paper position owned by `ownerId`.
 * Returns null if the position does not exist, belongs to another owner, or is already closed.
 */
export async function closePaperPosition(
  db: Client,
  id: string,
  ownerId: string,
  exit: ClosePaperPositionInput,
): Promise<PaperPositionRow | null> {
  const update = await db.execute({
    sql: `UPDATE paper_position
          SET closed_at = ?, exit_spot = ?, exit_perp = ?, exit_cost_usd = ?
          WHERE id = ? AND owner_id = ? AND closed_at IS NULL`,
    args: [exit.closedAt, exit.exitSpot, exit.exitPerp, exit.exitCostUsd, id, ownerId],
  });

  if (update.rowsAffected !== 1) {
    return null;
  }

  return getPaperPosition(db, id, ownerId);
}

export async function insertPaperFundingIdempotent(
  db: Client,
  rows: readonly PaperFundingRow[],
): Promise<number> {
  if (rows.length === 0) {
    return 0;
  }
  const statements: InStatement[] = rows.map((row) => ({
    sql: `INSERT OR IGNORE INTO paper_funding (position_id, ts, hourly_rate, amount_usd)
          VALUES (?, ?, ?, ?)`,
    args: [row.positionId, row.ts, row.hourlyRate, row.amountUsd],
  }));
  return executeChunkedWriteBatch(db, statements);
}

export async function getPaperFundingForPosition(
  db: Client,
  positionId: string,
): Promise<PaperFundingRow[]> {
  const result = await db.execute({
    sql: `SELECT position_id, ts, hourly_rate, amount_usd
          FROM paper_funding
          WHERE position_id = ?
          ORDER BY ts ASC`,
    args: [positionId],
  });
  return result.rows.map(mapPaperFundingRow);
}
