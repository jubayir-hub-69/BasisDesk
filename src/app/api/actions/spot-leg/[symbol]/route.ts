import {
  GET as getSpotLeg,
  OPTIONS as optionsSpotLeg,
  POST as postSpotLeg,
} from '../route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

interface DynamicSpotLegContext {
  params: Promise<{ symbol: string }>;
}

function withAssetParam(request: Request, symbol: string): Request {
  const url = new URL(request.url);
  if (!url.searchParams.has('asset')) {
    url.searchParams.set('asset', symbol);
  }
  return new Request(url.toString(), request);
}

export function OPTIONS() {
  return optionsSpotLeg();
}

export async function GET(request: Request, context: DynamicSpotLegContext) {
  const { symbol } = await context.params;
  return getSpotLeg(withAssetParam(request, symbol));
}

export async function POST(request: Request, context: DynamicSpotLegContext) {
  const { symbol } = await context.params;
  const body = await request.text();
  const url = new URL(request.url);
  if (!url.searchParams.has('asset')) {
    url.searchParams.set('asset', symbol);
  }
  return postSpotLeg(
    new Request(url.toString(), {
      method: 'POST',
      headers: request.headers,
      body,
    }),
  );
}
