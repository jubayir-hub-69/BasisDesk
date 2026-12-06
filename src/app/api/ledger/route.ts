import { NextResponse } from 'next/server';
import {
  createEmptyLedgerStats,
  loadApiLedger,
  parseLedgerLimit,
  parseLedgerSource,
  VALID_API_SOURCES,
} from '@/lib/server/ledger-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
} as const;

export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const limit = parseLedgerLimit(url.searchParams.get('limit'));
  const parsedSource = parseLedgerSource(url.searchParams.get('source'));

  if (!parsedSource.valid) {
    return NextResponse.json(
      {
        error: 'Invalid ledger source filter',
        validSources: VALID_API_SOURCES,
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const payload = await loadApiLedger({
      limit,
      source: parsedSource.source,
    });

    return NextResponse.json(payload, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch {
    const nowMs = Date.now();
    return NextResponse.json(
      {
        error: 'Redis ledger unavailable',
        entries: [],
        stats: createEmptyLedgerStats(),
        limit,
        source: parsedSource.source,
        updatedAt: nowMs,
        ageSeconds: 0,
        stale: true,
        dataSource: 'unavailable',
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
}
