import { NextResponse } from 'next/server';
import { checkSystemHealth } from '@/lib/server/health-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
} as const;

export async function GET(): Promise<NextResponse> {
  const result = await checkSystemHealth();
  return NextResponse.json(result.body, {
    status: result.httpStatus,
    headers: NO_STORE_HEADERS,
  });
}
