import { NextResponse } from 'next/server';
import { loadMatrixWithFallback } from '@/lib/server/matrix-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
} as const;

export async function GET(): Promise<NextResponse> {
  try {
    const result = await loadMatrixWithFallback();

    if (!result) {
      return NextResponse.json(
        {
          error: 'Carry matrix not yet populated by collector',
          code: 'MATRIX_COLD',
        },
        { status: 503, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(
      {
        ...result.payload,
        ageSeconds: result.ageSeconds,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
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
