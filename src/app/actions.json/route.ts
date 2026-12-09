import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export const SOLANA_ACTIONS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Accept-Action-Version, X-Accept-Blockchain-Ids',
  'Access-Control-Expose-Headers': 'X-Action-Version, X-Blockchain-Ids',
  'X-Action-Version': '2.1.3',
  'X-Blockchain-Ids': 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
  'Cache-Control': 'public, max-age=300',
} as const;

export function OPTIONS(): NextResponse {
  return new NextResponse(null, {
    status: 204,
    headers: SOLANA_ACTIONS_HEADERS,
  });
}

export function GET(): NextResponse {
  return NextResponse.json(
    {
      rules: [
        { pathPattern: '/api/actions/**', apiPath: '/api/actions/**' },
        { pathPattern: '/asset/*', apiPath: '/api/actions/spot-leg/*' },
      ],
    },
    {
      status: 200,
      headers: SOLANA_ACTIONS_HEADERS,
    },
  );
}
