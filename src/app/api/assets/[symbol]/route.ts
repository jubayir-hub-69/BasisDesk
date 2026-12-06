import { NextResponse } from 'next/server';
import {
  loadAssetDetail,
  normalizeAssetSymbol,
} from '@/lib/server/matrix-service';
import { ASSETS } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
} as const;

export async function GET(
  _request: Request,
  context: { params: Promise<{ symbol: string }> },
): Promise<NextResponse> {
  const { symbol: rawSymbol } = await context.params;
  const symbol = normalizeAssetSymbol(rawSymbol ?? '');

  if (!symbol) {
    return NextResponse.json(
      {
        error: 'Unsupported asset symbol',
        supportedAssets: ASSETS,
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const detail = await loadAssetDetail({ symbol });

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
