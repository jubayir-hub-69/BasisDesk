import { NextResponse } from 'next/server';
import {
  loadAssetDetail,
  normalizeAssetSymbol,
} from '@/lib/server/matrix-service';
import { ALL_TRACKED_ASSETS, STANDARD_SIZES_USD, type StandardSizeUsd } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
} as const;

function parseSizeParam(raw: string | null): StandardSizeUsd {
  const n = Number(raw);
  if ((STANDARD_SIZES_USD as readonly number[]).includes(n)) {
    return n as StandardSizeUsd;
  }
  return 10000;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ symbol: string }> },
): Promise<NextResponse> {
  const { symbol: rawSymbol } = await context.params;
  const symbol = normalizeAssetSymbol(rawSymbol ?? '');

  if (!symbol) {
    return NextResponse.json(
      {
        error: 'Unsupported asset symbol',
        supportedAssets: ALL_TRACKED_ASSETS,
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const url = new URL(request.url);
  const requestedSizeUsd = parseSizeParam(url.searchParams.get('size'));

  try {
    const detail = await loadAssetDetail({
      symbol,
      requestedSizeUsd,
      allowOnDemandFetch: true,
    });

    if (!detail) {
      return NextResponse.json(
        {
          error: 'Carry matrix not yet populated by collector',
          code: 'MATRIX_COLD',
        },
        { status: 503, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(detail, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch {
    return NextResponse.json(
      {
        error: 'Carry matrix storage unavailable',
        code: 'STORAGE_UNAVAILABLE',
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
}
