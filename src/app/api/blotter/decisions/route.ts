import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  getDbClient,
  insertDecisionLog,
  listDecisionLogsByOwner,
  type DecisionLogRow,
} from '@/lib/db';
import { resolveBlotterOwner, type BlotterOwnerSession } from '@/lib/server/session';
import { ALL_TRACKED_ASSETS, type AssetSymbol } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const TRACKED_ASSET_ENUM = ALL_TRACKED_ASSETS as unknown as readonly [AssetSymbol, ...AssetSymbol[]];

const createDecisionSchema = z.object({
  action: z.enum(['manual_log', 'open_paper', 'close_paper']).default('manual_log'),
  asset: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toUpperCase() : v),
    z.enum(TRACKED_ASSET_ENUM),
  ),
  sizeUsd: z.number().finite().min(1).max(10_000_000),
  leverage: z.number().finite().min(1).max(20),
  horizonDays: z.number().int().min(1).max(365).default(30),
  verdict: z.string().trim().min(1).max(64),
  ruleFired: z.string().trim().min(1).max(500),
  apr7d: z.number().finite().nullable().optional(),
  aprLive: z.number().finite().nullable().optional(),
  frictionBps: z.number().finite().nullable().optional(),
  gtScore: z.number().finite().nullable().optional(),
  top10ExLpPct: z.number().finite().nullable().optional(),
  liquidationRisePct: z.number().finite().nullable().optional(),
  positionId: z.string().trim().max(120).nullable().optional(),
});

function buildHeaders(session?: BlotterOwnerSession, contentType?: string, filename?: string): Headers {
  const headers = new Headers();
  headers.set('Cache-Control', 'no-store');
  if (contentType) headers.set('Content-Type', contentType);
  if (filename) headers.set('Content-Disposition', `attachment; filename="${filename}"`);
  if (session?.isNewCookie && session.cookieHeader) {
    headers.append('Set-Cookie', session.cookieHeader);
  }
  return headers;
}

function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatDecisionsAsCsv(rows: readonly DecisionLogRow[]): string {
  const header = [
    'id',
    'timestamp_utc',
    'action',
    'asset',
    'size_usd',
    'leverage',
    'horizon_days',
    'verdict',
    'rule_fired',
    'apr_7d_pct',
    'apr_live_pct',
    'friction_bps',
    'gt_score',
    'top10_ex_lp_pct',
    'liquidation_rise_pct',
    'position_id',
    'computed_by',
  ].join(',');

  const lines = rows.map((row) =>
    [
      row.id,
      new Date(row.ts).toISOString(),
      row.action,
      row.asset,
      row.sizeUsd,
      row.leverage,
      row.horizonDays,
      row.verdict,
      row.ruleFired,
      row.apr7d !== null ? (row.apr7d * 100).toFixed(4) : '',
      row.aprLive !== null ? (row.aprLive * 100).toFixed(4) : '',
      row.frictionBps !== null ? row.frictionBps.toFixed(2) : '',
      row.gtScore !== null ? row.gtScore.toFixed(1) : '',
      row.top10ExLpPct !== null ? row.top10ExLpPct.toFixed(2) : '',
      row.liquidationRisePct !== null ? row.liquidationRisePct.toFixed(2) : '',
      row.positionId ?? '',
      'BasisDesk (not CoinGecko)',
    ]
      .map(escapeCsvCell)
      .join(','),
  );

  return [header, ...lines].join('\r\n');
}

export function formatDecisionsAsJsonl(rows: readonly DecisionLogRow[]): string {
  return rows
    .map((row) =>
      JSON.stringify({
        ...row,
        timestampUtc: new Date(row.ts).toISOString(),
        computedBy: 'BasisDesk',
        attribution: 'Computed by BasisDesk · not CoinGecko',
      }),
    )
    .join('\n');
}

export async function GET(request: Request): Promise<NextResponse> {
  const session = resolveBlotterOwner(request);
  const url = new URL(request.url);
  const format = (url.searchParams.get('format') ?? 'json').trim().toLowerCase();
  const rawLimit = Number(url.searchParams.get('limit') ?? '200');
  const limit = Number.isFinite(rawLimit) ? Math.min(500, Math.max(1, Math.floor(rawLimit))) : 200;

  try {
    const db = getDbClient();
    const decisions = await listDecisionLogsByOwner(db, session.ownerId, limit);

    if (format === 'csv') {
      return new NextResponse(formatDecisionsAsCsv(decisions), {
        status: 200,
        headers: buildHeaders(session, 'text/csv; charset=utf-8', 'basisdesk-decisions.csv'),
      });
    }

    if (format === 'jsonl') {
      return new NextResponse(formatDecisionsAsJsonl(decisions), {
        status: 200,
        headers: buildHeaders(
          session,
          'application/x-ndjson; charset=utf-8',
          'basisdesk-decisions.jsonl',
        ),
      });
    }

    return NextResponse.json(
      {
        ownerId: session.ownerId,
        count: decisions.length,
        decisions,
        computedBy: 'BasisDesk',
      },
      { status: 200, headers: buildHeaders(session) },
    );
  } catch {
    return NextResponse.json(
      { error: 'Decision log storage unavailable', code: 'STORAGE_UNAVAILABLE' },
      { status: 503, headers: buildHeaders() },
    );
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const session = resolveBlotterOwner(request);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Request body must be valid JSON', code: 'INVALID_INPUT' },
      { status: 400, headers: buildHeaders() },
    );
  }

  const parsed = createDecisionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'Invalid decision log payload',
        code: 'INVALID_INPUT',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
      { status: 400, headers: buildHeaders() },
    );
  }

  try {
    const db = getDbClient();
    const row = await insertDecisionLog(db, {
      ownerId: session.ownerId,
      ts: Date.now(),
      ...parsed.data,
    });

    return NextResponse.json(
      { decision: row },
      { status: 201, headers: buildHeaders(session) },
    );
  } catch {
    return NextResponse.json(
      { error: 'Failed to persist decision log entry', code: 'STORAGE_UNAVAILABLE' },
      { status: 503, headers: buildHeaders() },
    );
  }
}
