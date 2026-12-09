import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET as getActionsJson, OPTIONS as optionsActionsJson } from '@/app/actions.json/route';
import {
  GET as getSpotLegAction,
  POST as postSpotLegAction,
} from '@/app/api/actions/spot-leg/route';
import { GET as getSpotLegBySymbolAction } from '@/app/api/actions/spot-leg/[symbol]/route';
import {
  formatDecisionsAsCsv,
  formatDecisionsAsJsonl,
} from '@/app/api/blotter/decisions/route';
import {
  createDbClient,
  insertDecisionLog,
  listDecisionLogsByOwner,
  runMigrations,
  type DbClient,
} from '@/lib/db';

describe('Sprint 3 — Auditable Decision Log & Solana Actions / Blinks', () => {
  let db: DbClient;

  beforeEach(async () => {
    db = createDbClient({ url: ':memory:' });
    await runMigrations(db);
  });

  afterEach(() => {
    db.close();
  });

  it('persists decision log rows scoped by ownerId and exports clean RFC-4180 CSV & JSONL', async () => {
    const now = Date.UTC(2026, 11, 8, 12, 0, 0);
    await insertDecisionLog(db, {
      ownerId: 'wallet:ownerA',
      ts: now,
      action: 'manual_log',
      asset: 'PUMP',
      sizeUsd: 10_000,
      leverage: 2,
      horizonDays: 30,
      verdict: 'VIABLE CARRY',
      ruleFired: 'Positive 7d funding (10.95% APR), 8.2d breakeven <= 14d, no squeeze flag',
      apr7d: 0.1095,
      aprLive: 0.1095,
      frictionBps: 24.5,
      gtScore: 77.5,
      top10ExLpPct: 35.1,
      liquidationRisePct: 45.0,
    });

    await insertDecisionLog(db, {
      ownerId: 'wallet:ownerB',
      ts: now + 1000,
      action: 'open_paper',
      asset: 'SOL',
      sizeUsd: 1_000,
      leverage: 2,
      horizonDays: 30,
      verdict: 'NO CARRY',
      ruleFired: '7-day avg funding <= 0',
    });

    const rowsA = await listDecisionLogsByOwner(db, 'wallet:ownerA');
    expect(rowsA).toHaveLength(1);
    expect(rowsA[0]?.asset).toBe('PUMP');
    expect(rowsA[0]?.gtScore).toBe(77.5);

    const csv = formatDecisionsAsCsv(rowsA);
    const lines = csv.split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('verdict,rule_fired,apr_7d_pct');
    // Rule with commas must be properly quoted in CSV
    expect(lines[1]).toContain(
      '"Positive 7d funding (10.95% APR), 8.2d breakeven <= 14d, no squeeze flag"',
    );
    expect(lines[1]).toContain('BasisDesk (not CoinGecko)');

    const jsonl = formatDecisionsAsJsonl(rowsA);
    const parsed = JSON.parse(jsonl) as { asset: string; computedBy: string; attribution: string };
    expect(parsed.asset).toBe('PUMP');
    expect(parsed.computedBy).toBe('BasisDesk');
    expect(parsed.attribution).toContain('not CoinGecko');
  });

  it('serves /actions.json with valid Solana Actions spec v2.1.3 CORS & blockchain headers', async () => {
    const res = getActionsJson();
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(res.headers.get('X-Action-Version')).toBe('2.1.3');
    expect(res.headers.get('X-Blockchain-Ids')).toBe('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp');

    const body = (await res.json()) as { rules: Array<{ pathPattern: string; apiPath: string }> };
    expect(body.rules.length).toBeGreaterThanOrEqual(2);
    expect(body.rules[0]?.pathPattern).toBe('/api/actions/**');
    expect(body.rules).toContainEqual({
      pathPattern: '/asset/*',
      apiPath: '/api/actions/spot-leg/*',
    });

    const optRes = optionsActionsJson();
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get('Access-Control-Allow-Methods')).toContain('POST');
  });

  it('serves GET /api/actions/spot-leg metadata for valid long-tail assets and rejects unsupported tickers', async () => {
    const okRes = await getSpotLegAction(
      new Request('https://basisdesk-theta.vercel.app/api/actions/spot-leg?asset=PUMP&amount=25'),
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('X-Action-Version')).toBe('2.1.3');
    const okBody = (await okRes.json()) as {
      type: string;
      title: string;
      description: string;
      links: { actions: Array<{ label: string }> };
    };
    expect(okBody.type).toBe('action');
    expect(okBody.title).toContain('PUMP');
    expect(okBody.description).toContain('Computed by BasisDesk · not CoinGecko');
    expect(okBody.links.actions.length).toBeGreaterThanOrEqual(3);

    const badRes = await getSpotLegAction(
      new Request('https://basisdesk-theta.vercel.app/api/actions/spot-leg?asset=UNKNOWN'),
    );
    expect(badRes.status).toBe(400);

    // Wildcard path-parameter route (/api/actions/spot-leg/[symbol]) used by /actions.json `/asset/*` rule
    const symbolRes = await getSpotLegBySymbolAction(
      new Request('https://basisdesk-theta.vercel.app/api/actions/spot-leg/TRUMP'),
      { params: Promise.resolve({ symbol: 'TRUMP' }) },
    );
    expect(symbolRes.status).toBe(200);
    expect(symbolRes.headers.get('X-Action-Version')).toBe('2.1.3');
    const symbolBody = (await symbolRes.json()) as { title: string; type: string };
    expect(symbolBody.type).toBe('action');
    expect(symbolBody.title).toContain('TRUMP');
  });

  it('validates account pubkey on POST /api/actions/spot-leg', async () => {
    const res = await postSpotLegAction(
      new Request('https://basisdesk-theta.vercel.app/api/actions/spot-leg?asset=SOL&amount=25', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: 'not-a-valid-pubkey' }),
      }),
    );
    expect(res.status).toBe(400);
  });
});
