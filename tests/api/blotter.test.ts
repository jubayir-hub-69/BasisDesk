import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import v8 from 'node:v8';
import vm from 'node:vm';
import type { Client } from '@libsql/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDbClient,
  getPaperFundingForPosition,
  insertPaperFundingIdempotent,
  runMigrations,
} from '@/lib/db';
import {
  computeShortLiquidationPriceRiseFraction,
  DEFAULT_PERP_SLIPPAGE,
  HYPERLIQUID_TAKER_FEE,
} from '@/lib/math';
import { REDIS_KEYS } from '@/lib/redis';
import {
  BLOTTER_SESSION_COOKIE_NAME,
  BLOTTER_SESSION_MAX_AGE_SECONDS,
  resolveBlotterOwner,
} from '@/lib/server/session';
import {
  closePaperPositionWithReconciliation,
  computeSideFrictionUsd,
} from '@/lib/server/blotter-service';
import type {
  AssetSymbol,
  FundingSnapshotRow,
  MatrixSnapshotPayload,
  QuoteSnapshotRow,
  StandardSizeUsd,
} from '@/lib/types';

interface FakeRedisController {
  status: string;
  kv: Map<string, string>;
  failGet: boolean;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<string>;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
  pipeline(): {
    lpush: () => unknown;
    ltrim: () => unknown;
    exec: () => Promise<[Error | null, unknown][]>;
  };
}

function createFakeRedis(): FakeRedisController {
  const controller: FakeRedisController = {
    status: 'ready',
    kv: new Map<string, string>(),
    failGet: false,
    async get(key: string): Promise<string | null> {
      if (controller.failGet) {
        throw new Error('Redis GET failed (simulated outage)');
      }
      return controller.kv.get(key) ?? null;
    },
    async set(key: string, value: string): Promise<string> {
      controller.kv.set(key, value);
      return 'OK';
    },
    async lrange(): Promise<string[]> {
      return [];
    },
    pipeline() {
      return {
        lpush: () => undefined,
        ltrim: () => undefined,
        exec: async () => [],
      };
    },
  };
  return controller;
}

const mockState: {
  redis: FakeRedisController;
  db: Client | null;
  dbDown: boolean;
  fundingHistoryMock: ReturnType<
    typeof vi.fn<
      (
        asset: AssetSymbol,
        startTimeMs: number,
        endTimeMs?: number,
        redis?: unknown,
      ) => Promise<FundingSnapshotRow[]>
    >
  >;
} = {
  redis: createFakeRedis(),
  db: null,
  dbDown: false,
  fundingHistoryMock: vi.fn<
    (
      asset: AssetSymbol,
      startTimeMs: number,
      endTimeMs?: number,
      redis?: unknown,
    ) => Promise<FundingSnapshotRow[]>
  >(),
};

vi.mock('@/lib/redis', async () => {
  const actual = await vi.importActual<typeof import('@/lib/redis')>('@/lib/redis');
  return {
    ...actual,
    getRedisClient: () => mockState.redis,
  };
});

vi.mock('@/lib/db', async () => {
  const actual = await vi.importActual<typeof import('@/lib/db')>('@/lib/db');
  return {
    ...actual,
    getDbClient: () => {
      if (mockState.dbDown || !mockState.db) {
        throw new Error('Turso connection failed (simulated outage)');
      }
      return mockState.db;
    },
  };
});

vi.mock('@/lib/clients/hyperliquid', async () => {
  const actual = await vi.importActual<typeof import('@/lib/clients/hyperliquid')>(
    '@/lib/clients/hyperliquid',
  );
  return {
    ...actual,
    fetchHyperliquidFundingHistory: (
      asset: AssetSymbol,
      startTimeMs: number,
      endTimeMs?: number,
      redis?: unknown,
    ) => mockState.fundingHistoryMock(asset, startTimeMs, endTimeMs, redis),
  };
});

import * as positionsRoute from '@/app/api/blotter/positions/route';
import * as closeRoute from '@/app/api/blotter/positions/[id]/close/route';
import * as reconcileRoute from '@/app/api/blotter/positions/[id]/reconcile/route';

function makeQuote(
  asset: AssetSymbol,
  sizeUsd: StandardSizeUsd,
  side: 'buy' | 'sell',
  midPrice: number,
  costBps: number,
  ts: number,
  feeBps: number | null = 10,
): QuoteSnapshotRow {
  return {
    asset,
    sizeUsd,
    side,
    ts,
    inAmount: String(sizeUsd * 1_000_000),
    outAmount: String(Math.round((sizeUsd / midPrice) * 1_000_000_000)),
    feeBps,
    router: 'metis',
    midPrice,
    costBps,
  };
}

function makeMatrixPayload(
  updatedAt: number,
  overrides?: {
    solSpot?: number;
    solPerp?: number;
    solBuyBps10k?: number;
    solSellBps10k?: number;
    solPerpSlippageBps10k?: number;
    omitSolBuyQuote?: boolean;
    omitSolSellQuote?: boolean;
  },
): MatrixSnapshotPayload {
  const solSpot = overrides?.solSpot ?? 150.0;
  const solPerp = overrides?.solPerp ?? 150.3;
  const solBuyBps10k = overrides?.solBuyBps10k ?? 12.0;
  const solSellBps10k = overrides?.solSellBps10k ?? 15.0;
  const solPerpSlippageBps10k = overrides?.solPerpSlippageBps10k ?? 3.0;

  return {
    updatedAt,
    stale: false,
    dataSource: 'redis',
    assets: {
      SOL: {
        symbol: 'SOL',
        spotMidPrice: solSpot,
        perpMarkPrice: solPerp,
        perpOraclePrice: solPerp - 0.02,
        basisBps: ((solPerp - solSpot) / solSpot) * 10_000,
        openInterestUsd: 215_000_000,
        oiChange1hPct: 0.5,
        oiChange24hPct: 4.1,
        fundingPercentile30d: 62.5,
        marginTiers: [
          { lowerBoundUsd: 0, maxLeverage: 20, maintenanceMarginRate: 0.025 },
          { lowerBoundUsd: 500_000, maxLeverage: 10, maintenanceMarginRate: 0.05 },
        ],
        perpSlippageBpsBySize: {
          1000: 1.5,
          10000: solPerpSlippageBps10k,
          50000: 6.5,
        },
        perpSlippageSource: 'orderbook',
        updatedAt,
      },
      WIF: {
        symbol: 'WIF',
        spotMidPrice: 2.0,
        perpMarkPrice: 2.01,
        perpOraclePrice: 2.008,
        basisBps: 50,
        openInterestUsd: 18_000_000,
        oiChange24hPct: 3.2,
        fundingPercentile30d: 55.0,
        marginTiers: [{ lowerBoundUsd: 0, maxLeverage: 5, maintenanceMarginRate: 0.1 }],
        updatedAt,
      },
    },
    quotes: {
      SOL: {
        1000: {
          sizeUsd: 1000,
          buy: overrides?.omitSolBuyQuote
            ? null
            : makeQuote('SOL', 1000, 'buy', solSpot, 8.0, updatedAt, 10),
          sell: overrides?.omitSolSellQuote
            ? null
            : makeQuote('SOL', 1000, 'sell', solSpot, 9.0, updatedAt, 10),
          roundTripCostBps: 17.0,
          roundTripCostUsd: 1.7,
          updatedAt,
        },
        10000: {
          sizeUsd: 10000,
          buy: overrides?.omitSolBuyQuote
            ? null
            : makeQuote('SOL', 10000, 'buy', solSpot, solBuyBps10k, updatedAt, 10),
          sell: overrides?.omitSolSellQuote
            ? null
            : makeQuote('SOL', 10000, 'sell', solSpot, solSellBps10k, updatedAt, 10),
          roundTripCostBps: solBuyBps10k + solSellBps10k,
          roundTripCostUsd: (solBuyBps10k + solSellBps10k) * 1.0,
          updatedAt,
        },
        50000: {
          sizeUsd: 50000,
          buy: overrides?.omitSolBuyQuote
            ? null
            : makeQuote('SOL', 50000, 'buy', solSpot, 24.0, updatedAt, 10),
          sell: overrides?.omitSolSellQuote
            ? null
            : makeQuote('SOL', 50000, 'sell', solSpot, 28.0, updatedAt, 10),
          roundTripCostBps: 52.0,
          roundTripCostUsd: 260.0,
          updatedAt,
        },
      },
      WIF: {
        10000: {
          sizeUsd: 10000,
          buy: makeQuote('WIF', 10000, 'buy', 2.0, 20.0, updatedAt, 10),
          sell: makeQuote('WIF', 10000, 'sell', 2.0, 22.0, updatedAt, 10),
          roundTripCostBps: 42.0,
          roundTripCostUsd: 42.0,
          updatedAt,
        },
      },
    },
    venues: {},
    verdicts: {},
  };
}

function extractCookiePair(setCookieHeader: string | null): string {
  expect(setCookieHeader).toBeTruthy();
  return setCookieHeader!.split(';')[0]!;
}

describe('Multi-User Paper Blotter API & Service', () => {
  let tmpDir: string;
  let db: Client;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'basisdesk-blotter-api-'));
    const dbPath = path.join(tmpDir, 'blotter.db');
    db = createDbClient({ url: pathToFileURL(dbPath).href });
    await runMigrations(db);
    mockState.db = db;
  });

  beforeEach(async () => {
    mockState.redis = createFakeRedis();
    mockState.db = db;
    mockState.dbDown = false;
    mockState.fundingHistoryMock.mockReset();
    mockState.fundingHistoryMock.mockResolvedValue([]);
    await db.execute('DELETE FROM paper_funding');
    await db.execute('DELETE FROM paper_position');
    await db.execute('DELETE FROM matrix_snapshot');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    db.close();
    mockState.db = null;
    (db as unknown) = undefined;
    if (process.platform === 'win32') {
      try {
        v8.setFlagsFromString('--expose_gc');
        const runGc = vm.runInNewContext('gc') as (() => void) | undefined;
        runGc?.();
      } catch {
        // Ignore if gc flag restricted.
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

  it('exports force-dynamic and nodejs runtime on all 3 blotter API routes', () => {
    for (const mod of [positionsRoute, closeRoute, reconcileRoute]) {
      expect(mod.dynamic).toBe('force-dynamic');
      expect(mod.runtime).toBe('nodejs');
    }
  });

  describe('Session isolation (session.ts)', () => {
    it('issues a secure 180-day HttpOnly SameSite=Lax cookie on first request and adds Secure on HTTPS', () => {
      const httpSession = resolveBlotterOwner(
        new Request('http://localhost:3000/api/blotter/positions'),
      );
      expect(httpSession.ownerId).toMatch(/^usr_[0-9a-f-]{36}$/);
      expect(httpSession.isNewCookie).toBe(true);
      expect(httpSession.cookieHeader).toBe(
        `${BLOTTER_SESSION_COOKIE_NAME}=${httpSession.ownerId}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${BLOTTER_SESSION_MAX_AGE_SECONDS}`,
      );

      const httpsSession = resolveBlotterOwner(
        new Request('https://basisdesk.finance/api/blotter/positions'),
      );
      expect(httpsSession.isNewCookie).toBe(true);
      expect(httpsSession.cookieHeader).toContain('; Secure');
    });

    it('reuses existing valid cookie without re-issuing Set-Cookie and rejects forged wallet cookie values', () => {
      const validUid = 'usr_550e8400-e29b-41d4-a716-446655440000';
      const reused = resolveBlotterOwner(
        new Request('http://localhost:3000/api/blotter/positions', {
          headers: { cookie: `other=1; ${BLOTTER_SESSION_COOKIE_NAME}=${validUid}` },
        }),
      );
      expect(reused).toEqual({
        ownerId: validUid,
        isNewCookie: false,
      });

      const forged = resolveBlotterOwner(
        new Request('http://localhost:3000/api/blotter/positions', {
          headers: {
            cookie: `${BLOTTER_SESSION_COOKIE_NAME}=wallet:So11111111111111111111111111111111111111112`,
          },
        }),
      );
      expect(forged.isNewCookie).toBe(true);
      expect(forged.ownerId).toMatch(/^usr_/);
    });

    it('resolves valid base58 x-basisdesk-wallet header to wallet:<pubkey> and ignores invalid wallet headers', () => {
      const pubkey = 'So11111111111111111111111111111111111111112';
      const walletSession = resolveBlotterOwner(
        new Request('http://localhost:3000/api/blotter/positions', {
          headers: { 'x-basisdesk-wallet': pubkey },
        }),
      );
      expect(walletSession).toEqual({
        ownerId: `wallet:${pubkey}`,
        isNewCookie: false,
      });

      // Invalid base58 character '0' / 'O' / too short falls back to cookie session
      const invalidWallet = resolveBlotterOwner(
        new Request('http://localhost:3000/api/blotter/positions', {
          headers: { 'x-basisdesk-wallet': 'not-a-valid-wallet-0OIl' },
        }),
      );
      expect(invalidWallet.isNewCookie).toBe(true);
      expect(invalidWallet.ownerId).toMatch(/^usr_/);
    });
  });

  describe('Cold matrix rejection & input validation (ZERO fake prices)', () => {
    it('rejects POST /api/blotter/positions with HTTP 503 MATRIX_COLD when matrix is empty', async () => {
      const res = await positionsRoute.POST(
        new Request('http://localhost:3000/api/blotter/positions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ asset: 'SOL', sizeUsd: 10000, leverage: 2 }),
        }),
      );
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(body.code).toBe('MATRIX_COLD');

      const rows = await db.execute('SELECT COUNT(*) AS cnt FROM paper_position');
      expect(Number(rows.rows[0]?.cnt)).toBe(0);
    });

    it('rejects POST /api/blotter/positions with HTTP 503 MATRIX_COLD when Jupiter buy quote is missing', async () => {
      const payload = makeMatrixPayload(Date.now(), { omitSolBuyQuote: true });
      mockState.redis.kv.set(REDIS_KEYS.CARRY_MATRIX, JSON.stringify(payload));

      const res = await positionsRoute.POST(
        new Request('http://localhost:3000/api/blotter/positions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ asset: 'SOL', sizeUsd: 10000, leverage: 2 }),
        }),
      );
      const body = await res.json();
      expect(res.status).toBe(503);
      expect(body.code).toBe('MATRIX_COLD');
    });

    it('validates Zod input bounds and rejects invalid JSON/asset/size/leverage with HTTP 400', async () => {
      const badJsonRes = await positionsRoute.POST(
        new Request('http://localhost:3000/api/blotter/positions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{invalid-json',
        }),
      );
      expect(badJsonRes.status).toBe(400);

      for (const badBody of [
        { asset: 'DOGE', sizeUsd: 10000, leverage: 2 },
        { asset: 'SOL', sizeUsd: 50, leverage: 2 },
        { asset: 'SOL', sizeUsd: 1_500_000, leverage: 2 },
        { asset: 'SOL', sizeUsd: 10000, leverage: 0.5 },
        { asset: 'SOL', sizeUsd: 10000, leverage: 6 },
      ]) {
        const res = await positionsRoute.POST(
          new Request('http://localhost:3000/api/blotter/positions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(badBody),
          }),
        );
        const body = await res.json();
        expect(res.status).toBe(400);
        expect(body.code).toBe('INVALID_INPUT');
      }
    });
  });

  describe('Friction math, live PnL, and liquidation headroom', () => {
    it('computes exact 1-way buy/sell friction without double-counting Jupiter feeBps', () => {
      const payload = makeMatrixPayload(Date.now(), {
        solBuyBps10k: 12.0,
        solSellBps10k: 15.0,
        solPerpSlippageBps10k: 3.0,
      });

      const entry = computeSideFrictionUsd({
        matrix: payload,
        asset: 'SOL',
        sizeUsd: 10_000,
        side: 'buy',
      });
      expect(entry).not.toBeNull();
      // Spot buy: 12 bps of $10,000 = $12.00 (Jupiter reported feeBps=10 is NOT added!)
      // Perp 1-way: (0.00045 + 0.0003) * 10,000 = $4.50 + $3.00 = $7.50
      expect(entry!.spotCostUsd).toBeCloseTo(12.0, 8);
      expect(entry!.perpFeeUsd).toBeCloseTo(10_000 * HYPERLIQUID_TAKER_FEE, 8);
      expect(entry!.perpSlippageUsd).toBeCloseTo(3.0, 8);
      expect(entry!.totalCostUsd).toBeCloseTo(19.5, 8);
      expect(entry!.feeIncludedInQuote).toBe(true);
      expect(entry!.reportedJupiterFeeBps).toBe(10);

      // WIF has no perpSlippageBpsBySize -> falls back explicitly to DEFAULT_PERP_SLIPPAGE (2 bps)
      const wifExit = computeSideFrictionUsd({
        matrix: payload,
        asset: 'WIF',
        sizeUsd: 10_000,
        side: 'sell',
      });
      expect(wifExit).not.toBeNull();
      expect(wifExit!.perpSlippageSource).toBe('assumption_2bps');
      expect(wifExit!.perpSlippageRate).toBe(DEFAULT_PERP_SLIPPAGE);
      // 22 bps spot ($22) + (4.5 + 2.0) bps perp ($6.50) = $28.50
      expect(wifExit!.totalCostUsd).toBeCloseTo(28.5, 8);
    });

    it('opens position with real matrix quotes/costs and computes live basis PnL, net PnL, ROC, and liquidation math', async () => {
      const openTs = Date.now() - 3_600_000;
      const entryMatrix = makeMatrixPayload(openTs, {
        solSpot: 150.0,
        solPerp: 150.3,
        solBuyBps10k: 12.0,
        solSellBps10k: 15.0,
        solPerpSlippageBps10k: 3.0,
      });
      mockState.redis.kv.set(REDIS_KEYS.CARRY_MATRIX, JSON.stringify(entryMatrix));

      // Open $10,000 SOL 2x position
      const openRes = await positionsRoute.POST(
        new Request('http://localhost:3000/api/blotter/positions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ asset: 'SOL', sizeUsd: 10_000, leverage: 2 }),
        }),
      );
      const openBody = await openRes.json();
      expect(openRes.status).toBe(201);
      expect(openRes.headers.get('cache-control')).toBe('no-store');
      const cookiePair = extractCookiePair(openRes.headers.get('set-cookie'));

      const posId: string = openBody.position.id;
      expect(openBody.position.entrySpot).toBe(150.0);
      expect(openBody.position.entryPerp).toBe(150.3);
      expect(openBody.position.entryCostUsd).toBeCloseTo(19.5, 8);
      expect(openBody.position.capitalRequiredUsd).toBe(15_000);

      // Update live market prices: spot rises +10% (150 -> 165), perp rises +10.2% (150.3 -> 165.6306)
      const liveMatrix = makeMatrixPayload(Date.now(), {
        solSpot: 165.0,
        solPerp: 165.6306,
        solBuyBps10k: 12.0,
        solSellBps10k: 15.0,
        solPerpSlippageBps10k: 3.0,
      });
      mockState.redis.kv.set(REDIS_KEYS.CARRY_MATRIX, JSON.stringify(liveMatrix));

      // Seed 1 accrued funding row (+$4.25)
      await insertPaperFundingIdempotent(db, [
        {
          positionId: posId,
          ts: openTs + 1_800_000,
          hourlyRate: 0.000425,
          amountUsd: 4.25,
        },
      ]);

      const listRes = await positionsRoute.GET(
        new Request('http://localhost:3000/api/blotter/positions', {
          headers: { cookie: cookiePair },
        }),
      );
      const listBody = await listRes.json();
      expect(listRes.status).toBe(200);
      expect(listRes.headers.get('set-cookie')).toBeNull();
      expect(listBody.positions).toHaveLength(1);

      const p = listBody.positions[0];
      // spotPnl = 10000 * ((165 - 150) / 150) = +1000
      // perpPnl = 10000 * ((150.3 - 165.6306) / 150.3) = -1020
      // basisPnl = -20
      // estimatedExitCostUsd = 15 bps ($15) + 7.5 bps ($7.50) = $22.50
      // netPnlUsd = -20 + 4.25 - 19.5 - 22.5 = -57.75
      expect(p.spotPnlUsd).toBeCloseTo(1000, 6);
      expect(p.perpPnlUsd).toBeCloseTo(-1020, 6);
      expect(p.basisPnlUsd).toBeCloseTo(-20, 6);
      expect(p.accruedFundingUsd).toBeCloseTo(4.25, 8);
      expect(p.fundingPrintCount).toBe(1);
      expect(p.estimatedExitCostUsd).toBeCloseTo(22.5, 8);
      expect(p.netPnlUsd).toBeCloseTo(-57.75, 6);
      expect(p.returnPct).toBeCloseTo((-57.75 / 15_000) * 100, 6);

      // Liquidation math from live SOL tier (m = 0.025, L = 2)
      const expectedXLiq = computeShortLiquidationPriceRiseFraction(2, 0.025);
      const expectedLiqPrice = 150.3 * (1 + expectedXLiq);
      const expectedDistPct = ((expectedLiqPrice - 165.6306) / 165.6306) * 100;
      expect(p.liquidationRisePct).toBeCloseTo(expectedXLiq * 100, 6);
      expect(p.liquidationPrice).toBeCloseTo(expectedLiqPrice, 6);
      expect(p.distanceToLiqPct).toBeCloseTo(expectedDistPct, 6);

      // Summary check
      expect(listBody.summary.openCount).toBe(1);
      expect(listBody.summary.closedCount).toBe(0);
      expect(listBody.summary.totalNotionalUsd).toBe(10_000);
      expect(listBody.summary.totalAccruedFundingUsd).toBeCloseTo(4.25, 8);
      expect(listBody.summary.totalNetPnlUsd).toBeCloseTo(-57.75, 6);
    });
  });

  describe('Multi-user owner isolation', () => {
    it('strictly prevents User B (cookie or wallet) from viewing, reconciling, or closing User A positions', async () => {
      mockState.redis.kv.set(REDIS_KEYS.CARRY_MATRIX, JSON.stringify(makeMatrixPayload(Date.now())));

      // User A opens a position
      const openResA = await positionsRoute.POST(
        new Request('http://localhost:3000/api/blotter/positions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ asset: 'WIF', sizeUsd: 5_000, leverage: 5 }),
        }),
      );
      expect(openResA.status).toBe(201);
      const cookieA = extractCookiePair(openResA.headers.get('set-cookie'));
      const posA = (await openResA.json()).position;

      // Verify WIF live flat 10% MM tier at 5x -> x_liq = 1.2 / 1.1 - 1 = 9.0909...%
      expect(posA.maintenanceMarginRate).toBe(0.1);
      expect(posA.liquidationRisePct).toBeCloseTo(((1 + 1 / 5) / 1.1 - 1) * 100, 6);

      // User B (fresh cookie user) lists positions -> sees 0 positions
      const listResB = await positionsRoute.GET(
        new Request('http://localhost:3000/api/blotter/positions'),
      );
      const cookieB = extractCookiePair(listResB.headers.get('set-cookie'));
      const listBodyB = await listResB.json();
      expect(listResB.status).toBe(200);
      expect(listBodyB.positions).toEqual([]);
      expect(listBodyB.summary.openCount).toBe(0);

      // User B attempts to reconcile User A's position -> 403 FORBIDDEN
      const reconcileB = await reconcileRoute.POST(
        new Request(`http://localhost:3000/api/blotter/positions/${posA.id}/reconcile`, {
          method: 'POST',
          headers: { cookie: cookieB },
        }),
        { params: Promise.resolve({ id: posA.id }) },
      );
      expect(reconcileB.status).toBe(403);
      expect((await reconcileB.json()).code).toBe('FORBIDDEN');

      // User B attempts to close User A's position -> 403 FORBIDDEN
      const closeB = await closeRoute.POST(
        new Request(`http://localhost:3000/api/blotter/positions/${posA.id}/close`, {
          method: 'POST',
          headers: { cookie: cookieB },
        }),
        { params: Promise.resolve({ id: posA.id }) },
      );
      expect(closeB.status).toBe(403);
      expect((await closeB.json()).code).toBe('FORBIDDEN');

      // Wallet User C also cannot see or close User A's position
      const walletHeader = {
        'x-basisdesk-wallet': '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
      };
      const listWalletC = await positionsRoute.GET(
        new Request('http://localhost:3000/api/blotter/positions', { headers: walletHeader }),
      );
      const listWalletCBody = await listWalletC.json();
      expect(listWalletCBody.ownerId).toBe(
        'wallet:7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
      );
      expect(listWalletCBody.positions).toEqual([]);

      const closeWalletC = await closeRoute.POST(
        new Request(`http://localhost:3000/api/blotter/positions/${posA.id}/close`, {
          method: 'POST',
          headers: walletHeader,
        }),
        { params: Promise.resolve({ id: posA.id }) },
      );
      expect(closeWalletC.status).toBe(403);

      // User A still sees their open position untouched
      const listResA = await positionsRoute.GET(
        new Request('http://localhost:3000/api/blotter/positions', {
          headers: { cookie: cookieA },
        }),
      );
      const listBodyA = await listResA.json();
      expect(listBodyA.positions).toHaveLength(1);
      expect(listBodyA.positions[0].id).toBe(posA.id);
      expect(listBodyA.positions[0].closedAt).toBeNull();
    });
  });

  describe('Hyperliquid funding reconciliation & atomic close', () => {
    it('reconciles settled Hyperliquid prints, reports exact pre/post discrepancy, and is idempotent', async () => {
      const nowMs = Date.now();
      mockState.redis.kv.set(REDIS_KEYS.CARRY_MATRIX, JSON.stringify(makeMatrixPayload(nowMs)));

      const openRes = await positionsRoute.POST(
        new Request('http://localhost:3000/api/blotter/positions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ asset: 'SOL', sizeUsd: 10_000, leverage: 3 }),
        }),
      );
      const cookie = extractCookiePair(openRes.headers.get('set-cookie'));
      const pos = (await openRes.json()).position;

      // Backdate opened_at by 4 hours so 3 hourly settled prints fall inside [openedAt, now]
      const openedAt = nowMs - 4 * 3_600_000;
      await db.execute({
        sql: 'UPDATE paper_position SET opened_at = ? WHERE id = ?',
        args: [openedAt, pos.id],
      });

      const t1 = openedAt + 1 * 3_600_000;
      const t2 = openedAt + 2 * 3_600_000;
      const t3 = openedAt + 3 * 3_600_000;

      // Pre-seed print t1 as already accrued by background collector ($10,000 * 0.0001 = $1.00)
      await insertPaperFundingIdempotent(db, [
        {
          positionId: pos.id,
          ts: t1,
          hourlyRate: 0.0001,
          amountUsd: 1.0,
        },
      ]);

      // Hyperliquid returns 3 settled prints: t1 (+$1.00), t2 (+$2.50), t3 (-$0.50 negative funding!)
      // Plus 1 out-of-window print BEFORE openedAt that must be ignored!
      const settledPrints: FundingSnapshotRow[] = [
        {
          asset: 'SOL',
          venue: 'hyperliquid',
          ts: openedAt - 3_600_000,
          ratePerPeriod: 0.0009,
          intervalHours: 1,
          hourlyRate: 0.0009,
          openInterestUsd: null,
        },
        {
          asset: 'SOL',
          venue: 'hyperliquid',
          ts: t1,
          ratePerPeriod: 0.0001,
          intervalHours: 1,
          hourlyRate: 0.0001,
          openInterestUsd: null,
        },
        {
          asset: 'SOL',
          venue: 'hyperliquid',
          ts: t2,
          ratePerPeriod: 0.00025,
          intervalHours: 1,
          hourlyRate: 0.00025,
          openInterestUsd: null,
        },
        {
          asset: 'SOL',
          venue: 'hyperliquid',
          ts: t3,
          ratePerPeriod: -0.00005,
          intervalHours: 1,
          hourlyRate: -0.00005,
          openInterestUsd: null,
        },
      ];
      mockState.fundingHistoryMock.mockResolvedValue(settledPrints);

      // 1st reconcile: syncs t2 (+2.50) and t3 (-0.50) -> net +2.00 newly synced, total $3.00
      const recRes1 = await reconcileRoute.POST(
        new Request(`http://localhost:3000/api/blotter/positions/${pos.id}/reconcile`, {
          method: 'POST',
          headers: { cookie },
        }),
        { params: Promise.resolve({ id: pos.id }) },
      );
      const recBody1 = await recRes1.json();
      expect(recRes1.status).toBe(200);
      expect(recRes1.headers.get('cache-control')).toBe('no-store');

      expect(recBody1.reconciliation.positionId).toBe(pos.id);
      expect(recBody1.reconciliation.asset).toBe('SOL');
      expect(recBody1.reconciliation.windowStart).toBe(openedAt);
      expect(recBody1.reconciliation.preReconcileTotalUsd).toBeCloseTo(1.0, 8);
      expect(recBody1.reconciliation.exchangeSettledTotalUsd).toBeCloseTo(3.0, 8);
      expect(recBody1.reconciliation.newlySyncedCount).toBe(2);
      expect(recBody1.reconciliation.totalSettledPrints).toBe(3);
      expect(recBody1.reconciliation.discrepancyBeforeSyncUsd).toBeCloseTo(2.0, 8);
      expect(recBody1.reconciliation.discrepancyAfterSyncUsd).toBe(0);
      expect(recBody1.reconciliation.prints).toEqual([
        { ts: t1, hourlyRate: 0.0001, amountUsd: 1.0, source: 'already_accrued' },
        { ts: t2, hourlyRate: 0.00025, amountUsd: 2.5, source: 'synced_from_hyperliquid' },
        { ts: t3, hourlyRate: -0.00005, amountUsd: -0.5, source: 'synced_from_hyperliquid' },
      ]);

      expect(recBody1.position.accruedFundingUsd).toBeCloseTo(3.0, 8);
      expect(recBody1.position.fundingPrintCount).toBe(3);

      // Confirm DB rows persisted
      const storedRows = await getPaperFundingForPosition(db, pos.id);
      expect(storedRows).toHaveLength(3);

      // 2nd reconcile: fully idempotent -> 0 newly synced, 0 discrepancy before & after
      const recRes2 = await reconcileRoute.POST(
        new Request(`http://localhost:3000/api/blotter/positions/${pos.id}/reconcile`, {
          method: 'POST',
          headers: { cookie },
        }),
        { params: Promise.resolve({ id: pos.id }) },
      );
      const recBody2 = await recRes2.json();
      expect(recRes2.status).toBe(200);
      expect(recBody2.reconciliation.newlySyncedCount).toBe(0);
      expect(recBody2.reconciliation.discrepancyBeforeSyncUsd).toBe(0);
      expect(recBody2.reconciliation.discrepancyAfterSyncUsd).toBe(0);
      expect(recBody2.reconciliation.prints.every((p: { source: string }) => p.source === 'already_accrued')).toBe(true);
    });

    it('atomically closes with Hyperliquid reconciliation, rejects double-close with 409, and serves closed PnL even when matrix is cold', async () => {
      const openTs = Date.now() - 2 * 3_600_000;
      mockState.redis.kv.set(
        REDIS_KEYS.CARRY_MATRIX,
        JSON.stringify(
          makeMatrixPayload(openTs, {
            solSpot: 150.0,
            solPerp: 150.3,
            solBuyBps10k: 12.0,
            solSellBps10k: 15.0,
            solPerpSlippageBps10k: 3.0,
          }),
        ),
      );

      const openRes = await positionsRoute.POST(
        new Request('http://localhost:3000/api/blotter/positions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ asset: 'SOL', sizeUsd: 10_000, leverage: 2 }),
        }),
      );
      const cookie = extractCookiePair(openRes.headers.get('set-cookie'));
      const pos = (await openRes.json()).position;

      await db.execute({
        sql: 'UPDATE paper_position SET opened_at = ? WHERE id = ?',
        args: [openTs, pos.id],
      });

      // Price moves at close: spot = 153 (+2% -> +$200), perp = 152.5545 (+1.5% -> -$150) => basisPnl = +$50
      const closeMatrix = makeMatrixPayload(Date.now(), {
        solSpot: 153.0,
        solPerp: 152.5545,
        solBuyBps10k: 12.0,
        solSellBps10k: 14.0,
        solPerpSlippageBps10k: 3.0,
      });
      mockState.redis.kv.set(REDIS_KEYS.CARRY_MATRIX, JSON.stringify(closeMatrix));

      // Hyperliquid settled 1 hourly funding print of 0.0005 ($5.00 on $10k)
      const fundingTs = openTs + 3_600_000;
      mockState.fundingHistoryMock.mockResolvedValue([
        {
          asset: 'SOL',
          venue: 'hyperliquid',
          ts: fundingTs,
          ratePerPeriod: 0.0005,
          intervalHours: 1,
          hourlyRate: 0.0005,
          openInterestUsd: null,
        },
      ]);

      const closeRes = await closeRoute.POST(
        new Request(`http://localhost:3000/api/blotter/positions/${pos.id}/close`, {
          method: 'POST',
          headers: { cookie },
        }),
        { params: Promise.resolve({ id: pos.id }) },
      );
      const closeBody = await closeRes.json();

      expect(closeRes.status).toBe(200);
      expect(closeRes.headers.get('cache-control')).toBe('no-store');
      expect(closeBody.reconciliation.newlySyncedCount).toBe(1);
      expect(closeBody.reconciliation.exchangeSettledTotalUsd).toBeCloseTo(5.0, 8);
      expect(closeBody.reconciliation.discrepancyAfterSyncUsd).toBe(0);

      // Exit cost: 14 bps sell ($14) + (4.5 + 3.0) bps perp ($7.50) = $21.50
      // Entry cost: $19.50
      // Net PnL: +50 (basis) + 5 (funding) - 19.50 (entry) - 21.50 (exit) = +$14.00
      const closed = closeBody.position;
      expect(closed.status).toBe('closed');
      expect(closed.closedAt).toBeTypeOf('number');
      expect(closed.exitSpot).toBe(153.0);
      expect(closed.exitPerp).toBe(152.5545);
      expect(closed.exitCostUsd).toBeCloseTo(21.5, 8);
      expect(closed.accruedFundingUsd).toBeCloseTo(5.0, 8);
      expect(closed.basisPnlUsd).toBeCloseTo(50.0, 6);
      expect(closed.netPnlUsd).toBeCloseTo(14.0, 6);
      expect(closed.returnPct).toBeCloseTo((14.0 / 15_000) * 100, 6);
      expect(closed.estimatedExitCostUsd).toBeNull();

      // Double-close must be rejected with HTTP 409 ALREADY_CLOSED
      const secondCloseRes = await closeRoute.POST(
        new Request(`http://localhost:3000/api/blotter/positions/${pos.id}/close`, {
          method: 'POST',
          headers: { cookie },
        }),
        { params: Promise.resolve({ id: pos.id }) },
      );
      expect(secondCloseRes.status).toBe(409);
      expect((await secondCloseRes.json()).code).toBe('ALREADY_CLOSED');

      // Clear matrix completely (cold) -> GET still serves closed position with exact realized PnL!
      mockState.redis.kv.clear();
      const coldListRes = await positionsRoute.GET(
        new Request('http://localhost:3000/api/blotter/positions', {
          headers: { cookie },
        }),
      );
      const coldListBody = await coldListRes.json();
      expect(coldListRes.status).toBe(200);
      expect(coldListBody.updatedAt).toBeNull();
      expect(coldListBody.stale).toBe(true);
      expect(coldListBody.positions).toHaveLength(1);
      expect(coldListBody.positions[0].netPnlUsd).toBeCloseTo(14.0, 6);
      expect(coldListBody.summary).toEqual({
        openCount: 0,
        closedCount: 1,
        totalNotionalUsd: 0,
        totalAccruedFundingUsd: 5,
        totalNetPnlUsd: expect.closeTo(14.0, 6),
      });
    });

    it('handles concurrent close attempts atomically (1 succeeds, 1 returns 409) and aborts close if Hyperliquid fails', async () => {
      mockState.redis.kv.set(REDIS_KEYS.CARRY_MATRIX, JSON.stringify(makeMatrixPayload(Date.now())));

      const openRes = await positionsRoute.POST(
        new Request('http://localhost:3000/api/blotter/positions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ asset: 'SOL', sizeUsd: 10_000, leverage: 2 }),
        }),
      );
      const cookie = extractCookiePair(openRes.headers.get('set-cookie'));
      const pos = (await openRes.json()).position;

      // If matrix is cold during close, return 503 MATRIX_COLD and keep position open
      const savedMatrix = mockState.redis.kv.get(REDIS_KEYS.CARRY_MATRIX)!;
      mockState.redis.kv.clear();
      const coldClose = await closeRoute.POST(
        new Request(`http://localhost:3000/api/blotter/positions/${pos.id}/close`, {
          method: 'POST',
          headers: { cookie },
        }),
        { params: Promise.resolve({ id: pos.id }) },
      );
      expect(coldClose.status).toBe(503);
      expect((await coldClose.json()).code).toBe('MATRIX_COLD');
      mockState.redis.kv.set(REDIS_KEYS.CARRY_MATRIX, savedMatrix);

      // If Hyperliquid throws during close, return 502 and keep position open
      mockState.fundingHistoryMock.mockRejectedValueOnce(new Error('HL 503 outage'));
      const failedClose = await closeRoute.POST(
        new Request(`http://localhost:3000/api/blotter/positions/${pos.id}/close`, {
          method: 'POST',
          headers: { cookie },
        }),
        { params: Promise.resolve({ id: pos.id }) },
      );
      expect(failedClose.status).toBe(502);
      expect((await failedClose.json()).code).toBe('HYPERLIQUID_UNAVAILABLE');

      // Now race two concurrent closes at the service layer
      mockState.fundingHistoryMock.mockResolvedValue([]);
      const settled = await Promise.allSettled([
        closePaperPositionWithReconciliation(pos.ownerId, pos.id, {
          db,
          redis: mockState.redis,
        }),
        closePaperPositionWithReconciliation(pos.ownerId, pos.id, {
          db,
          redis: mockState.redis,
        }),
      ]);

      const fulfilled = settled.filter((r) => r.status === 'fulfilled');
      const rejected = settled.filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason.status).toBe(409);

      // Missing position id -> 404
      const notFound = await closeRoute.POST(
        new Request('http://localhost:3000/api/blotter/positions/non-existent-id/close', {
          method: 'POST',
          headers: { cookie },
        }),
        { params: Promise.resolve({ id: 'non-existent-id' }) },
      );
      expect(notFound.status).toBe(404);
      expect((await notFound.json()).code).toBe('POSITION_NOT_FOUND');
    });

    it('resolves perpSlippageSource per matchedSizeUsd instead of asset-wide fallback flag', () => {
      const nowMs = Date.now();
      const matrix = makeMatrixPayload(nowMs);
      // Simulate JUP/SOL where $10k has real L2 depth (0.8 bps), $50k lacks depth (2 bps),
      // so asset-wide perpSlippageSource is 'assumption_2bps' while per-size map is exact.
      matrix.assets.SOL!.perpSlippageSource = 'assumption_2bps';
      matrix.assets.SOL!.perpSlippageBpsBySize = {
        1000: 0.4,
        10000: 0.8,
        50000: 2.0,
      };
      matrix.assets.SOL!.perpSlippageSourceBySize = {
        1000: 'orderbook',
        10000: 'orderbook',
        50000: 'assumption_2bps',
      };
      matrix.quotes.SOL![50000] = {
        sizeUsd: 50000,
        buy: {
          asset: 'SOL',
          sizeUsd: 50000,
          side: 'buy',
          ts: nowMs,
          inAmount: '50000000000',
          outAmount: '332500000000',
          feeBps: 2,
          router: 'jupiterz',
          midPrice: 150,
          costBps: 14,
        },
        sell: {
          asset: 'SOL',
          sizeUsd: 50000,
          side: 'sell',
          ts: nowMs,
          inAmount: '332500000000',
          outAmount: '49930000000',
          feeBps: 2,
          router: 'jupiterz',
          midPrice: 150,
          costBps: 14,
        },
        roundTripCostBps: 28,
        roundTripCostUsd: 140,
        updatedAt: nowMs,
      };

      const friction10k = computeSideFrictionUsd({
        matrix,
        asset: 'SOL',
        sizeUsd: 10_000,
        side: 'buy',
      });
      expect(friction10k?.matchedQuoteSizeUsd).toBe(10000);
      expect(friction10k?.perpSlippageSource).toBe('orderbook');
      expect(friction10k?.perpSlippageRate).toBeCloseTo(0.00008, 10);

      const friction50k = computeSideFrictionUsd({
        matrix,
        asset: 'SOL',
        sizeUsd: 50_000,
        side: 'buy',
      });
      expect(friction50k?.matchedQuoteSizeUsd).toBe(50000);
      expect(friction50k?.perpSlippageSource).toBe('assumption_2bps');
      expect(friction50k?.perpSlippageRate).toBeCloseTo(DEFAULT_PERP_SLIPPAGE, 10);
    });
  });
});
