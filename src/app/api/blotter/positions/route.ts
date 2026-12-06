import { NextResponse } from 'next/server';
import {
  BlotterError,
  listEnrichedPositions,
  openPaperPosition,
} from '@/lib/server/blotter-service';
import {
  resolveBlotterOwner,
  type BlotterOwnerSession,
} from '@/lib/server/session';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function buildHeaders(session?: BlotterOwnerSession): Headers {
  const headers = new Headers();
  headers.set('Cache-Control', 'no-store');
  if (session?.isNewCookie && session.cookieHeader) {
    headers.append('Set-Cookie', session.cookieHeader);
  }
  return headers;
}

function errorResponse(err: unknown): NextResponse {
  const headers = buildHeaders();
  if (err instanceof BlotterError) {
    return NextResponse.json(
      {
        error: err.message,
        code: err.code,
        ...(err.details ? { details: err.details } : {}),
      },
      { status: err.status, headers },
    );
  }

  return NextResponse.json(
    {
      error: 'Paper blotter storage unavailable',
      code: 'STORAGE_UNAVAILABLE',
    },
    { status: 503, headers },
  );
}

export async function GET(request: Request): Promise<NextResponse> {
  const session = resolveBlotterOwner(request);

  try {
    const result = await listEnrichedPositions(session.ownerId);
    return NextResponse.json(result, {
      status: 200,
      headers: buildHeaders(session),
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const session = resolveBlotterOwner(request);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      {
        error: 'Request body must be valid JSON',
        code: 'INVALID_INPUT',
      },
      { status: 400, headers: buildHeaders() },
    );
  }

  try {
    const position = await openPaperPosition(session.ownerId, body);
    return NextResponse.json(
      { position },
      {
        status: 201,
        headers: buildHeaders(session),
      },
    );
  } catch (err) {
    return errorResponse(err);
  }
}
