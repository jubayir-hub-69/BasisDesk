import { NextResponse } from 'next/server';
import {
  BlotterError,
  closePaperPositionWithReconciliation,
} from '@/lib/server/blotter-service';
import { resolveBlotterOwner } from '@/lib/server/session';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
} as const;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;
  const session = resolveBlotterOwner(request);

  try {
    const result = await closePaperPositionWithReconciliation(session.ownerId, id ?? '');
    return NextResponse.json(result, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (err) {
    if (err instanceof BlotterError) {
      return NextResponse.json(
        {
          error: err.message,
          code: err.code,
          ...(err.details ? { details: err.details } : {}),
        },
        { status: err.status, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(
      {
        error: 'Paper blotter storage unavailable',
        code: 'STORAGE_UNAVAILABLE',
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
}
