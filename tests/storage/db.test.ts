import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import v8 from 'node:v8';
import vm from 'node:vm';
import type { Client } from '@libsql/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  closePaperPosition,
  computeFundingPercentile30d,
  createDbClient,
  createPaperPosition,
  getFundingRange,
  getLatestFunding,
  getLatestMatrixSnapshot,
  getLatestQuote,
  getPaperFundingForPosition,
  getPaperPosition,
  insertPaperFundingIdempotent,
  listOpenPaperPositions,
  listPaperPositionsByOwner,
  runMigrations,
  saveMatrixSnapshot,
  TABLE_NAMES,
  upsertFundingSnapshots,
  upsertQuoteSnapshots,
} from '@/lib/db';
import type {
  FundingSnapshotRow,
  MatrixSnapshotPayload,
  PaperFundingRow,
  QuoteSnapshotRow,
} from '@/lib/types';

async function getExplainPlan(
  db: Client,
  sql: string,
  args: (string | number | null)[],
): Promise<string[]> {
  const res = await db.execute({
    sql: `EXPLAIN QUERY PLAN ${sql}`,
    args,
  });
  return res.rows.map((row) => String(row.detail ?? row[3] ?? ''));
}

describe('Turso (@libsql/client) storage layer', () => {
  let tmpDir: string;
  let dbPath: string;
  let db: Client;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'basisdesk-db-test-'));
    dbPath = path.join(tmpDir, 'test.db');
    const fileUrl = pathToFileURL(dbPath).href;
    db = createDbClient({ url: fileUrl });
  });

  afterAll(async () => {
    db.close();
    // On Windows, @libsql/client's native SQLite handle is released when V8 finalizes
    // statement handles; trigger GC before unlinking the temp SQLite file.
    (db as unknown) = undefined;
    if (process.platform === 'win32') {
      try {
        v8.setFlagsFromString('--expose_gc');
        const runGc = vm.runInNewContext('gc') as (() => void) | undefined;
        runGc?.();
      } catch {
        // Proceed to fs.rm retry loop if V8 flags are restricted.
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    await fs.rm(tmpDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 25,
    });
  });

  it('runs schema migrations idempotently twice and creates all expected tables & indexes', async () => {
    const first = await runMigrations(db);
    const second = await runMigrations(db);

    expect(first.statementsExecuted).toBeGreaterThanOrEqual(7);
    expect(second.statementsExecuted).toBe(first.statementsExecuted);

    const tablesRes = await db.execute(
      `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC`,
    );
    const tableNames = tablesRes.rows.map((r) => String(r.name));
    for (const expected of TABLE_NAMES) {
      expect(tableNames).toContain(expected);
    }

    const indexesRes = await db.execute(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%' ORDER BY name ASC`,
    );
    const indexNames = indexesRes.rows.map((r) => String(r.name));
    expect(indexNames).toContain('idx_paper_position_owner_opened');
    expect(indexNames).toContain('idx_paper_position_open');
  });

  it('uses primary keys / indexes (no table scans) for hot queries via EXPLAIN QUERY PLAN', async () => {
    const now = Date.now();
    const fundingRangePlan = await getExplainPlan(
      db,
      `SELECT asset, venue, ts, rate_per_period, interval_hours, hourly_rate, open_interest_usd
       FROM funding_snapshot
       WHERE asset = ? AND venue = ? AND ts >= ? AND ts <= ?
       ORDER BY ts ASC`,
      ['SOL', 'hyperliquid', now - 7 * 86_400_000, now],
    );
    expect(fundingRangePlan.join(' | ')).toMatch(/SEARCH funding_snapshot USING PRIMARY KEY/i);
    expect(fundingRangePlan.join(' | ')).not.toMatch(/\bSCAN\b/i);

    const latestQuotePlan = await getExplainPlan(
      db,
      `SELECT asset, size_usd, side, ts, in_amount, out_amount, fee_bps, router, mid_price, cost_bps
       FROM quote_snapshot
       WHERE asset = ? AND size_usd = ? AND side = ?
       ORDER BY ts DESC
       LIMIT 1`,
      ['SOL', 10000, 'buy'],
    );
    expect(latestQuotePlan.join(' | ')).toMatch(/SEARCH quote_snapshot USING PRIMARY KEY/i);
    expect(latestQuotePlan.join(' | ')).not.toMatch(/\bSCAN\b/i);

    const percentilePlan = await getExplainPlan(
      db,
      `SELECT COUNT(*) AS sample_count
       FROM funding_snapshot
       WHERE asset = ? AND venue = ? AND ts >= ? AND ts <= ?`,
      ['SOL', 'hyperliquid', now - 30 * 86_400_000, now],
    );
    expect(percentilePlan.join(' | ')).toMatch(/SEARCH funding_snapshot USING PRIMARY KEY/i);
    expect(percentilePlan.join(' | ')).not.toMatch(/\bSCAN\b/i);

    const ownerPositionsPlan = await getExplainPlan(
      db,
      `SELECT id FROM paper_position WHERE owner_id = ? ORDER BY opened_at DESC`,
      ['user-a'],
    );
    expect(ownerPositionsPlan.join(' | ')).toMatch(
      /SEARCH paper_position USING .*idx_paper_position_owner_opened/i,
    );
    expect(ownerPositionsPlan.join(' | ')).not.toMatch(/\bSCAN\b/i);

    const openPositionsPlan = await getExplainPlan(
      db,
      `SELECT id FROM paper_position WHERE closed_at IS NULL`,
      [],
    );
    expect(openPositionsPlan.join(' | ')).toMatch(
      /SEARCH paper_position USING .*idx_paper_position_open/i,
    );
    expect(openPositionsPlan.join(' | ')).not.toMatch(/\bSCAN\b/i);

    const paperFundingPlan = await getExplainPlan(
      db,
      `SELECT position_id, ts FROM paper_funding WHERE position_id = ? ORDER BY ts ASC`,
      ['pos-1'],
    );
    expect(paperFundingPlan.join(' | ')).toMatch(/SEARCH paper_funding USING PRIMARY KEY/i);
    expect(paperFundingPlan.join(' | ')).not.toMatch(/\bSCAN\b/i);

    const matrixPlan = await getExplainPlan(
      db,
      `SELECT updated_at, payload_json FROM matrix_snapshot WHERE id = 1`,
      [],
    );
    expect(matrixPlan.join(' | ')).toMatch(/SEARCH matrix_snapshot USING INTEGER PRIMARY KEY/i);
    expect(matrixPlan.join(' | ')).not.toMatch(/\bSCAN\b/i);
  });

  it('upserts, queries by range, retrieves latest, and computes 30-day funding percentiles', async () => {
    const hourMs = 3_600_000;
    const nowTs = 1_750_000_000_000;

    // Empty window returns null percentile
    const emptyPct = await computeFundingPercentile30d(
      db,
      'SOL',
      'hyperliquid',
      0.0000125,
      nowTs,
    );
    expect(emptyPct.percentile).toBeNull();
    expect(emptyPct.sampleCount).toBe(0);

    // Insert 100 hourly points within last 30d with rates 1..100 (scaled by 1e-6)
    // plus 1 stale point older than 30d (31 days ago) that MUST be excluded.
    const rows: FundingSnapshotRow[] = [];
    for (let i = 1; i <= 100; i++) {
      const rate = i * 1e-6;
      rows.push({
        asset: 'SOL',
        venue: 'hyperliquid',
        ts: nowTs - (100 - i) * hourMs,
        ratePerPeriod: rate,
        intervalHours: 1,
        hourlyRate: rate,
        openInterestUsd: 150_000_000 + i * 1_000,
      });
    }

    // Stale outlier outside 30-day window (31 days old)
    rows.push({
      asset: 'SOL',
      venue: 'hyperliquid',
      ts: nowTs - 31 * 24 * hourMs,
      ratePerPeriod: 0.99,
      intervalHours: 1,
      hourlyRate: 0.99,
      openInterestUsd: 100_000_000,
    });

    // Different venue row to ensure venue isolation
    rows.push({
      asset: 'SOL',
      venue: 'binance',
      ts: nowTs,
      ratePerPeriod: 0.0008,
      intervalHours: 8,
      hourlyRate: 0.0001,
      openInterestUsd: 300_000_000,
    });

    const affected = await upsertFundingSnapshots(db, rows);
    expect(affected).toBe(102);

    // Upsert update on an existing primary key replaces cleanly without duplicating
    await upsertFundingSnapshots(db, [
      {
        asset: 'SOL',
        venue: 'hyperliquid',
        ts: nowTs,
        ratePerPeriod: 100 * 1e-6,
        intervalHours: 1,
        hourlyRate: 100 * 1e-6,
        openInterestUsd: 222_000_000,
      },
    ]);

    const latest = await getLatestFunding(db, 'SOL', 'hyperliquid');
    expect(latest).not.toBeNull();
    expect(latest?.ts).toBe(nowTs);
    expect(latest?.openInterestUsd).toBe(222_000_000);

    const missingLatest = await getLatestFunding(db, 'WIF', 'bybit');
    expect(missingLatest).toBeNull();

    const range = await getFundingRange(
      db,
      'SOL',
      'hyperliquid',
      nowTs - 10 * hourMs,
      nowTs,
    );
    expect(range).toHaveLength(11);
    expect(range[0]?.ts).toBe(nowTs - 10 * hourMs);
    expect(range[10]?.ts).toBe(nowTs);

    // 30d percentile checks (100 in-window rows: 1e-6 .. 100e-6; 31d-old outlier excluded)
    const pctLow = await computeFundingPercentile30d(db, 'SOL', 'hyperliquid', 0, nowTs);
    expect(pctLow.sampleCount).toBe(100);
    expect(pctLow.percentile).toBe(0);

    const pctHigh = await computeFundingPercentile30d(db, 'SOL', 'hyperliquid', 200e-6, nowTs);
    expect(pctHigh.sampleCount).toBe(100);
    expect(pctHigh.percentile).toBe(100);

    const pct96 = await computeFundingPercentile30d(db, 'SOL', 'hyperliquid', 96e-6, nowTs);
    expect(pct96.sampleCount).toBe(100);
    expect(pct96.percentile).toBeCloseTo(95.5, 6);

    // Flat constant funding distribution must report 50th percentile (not 100th / false squeeze)
    const flatRows: FundingSnapshotRow[] = Array.from({ length: 24 }, (_, idx) => ({
      asset: 'JUP',
      venue: 'hyperliquid',
      ts: nowTs - idx * hourMs,
      ratePerPeriod: 0.0000125,
      intervalHours: 1,
      hourlyRate: 0.0000125,
      openInterestUsd: 20_000_000,
    }));
    await upsertFundingSnapshots(db, flatRows);
    const flatPct = await computeFundingPercentile30d(
      db,
      'JUP',
      'hyperliquid',
      0.0000125,
      nowTs,
    );
    expect(flatPct.sampleCount).toBe(24);
    expect(flatPct.percentile).toBeCloseTo(50, 6);
  });

  it('upserts and fetches latest Jupiter quote snapshots accurately', async () => {
    const q1: QuoteSnapshotRow = {
      asset: 'SOL',
      sizeUsd: 10000,
      side: 'buy',
      ts: 1_750_000_000_000,
      inAmount: '10000000000',
      outAmount: '66600000000',
      feeBps: 5,
      router: 'iris',
      midPrice: 150.0,
      costBps: 9.0,
    };
    const q2: QuoteSnapshotRow = {
      ...q1,
      ts: 1_750_000_120_000,
      outAmount: '66580000000',
      costBps: 12.0,
    };
    const qSell: QuoteSnapshotRow = {
      asset: 'SOL',
      sizeUsd: 10000,
      side: 'sell',
      ts: 1_750_000_120_000,
      inAmount: '66666666667',
      outAmount: '9989000000',
      feeBps: 5,
      router: 'jupiter-v2',
      midPrice: 150.0,
      costBps: 11.0,
    };

    const count = await upsertQuoteSnapshots(db, [q1, q2, qSell]);
    expect(count).toBe(3);

    const latestBuy = await getLatestQuote(db, 'SOL', 10000, 'buy');
    expect(latestBuy).toEqual(q2);

    const latestSell = await getLatestQuote(db, 'SOL', 10000, 'sell');
    expect(latestSell).toEqual(qSell);

    const missing = await getLatestQuote(db, 'BONK', 50000, 'buy');
    expect(missing).toBeNull();
  });

  it('persists and overwrites the single-row matrix_snapshot fallback', async () => {
    expect(await getLatestMatrixSnapshot(db)).toBeNull();

    const payload1: MatrixSnapshotPayload = {
      updatedAt: 1_750_000_000_000,
      stale: false,
      assets: {
        SOL: {
          symbol: 'SOL',
          spotMidPrice: 150.25,
          perpMarkPrice: 150.3,
          perpOraclePrice: 150.28,
          basisBps: 3.33,
          openInterestUsd: 185_000_000,
          oiChange24hPct: 4.2,
          fundingPercentile30d: 62.5,
          marginTiers: [{ lowerBoundUsd: 0, maxLeverage: 20, maintenanceMarginRate: 0.025 }],
          updatedAt: 1_750_000_000_000,
        },
      },
      quotes: {},
      venues: {},
      verdicts: {},
    };

    await saveMatrixSnapshot(db, payload1.updatedAt, payload1);
    const loaded1 = await getLatestMatrixSnapshot(db);
    expect(loaded1).toEqual({ updatedAt: payload1.updatedAt, payload: payload1 });

    const payload2: MatrixSnapshotPayload = {
      ...payload1,
      updatedAt: 1_750_000_060_000,
      stale: true,
    };
    await saveMatrixSnapshot(db, payload2.updatedAt, payload2);

    const loaded2 = await getLatestMatrixSnapshot(db);
    expect(loaded2).toEqual({ updatedAt: payload2.updatedAt, payload: payload2 });

    const rowCount = await db.execute('SELECT COUNT(*) AS cnt FROM matrix_snapshot');
    expect(Number(rowCount.rows[0]?.cnt)).toBe(1);
  });

  it('enforces multi-user paper_position isolation, idempotent paper_funding accrual, and atomic close', async () => {
    const openedA1 = await createPaperPosition(db, {
      ownerId: 'user-a',
      asset: 'SOL',
      sizeUsd: 10_000,
      leverage: 2,
      openedAt: 1_750_000_000_000,
      entrySpot: 150.0,
      entryPerp: 150.1,
      entryCostUsd: 16.5,
    });
    const openedA2 = await createPaperPosition(db, {
      ownerId: 'user-a',
      asset: 'JUP',
      sizeUsd: 1_000,
      leverage: 3,
      openedAt: 1_750_000_010_000,
      entrySpot: 1.02,
      entryPerp: 1.021,
      entryCostUsd: 3.1,
    });
    const openedB1 = await createPaperPosition(db, {
      ownerId: 'user-b',
      asset: 'WIF',
      sizeUsd: 50_000,
      leverage: 2,
      openedAt: 1_750_000_020_000,
      entrySpot: 2.5,
      entryPerp: 2.51,
      entryCostUsd: 92.0,
    });
    const openedAnon = await createPaperPosition(db, {
      asset: 'BONK',
      sizeUsd: 1_000,
      leverage: 2,
      openedAt: 1_750_000_005_000,
      entrySpot: 0.000025,
      entryPerp: 0.0000251,
      entryCostUsd: 4.5,
    });

    expect(openedAnon.ownerId).toBe('anonymous');

    // User A sees only User A's positions, newest first
    const userAPositions = await listPaperPositionsByOwner(db, 'user-a');
    expect(userAPositions.map((p) => p.id)).toEqual([openedA2.id, openedA1.id]);

    // User B sees only User B's position
    const userBPositions = await listPaperPositionsByOwner(db, 'user-b');
    expect(userBPositions.map((p) => p.id)).toEqual([openedB1.id]);

    // Owner-scoped lookup blocks cross-user read
    expect(await getPaperPosition(db, openedB1.id, 'user-a')).toBeNull();
    expect(await getPaperPosition(db, openedB1.id, 'user-b')).toEqual(openedB1);
    expect(await getPaperPosition(db, openedB1.id)).toEqual(openedB1);

    // User A CANNOT close User B's position
    const crossClose = await closePaperPosition(db, openedB1.id, 'user-a', {
      closedAt: 1_750_000_100_000,
      exitSpot: 2.6,
      exitPerp: 2.6,
      exitCostUsd: 90.0,
    });
    expect(crossClose).toBeNull();

    // All 4 positions are still open
    const allOpenBefore = await listOpenPaperPositions(db);
    expect(allOpenBefore).toHaveLength(4);

    // Idempotent funding accrual on position A1
    const fundingRows: PaperFundingRow[] = [
      {
        positionId: openedA1.id,
        ts: 1_750_003_600_000,
        hourlyRate: 0.0000125,
        amountUsd: 0.125,
      },
      {
        positionId: openedA1.id,
        ts: 1_750_007_200_000,
        hourlyRate: 0.000015,
        amountUsd: 0.15,
      },
    ];
    const insertedFirst = await insertPaperFundingIdempotent(db, fundingRows);
    expect(insertedFirst).toBe(2);

    // Re-inserting same (positionId, ts) with different amount must be ignored cleanly
    const insertedDuplicate = await insertPaperFundingIdempotent(db, [
      {
        positionId: openedA1.id,
        ts: 1_750_003_600_000,
        hourlyRate: 0.999,
        amountUsd: 9999,
      },
      {
        positionId: openedA1.id,
        ts: 1_750_010_800_000,
        hourlyRate: 0.00001,
        amountUsd: 0.1,
      },
    ]);
    expect(insertedDuplicate).toBe(1);

    const accruedA1 = await getPaperFundingForPosition(db, openedA1.id);
    expect(accruedA1).toHaveLength(3);
    expect(accruedA1[0]?.amountUsd).toBe(0.125); // Original value preserved
    expect(accruedA1[2]?.amountUsd).toBe(0.1);
    expect(await getPaperFundingForPosition(db, openedB1.id)).toEqual([]);

    // User A closes their own position A1
    const closedA1 = await closePaperPosition(db, openedA1.id, 'user-a', {
      closedAt: 1_750_014_400_000,
      exitSpot: 152.0,
      exitPerp: 152.05,
      exitCostUsd: 16.5,
    });
    expect(closedA1).not.toBeNull();
    expect(closedA1?.closedAt).toBe(1_750_014_400_000);
    expect(closedA1?.exitSpot).toBe(152.0);
    expect(closedA1?.exitPerp).toBe(152.05);
    expect(closedA1?.exitCostUsd).toBe(16.5);

    // Double-close on already closed position returns null
    const doubleClose = await closePaperPosition(db, openedA1.id, 'user-a', {
      closedAt: 1_750_018_000_000,
      exitSpot: 155.0,
      exitPerp: 155.0,
      exitCostUsd: 16.5,
    });
    expect(doubleClose).toBeNull();

    // Open positions list now excludes closed A1
    const openAfter = await listOpenPaperPositions(db);
    expect(openAfter.map((p) => p.id)).not.toContain(openedA1.id);
    expect(openAfter).toHaveLength(3);
  });

  it('throws a clear error when TURSO_DATABASE_URL is missing and no explicit url is provided', () => {
    const prevUrl = process.env.TURSO_DATABASE_URL;
    process.env.TURSO_DATABASE_URL = '';
    try {
      expect(() => createDbClient()).toThrow(/TURSO_DATABASE_URL/);
    } finally {
      if (prevUrl === undefined) {
        delete process.env.TURSO_DATABASE_URL;
      } else {
        process.env.TURSO_DATABASE_URL = prevUrl;
      }
    }
  });
});
