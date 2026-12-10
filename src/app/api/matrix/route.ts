import { after, NextResponse } from 'next/server';
import {
  BG_THRESHOLDS_MS,
  triggerBackgroundRefreshIfNeeded,
} from '@/lib/server/background-collector';
import { loadMatrixWithFallback } from '@/lib/server/matrix-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

const BACKGROUND_REFRESH_AGE_SEC = BG_THRESHOLDS_MS.TRIGGER_AGE_SEC;

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
} as const;

function scheduleBackgroundRefresh(stale: boolean, ageSeconds: number): void {
  if (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test') {
    return;
  }

  if (!stale && ageSeconds < BACKGROUND_REFRESH_AGE_SEC) {
    return;
  }

  try {
    after(async () => {
      try {
        await triggerBackgroundRefreshIfNeeded({ stale, ageSeconds });
      } catch (err) {
        console.error(
          '[matrix/after] background refresh failed:',
          err instanceof Error ? err.message : String(err),
        );
      }
    });
  } catch {
    // `after()` requires a Next.js request scope; ignore cleanly if invoked outside one.
  }
}

export async function GET(): Promise<NextResponse> {
  try {
    const result = await loadMatrixWithFallback();

    if (!result) {
      scheduleBackgroundRefresh(true, Infinity);
      return NextResponse.json(
        {
          error: 'Carry matrix not yet populated by collector',
          code: 'MATRIX_COLD',
        },
        { status: 503, headers: NO_STORE_HEADERS },
      );
    }

    if (result.stale || result.ageSeconds >= BACKGROUND_REFRESH_AGE_SEC) {
      scheduleBackgroundRefresh(result.stale, result.ageSeconds);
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
