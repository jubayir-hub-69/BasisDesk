import 'dotenv/config';
import Redis from 'ioredis';

const DEFAULT_HYPERLIQUID_URL = 'https://api.hyperliquid.xyz/info';
const DEFAULT_COINGECKO_PRO_URL = 'https://pro-api.coingecko.com/api/v3';
const COINGECKO_PUBLIC_URL = 'https://api.coingecko.com/api/v3';
const DEFAULT_JUPITER_URL = 'https://api.jup.ag';

const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WSOL_MINT = 'So11111111111111111111111111111111111111112';

const TARGET_COINS: ReadonlyArray<{
  asset: 'SOL' | 'JUP' | 'BONK' | 'WIF';
  coingeckoId: string;
  hlPattern: RegExp;
}> = [
  { asset: 'SOL', coingeckoId: 'solana', hlPattern: /^(k|1000)?SOL$/i },
  { asset: 'JUP', coingeckoId: 'jupiter-exchange-solana', hlPattern: /^(k|1000)?JUP$/i },
  { asset: 'BONK', coingeckoId: 'bonk', hlPattern: /^(k|1000)?BONK$/i },
  { asset: 'WIF', coingeckoId: 'dogwifcoin', hlPattern: /^(k|1000)?WIF$/i },
];

const JUPITER_SIZES_USD = [1000, 10000, 50000] as const;

interface HlUniverseEntry {
  name: string;
  szDecimals: number;
  maxLeverage: number;
  marginTableId?: number;
  onlyIsolated?: boolean;
  isDelisted?: boolean;
  [key: string]: unknown;
}

interface HlMarginTierRaw {
  lowerBound: string;
  maxLeverage: number;
  [key: string]: unknown;
}

interface HlMarginTableBody {
  description: string;
  marginTiers: HlMarginTierRaw[];
  [key: string]: unknown;
}

type HlMarginTableTuple = [number, HlMarginTableBody];

interface HlAssetCtx {
  funding: string;
  openInterest: string;
  prevDayPx: string;
  dayNtlVlm: string;
  premium?: string | null;
  oraclePx: string;
  markPx: string;
  midPx?: string | null;
  impactPxs?: [string, string] | null;
  dayBaseVlm?: string;
  [key: string]: unknown;
}

interface HlMeta {
  universe: HlUniverseEntry[];
  marginTables?: HlMarginTableTuple[];
  [key: string]: unknown;
}

interface HlPredictedVenueEntry {
  fundingRate: string;
  nextFundingTime: number;
  fundingIntervalHours?: number;
  [key: string]: unknown;
}

type HlPredictedFundingRow = [string, Array<[string, HlPredictedVenueEntry | null]>];

interface HlFundingHistoryItem {
  coin: string;
  fundingRate: string;
  premium: string;
  time: number;
  [key: string]: unknown;
}

interface HlL2Level {
  px: string;
  sz: string;
  n: number;
}

interface HlL2Book {
  coin: string;
  time: number;
  levels: [HlL2Level[], HlL2Level[]];
}

interface CoinGeckoCoinResponse {
  id: string;
  symbol: string;
  name: string;
  asset_platform_id?: string | null;
  platforms?: Record<string, string>;
  detail_platforms?: Record<
    string,
    {
      decimal_place: number | null;
      contract_address: string;
    }
  >;
  market_data?: {
    current_price?: {
      usd?: number;
    };
  };
}

interface CoinGeckoDerivativeTicker {
  market: string;
  symbol: string;
  index_id?: string;
  price?: string;
  price_percentage_change_24h?: number;
  contract_type?: string;
  index?: number;
  basis?: number;
  spread?: number | null;
  funding_rate?: number | null;
  open_interest?: number | null;
  volume_24h?: number | null;
  last_traded_at?: number;
  expired_at?: number | null;
  [key: string]: unknown;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function redactUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) {
      parsed.username = parsed.username ? '***' : '';
      parsed.password = parsed.password ? '***' : '';
    }
    if (parsed.search) {
      const redactedParams = new URLSearchParams();
      for (const [k] of parsed.searchParams.entries()) {
        redactedParams.set(k, '***');
      }
      parsed.search = `?${redactedParams.toString()}`;
    }
    // Redact long opaque path tokens (e.g., RPC provider API keys in path)
    if (parsed.pathname && parsed.pathname.length > 1) {
      const parts = parsed.pathname.split('/').map((seg) =>
        seg.length >= 20 && /^[A-Za-z0-9_-]+$/.test(seg) ? '***' : seg,
      );
      parsed.pathname = parts.join('/');
    }
    return parsed.toString();
  } catch {
    return '<invalid-url>';
  }
}

function formatError(err: unknown): string {
  if (err instanceof Error) {
    return `${err.name}: ${err.message}`;
  }
  return String(err);
}

async function fetchJsonWithMeta(
  url: string,
  init: RequestInit = {},
  timeoutMs = 15_000,
): Promise<{
  status: number;
  ok: boolean;
  latencyMs: number;
  json: unknown;
  rawText: string;
}> {
  const start = Date.now();
  const res = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const latencyMs = Date.now() - start;
  const rawText = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(rawText) as unknown;
  } catch {
    json = null;
  }
  return {
    status: res.status,
    ok: res.ok,
    latencyMs,
    json,
    rawText,
  };
}

async function postHyperliquid<T>(url: string, payload: Record<string, unknown>): Promise<{
  status: number;
  latencyMs: number;
  data: T;
}> {
  const result = await fetchJsonWithMeta(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!result.ok || result.json === null) {
    throw new Error(
      `Hyperliquid ${String(payload.type)} HTTP ${result.status}: ${result.rawText.slice(0, 300)}`,
    );
  }
  return {
    status: result.status,
    latencyMs: result.latencyMs,
    data: result.json as T,
  };
}

function estimateWalkSlippageBps(
  levels: HlL2Level[],
  notionalUsd: number,
  midPrice: number,
  side: 'buy' | 'sell',
): { vwap: number; slippageBps: number; levelsConsumed: number } | null {
  let remainingUsd = notionalUsd;
  let totalUsd = 0;
  let totalSize = 0;
  let levelsConsumed = 0;

  for (const level of levels) {
    const px = Number(level.px);
    const sz = Number(level.sz);
    if (!Number.isFinite(px) || !Number.isFinite(sz) || px <= 0 || sz <= 0) {
      continue;
    }
    const levelUsd = px * sz;
    const takeUsd = Math.min(remainingUsd, levelUsd);
    const takeSz = takeUsd / px;
    totalUsd += takeUsd;
    totalSize += takeSz;
    remainingUsd -= takeUsd;
    levelsConsumed += 1;
    if (remainingUsd <= 1e-9) {
      break;
    }
  }

  if (remainingUsd > 1e-6 || totalSize <= 0) {
    return null;
  }

  const vwap = totalUsd / totalSize;
  const slippageBps =
    side === 'buy'
      ? ((vwap - midPrice) / midPrice) * 10_000
      : ((midPrice - vwap) / midPrice) * 10_000;

  return { vwap, slippageBps, levelsConsumed };
}

function printSection(title: string): void {
  console.log('\n' + '='.repeat(80));
  console.log(title);
  console.log('='.repeat(80));
}

async function verifyHyperliquid(hlUrl: string): Promise<{
  matchedCoins: Map<
    'SOL' | 'JUP' | 'BONK' | 'WIF',
    {
      coin: string;
      universe: HlUniverseEntry;
      ctx: HlAssetCtx;
      oraclePx: number;
      markPx: number;
    }
  >;
  predictedByCoin: Map<string, Array<[string, HlPredictedVenueEntry | null]>>;
  predictedFetchedAt: string;
}> {
  printSection('1. HYPERLIQUID INFO API (PUBLIC, NO KEY REQUIRED)');
  console.log(`Endpoint: ${hlUrl}`);
  console.log(`Timestamp UTC: ${new Date().toISOString()}`);

  const matchedCoins = new Map<
    'SOL' | 'JUP' | 'BONK' | 'WIF',
    {
      coin: string;
      universe: HlUniverseEntry;
      ctx: HlAssetCtx;
      oraclePx: number;
      markPx: number;
    }
  >();

  // 1a. metaAndAssetCtxs
  console.log('\n--- 1a. metaAndAssetCtxs ---');
  const metaResp = await postHyperliquid<[HlMeta, HlAssetCtx[]]>(hlUrl, {
    type: 'metaAndAssetCtxs',
  });
  const [meta, assetCtxs] = metaResp.data;
  console.log(
    `HTTP ${metaResp.status} (${metaResp.latencyMs}ms) | universe.length=${meta.universe.length} | assetCtxs.length=${assetCtxs.length} | marginTables.length=${meta.marginTables?.length ?? 0}`,
  );
  console.log('Top-level meta keys:', Object.keys(meta));

  const marginTableMap = new Map<number, HlMarginTableBody>();
  if (Array.isArray(meta.marginTables)) {
    for (const [id, body] of meta.marginTables) {
      marginTableMap.set(id, body);
    }
  }

  for (const target of TARGET_COINS) {
    const matches: Array<{ index: number; universe: HlUniverseEntry; ctx: HlAssetCtx }> = [];
    meta.universe.forEach((u, idx) => {
      if (target.hlPattern.test(u.name)) {
        const ctx = assetCtxs[idx];
        if (ctx) {
          matches.push({ index: idx, universe: u, ctx });
        }
      }
    });

    console.log(`\n[Asset ${target.asset}] Matching universe entries (${matches.length}):`);
    for (const m of matches) {
      console.log(
        `  idx=${m.index} name=${m.universe.name} isDelisted=${String(m.universe.isDelisted ?? false)} szDecimals=${m.universe.szDecimals} maxLeverage=${m.universe.maxLeverage} marginTableId=${String(m.universe.marginTableId ?? 'none')}`,
      );
      console.log(`  raw universe: ${JSON.stringify(m.universe)}`);
      console.log(`  raw assetCtx: ${JSON.stringify(m.ctx)}`);

      const activeCandidate = !m.universe.isDelisted;
      if (activeCandidate && !matchedCoins.has(target.asset)) {
        matchedCoins.set(target.asset, {
          coin: m.universe.name,
          universe: m.universe,
          ctx: m.ctx,
          oraclePx: Number(m.ctx.oraclePx),
          markPx: Number(m.ctx.markPx),
        });
      }
    }
  }

  console.log('\n--- 1a (cont). marginTables Mapped to Target Assets ---');
  if (Array.isArray(meta.marginTables) && meta.marginTables.length > 0) {
    console.log('Raw sample marginTables[0]:', JSON.stringify(meta.marginTables[0]));
  }
  const seenTableIds = new Set<number>();
  for (const [asset, info] of matchedCoins.entries()) {
    const tableId = info.universe.marginTableId;
    console.log(
      `\n[${asset} -> ${info.coin}] maxLeverage=${info.universe.maxLeverage}, marginTableId=${String(tableId ?? 'undefined')}`,
    );
    if (typeof tableId === 'number' && marginTableMap.has(tableId)) {
      const table = marginTableMap.get(tableId)!;
      seenTableIds.add(tableId);
      console.log(`  raw marginTable[${tableId}]: ${JSON.stringify([tableId, table])}`);
      for (const tier of table.marginTiers) {
        const m = 1 / (2 * tier.maxLeverage);
        console.log(
          `    tier lowerBound=$${tier.lowerBound} | maxLeverage=${tier.maxLeverage}x | m = 1/(2*${tier.maxLeverage}) = ${m} (${(m * 100).toFixed(4)}%)`,
        );
      }
    } else {
      const fallbackM = 1 / (2 * info.universe.maxLeverage);
      console.log(
        `  No separate marginTableId found; derived from universe.maxLeverage=${info.universe.maxLeverage}x -> m=${fallbackM} (${(fallbackM * 100).toFixed(4)}%)`,
      );
    }
  }

  // Print all margin tables if small enough (<= 15) for full transparency
  if (Array.isArray(meta.marginTables)) {
    console.log(
      `\nAll marginTable IDs present (${meta.marginTables.length}): [${meta.marginTables.map(([id]) => id).join(', ')}] (target assets use: [${[...seenTableIds].join(', ')}])`,
    );
  }

  // 1b. predictedFundings
  console.log('\n--- 1b. predictedFundings ---');
  const predictedFetchedAt = new Date().toISOString();
  const predResp = await postHyperliquid<HlPredictedFundingRow[]>(hlUrl, {
    type: 'predictedFundings',
  });
  console.log(
    `HTTP ${predResp.status} (${predResp.latencyMs}ms) at ${predictedFetchedAt} | total coins=${predResp.data.length}`,
  );

  const predictedByCoin = new Map<string, Array<[string, HlPredictedVenueEntry | null]>>();
  for (const [coin, venues] of predResp.data) {
    predictedByCoin.set(coin, venues);
  }

  for (const [asset, info] of matchedCoins.entries()) {
    const venues = predictedByCoin.get(info.coin);
    console.log(`\n[${asset} -> ${info.coin}] raw predictedFundings entry:`);
    console.log(JSON.stringify([info.coin, venues ?? null]));
    if (venues) {
      for (const [venueName, v] of venues) {
        if (!v) {
          console.log(`  venue=${venueName}: null`);
          continue;
        }
        const hasInterval = Object.prototype.hasOwnProperty.call(v, 'fundingIntervalHours');
        const rateNum = Number(v.fundingRate);
        const interval =
          typeof v.fundingIntervalHours === 'number' ? v.fundingIntervalHours : null;
        const hourlyRate = interval && interval > 0 ? rateNum / interval : null;
        const aprPct = hourlyRate !== null ? hourlyRate * 24 * 365 * 100 : null;
        console.log(
          `  venue=${venueName} | fundingRate=${v.fundingRate} | fundingIntervalHours present=${hasInterval} value=${String(v.fundingIntervalHours)} (typeof=${typeof v.fundingIntervalHours}) | nextFundingTime=${v.nextFundingTime} (${new Date(v.nextFundingTime).toISOString()}) | impliedAPR=${aprPct !== null ? aprPct.toFixed(2) + '%' : 'N/A'}`,
        );
      }
    }
  }

  // 1c. fundingHistory (SOL, 7 days)
  console.log('\n--- 1c. fundingHistory (SOL, last 7 days) ---');
  const sevenDaysMs = 7 * 24 * 3600 * 1000;
  const startTime = Date.now() - sevenDaysMs;
  const histResp = await postHyperliquid<HlFundingHistoryItem[]>(hlUrl, {
    type: 'fundingHistory',
    coin: 'SOL',
    startTime,
  });
  const rows = histResp.data;
  console.log(
    `HTTP ${histResp.status} (${histResp.latencyMs}ms) | startTime=${startTime} (${new Date(startTime).toISOString()}) | rows=${rows.length}`,
  );
  if (rows.length > 0) {
    console.log('Element keys:', Object.keys(rows[0]!));
    console.log('Raw first 2 elements:', JSON.stringify(rows.slice(0, 2)));
    console.log('Raw last 2 elements:', JSON.stringify(rows.slice(-2)));

    const deltasMs: number[] = [];
    for (let i = 1; i < rows.length; i += 1) {
      deltasMs.push(rows[i]!.time - rows[i - 1]!.time);
    }
    const minDeltaMs = deltasMs.length > 0 ? Math.min(...deltasMs) : 0;
    const maxDeltaMs = deltasMs.length > 0 ? Math.max(...deltasMs) : 0;
    const uniqueDeltasHours = [...new Set(deltasMs.map((d) => Number((d / 3600_000).toFixed(6))))];

    const sumRate = rows.reduce((acc, r) => acc + Number(r.fundingRate), 0);
    const avgHourly = sumRate / rows.length;
    const avgAprPct = avgHourly * 24 * 365 * 100;

    console.log(
      `Time range: ${new Date(rows[0]!.time).toISOString()} -> ${new Date(rows[rows.length - 1]!.time).toISOString()}`,
    );
    console.log(
      `Spacing: min=${minDeltaMs}ms (${(minDeltaMs / 3600_000).toFixed(4)}h), max=${maxDeltaMs}ms (${(maxDeltaMs / 3600_000).toFixed(4)}h), uniqueHours=${JSON.stringify(uniqueDeltasHours)}`,
    );
    console.log(
      `7d trailing SOL avg hourly fundingRate=${avgHourly.toExponential(6)} (${avgAprPct.toFixed(2)}% APR)`,
    );
  }

  // 1d. l2Book (SOL)
  console.log('\n--- 1d. l2Book (SOL) ---');
  const bookResp = await postHyperliquid<HlL2Book>(hlUrl, {
    type: 'l2Book',
    coin: 'SOL',
  });
  const book = bookResp.data;
  const bids = book.levels[0] ?? [];
  const asks = book.levels[1] ?? [];
  console.log(
    `HTTP ${bookResp.status} (${bookResp.latencyMs}ms) | top-level keys=${JSON.stringify(Object.keys(book))} | coin=${book.coin} | time=${book.time} (${new Date(book.time).toISOString()}) | bids=${bids.length} | asks=${asks.length}`,
  );
  console.log('Raw top 3 bids:', JSON.stringify(bids.slice(0, 3)));
  console.log('Raw top 3 asks:', JSON.stringify(asks.slice(0, 3)));

  if (bids.length > 0 && asks.length > 0) {
    const bestBid = Number(bids[0]!.px);
    const bestAsk = Number(asks[0]!.px);
    const mid = (bestBid + bestAsk) / 2;
    const spreadBps = ((bestAsk - bestBid) / mid) * 10_000;
    console.log(
      `Best bid=${bestBid}, best ask=${bestAsk}, mid=${mid.toFixed(4)}, top-of-book spread=${spreadBps.toFixed(3)} bps`,
    );
    for (const sizeUsd of JUPITER_SIZES_USD) {
      const buyEst = estimateWalkSlippageBps(asks, sizeUsd, mid, 'buy');
      const sellEst = estimateWalkSlippageBps(bids, sizeUsd, mid, 'sell');
      console.log(
        `  Notional $${sizeUsd.toLocaleString()}: buySlip=${buyEst ? `${buyEst.slippageBps.toFixed(3)} bps (${buyEst.levelsConsumed} lvls)` : 'INSUFFICIENT_DEPTH'} | sellSlip=${sellEst ? `${sellEst.slippageBps.toFixed(3)} bps (${sellEst.levelsConsumed} lvls)` : 'INSUFFICIENT_DEPTH'}`,
      );
    }
  }

  return { matchedCoins, predictedByCoin, predictedFetchedAt };
}

async function verifyCoinGecko(
  hlData: Awaited<ReturnType<typeof verifyHyperliquid>>,
): Promise<{
  spotPricesUsd: Map<'SOL' | 'JUP' | 'BONK' | 'WIF', number>;
  solanaMints: Map<'SOL' | 'JUP' | 'BONK' | 'WIF', { mint: string; decimals: number | null }>;
}> {
  printSection('2. COINGECKO API');
  const apiKey = (process.env.COINGECKO_API_KEY ?? '').trim();
  const proBase = (process.env.COINGECKO_API_BASE_URL ?? DEFAULT_COINGECKO_PRO_URL).replace(
    /\/+$/,
    '',
  );

  const spotPricesUsd = new Map<'SOL' | 'JUP' | 'BONK' | 'WIF', number>();
  const solanaMints = new Map<
    'SOL' | 'JUP' | 'BONK' | 'WIF',
    { mint: string; decimals: number | null }
  >();

  const hasKey = apiKey.length > 0;
  const activeBase = hasKey ? proBase : COINGECKO_PUBLIC_URL;
  const isProHost = /pro-api\.coingecko\.com/i.test(activeBase);
  const authHeaderName = isProHost ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key';
  const headers: Record<string, string> = hasKey ? { [authHeaderName]: apiKey } : {};

  if (!hasKey) {
    console.log('COINGECKO_PRO_STATUS: NEEDS_API_KEY (COINGECKO_API_KEY is empty in .env)');
    console.log(
      `Falling back to public free endpoint (${COINGECKO_PUBLIC_URL}) with gentle spacing for Solana mint/price cross-check and public /derivatives inspection.`,
    );
  } else {
    console.log(
      `COINGECKO_PRO_STATUS: KEY_CONFIGURED (base=${activeBase}, header=${authHeaderName})`,
    );
  }

  // 2a. Coin metadata (/coins/{id}) for Solana mints, decimals, and spot prices
  console.log('\n--- 2a. /coins/{id} (Solana Mint Addresses, Decimals & Spot Prices) ---');
  for (let i = 0; i < TARGET_COINS.length; i += 1) {
    const target = TARGET_COINS[i]!;
    if (!hasKey && i > 0) {
      await sleep(2200);
    }
    const url = `${activeBase}/coins/${target.coingeckoId}?localization=false&tickers=false&market_data=true&community_data=false&developer_data=false&sparkline=false`;
    try {
      const resp = await fetchJsonWithMeta(url, { headers });
      if (!resp.ok || !resp.json || typeof resp.json !== 'object') {
        console.log(
          `[${target.asset} / ${target.coingeckoId}] HTTP ${resp.status} (${resp.latencyMs}ms): ${resp.rawText.slice(0, 200)}`,
        );
        continue;
      }
      const coin = resp.json as CoinGeckoCoinResponse;
      const solDetail = coin.detail_platforms?.['solana'];
      const solPlatformAddr = coin.platforms?.['solana'] ?? '';
      const mint = solDetail?.contract_address || solPlatformAddr || (target.asset === 'SOL' ? WSOL_MINT : '');
      const decimals =
        solDetail?.decimal_place ?? (target.asset === 'SOL' ? 9 : null);
      const usdPrice = coin.market_data?.current_price?.usd;

      if (typeof usdPrice === 'number' && Number.isFinite(usdPrice)) {
        spotPricesUsd.set(target.asset, usdPrice);
      }
      if (mint) {
        solanaMints.set(target.asset, { mint, decimals });
      }

      console.log(
        `[${target.asset} / ${coin.id}] HTTP ${resp.status} (${resp.latencyMs}ms) | symbol=${coin.symbol} | name=${coin.name} | asset_platform_id=${String(coin.asset_platform_id ?? 'native')} | solana.contract_address=${solDetail?.contract_address || solPlatformAddr || '(native SOL)'} | solana.decimal_place=${String(solDetail?.decimal_place ?? '(native=9)')} | spotUsd=${usdPrice ?? 'N/A'}`,
      );
    } catch (err) {
      console.log(`[${target.asset} / ${target.coingeckoId}] ERROR: ${formatError(err)}`);
    }
  }

  // Price scaling comparison against Hyperliquid oraclePx
  console.log('\n--- 2b. Hyperliquid vs CoinGecko Spot Price Scaling Verification ---');
  for (const target of TARGET_COINS) {
    const hl = hlData.matchedCoins.get(target.asset);
    const cgSpot = spotPricesUsd.get(target.asset);
    if (hl && cgSpot !== undefined && cgSpot > 0) {
      const ratio = hl.oraclePx / cgSpot;
      console.log(
        `[${target.asset}] HL coin=${hl.coin} | HL oraclePx=${hl.oraclePx} | HL markPx=${hl.markPx} | CG spotUsd=${cgSpot} | ratio (HL/CG)=${ratio.toFixed(4)}`,
      );
    } else {
      console.log(
        `[${target.asset}] HL coin=${hl?.coin ?? 'N/A'} | HL oraclePx=${hl?.oraclePx ?? 'N/A'} | CG spotUsd=${cgSpot ?? 'N/A'} (scaling ratio unavailable)`,
      );
    }
  }

  // 2c. /derivatives?include_tickers=unexpired + exchange-specific /derivatives/exchanges/{id}
  console.log(
    `\n--- 2c. /derivatives & /derivatives/exchanges/{id} (${hasKey ? 'PRO API' : 'PUBLIC FREE PROBE'}) ---`,
  );
  if (!hasKey) {
    await sleep(2200);
  }
  try {
    // Capture a fresh Hyperliquid snapshot right alongside CoinGecko derivatives for same-minute parity
    const hlFreshUrl = (process.env.HYPERLIQUID_API_URL ?? DEFAULT_HYPERLIQUID_URL).trim();
    const freshPred = await postHyperliquid<HlPredictedFundingRow[]>(hlFreshUrl, {
      type: 'predictedFundings',
    });
    const freshPredTime = new Date().toISOString();
    const freshPredMap = new Map<string, Array<[string, HlPredictedVenueEntry | null]>>();
    for (const [coin, venues] of freshPred.data) {
      freshPredMap.set(coin, venues);
    }

    const derivFetchedAt = new Date().toISOString();
    const derivResp = await fetchJsonWithMeta(
      `${activeBase}/derivatives?include_tickers=unexpired`,
      { headers },
      20_000,
    );
    const allTickers: CoinGeckoDerivativeTicker[] = [];
    if (!derivResp.ok || !Array.isArray(derivResp.json)) {
      console.log(
        `/derivatives HTTP ${derivResp.status} (${derivResp.latencyMs}ms): ${derivResp.rawText.slice(0, 300)}`,
      );
    } else {
      const tickers = derivResp.json as CoinGeckoDerivativeTicker[];
      allTickers.push(...tickers);
      console.log(
        `/derivatives HTTP ${derivResp.status} (${derivResp.latencyMs}ms) at ${derivFetchedAt} | total tickers=${tickers.length}`,
      );
      if (tickers.length > 0) {
        console.log('Sample ticker keys:', Object.keys(tickers[0]!));
      }
    }

    // On Pro API, also query exchange-specific endpoints for complete Hyperliquid & Binance coverage
    // (Public free API is heavily rate-limited after 5 calls and returns 429 on additional exchange calls.)
    if (hasKey) {
      for (const exchangeId of ['hyperliquid', 'binance_futures']) {
        const exResp = await fetchJsonWithMeta(
          `${activeBase}/derivatives/exchanges/${exchangeId}?include_tickers=unexpired`,
          { headers },
          20_000,
        );
        if (exResp.ok && exResp.json && typeof exResp.json === 'object') {
          const exObj = exResp.json as { name?: string; tickers?: CoinGeckoDerivativeTicker[] };
          const exTickers = Array.isArray(exObj.tickers) ? exObj.tickers : [];
          console.log(
            `/derivatives/exchanges/${exchangeId} HTTP ${exResp.status} (${exResp.latencyMs}ms) | name="${exObj.name ?? exchangeId}" | tickers=${exTickers.length}`,
          );
          for (const t of exTickers) {
            allTickers.push({
              ...t,
              market: t.market || exObj.name || exchangeId,
              exchange_id: String(t.exchange_id ?? exchangeId),
            });
          }
        } else {
          console.log(
            `/derivatives/exchanges/${exchangeId} HTTP ${exResp.status} (${exResp.latencyMs}ms): ${exResp.rawText.slice(0, 200)}`,
          );
        }
      }
    }

    // Deduplicate tickers by (market, symbol) keeping latest
    const dedupMap = new Map<string, CoinGeckoDerivativeTicker>();
    for (const t of allTickers) {
      const key = `${(t.market ?? '').toLowerCase()}::${(t.symbol ?? '').toUpperCase()}`;
      dedupMap.set(key, t);
    }
    const combinedTickers = [...dedupMap.values()];

    // Filter for Hyperliquid and Binance (Futures) on our 4 target symbols
    const venueRegex = /(hyperliquid|binance \(futures\)|binance_futures)/i;
    const symbolRegex = /^(k|1000)?(SOL|JUP|BONK|WIF)(USDT|USD|-USD|USDC)?$/i;

    const relevant = combinedTickers.filter((t) => {
      const marketOk = venueRegex.test(t.market ?? '') || venueRegex.test(String(t.exchange_id ?? ''));
      const base = String(t.base ?? t.index_id ?? '').toUpperCase();
      const sym = (t.symbol ?? '').toUpperCase();
      const contractOk = !t.contract_type || (t.contract_type ?? '').toLowerCase() === 'perpetual';
      const assetOk =
        ['SOL', 'JUP', 'BONK', 'WIF', 'KBONK', '1000BONK'].includes(base) ||
        symbolRegex.test(sym);
      return marketOk && contractOk && assetOk;
    });

    console.log(`\nMatched ${relevant.length} Hyperliquid/Binance perpetual tickers:`);
    for (const t of relevant) {
      const rate = t.funding_rate;
      const oi = t.open_interest_usd ?? t.open_interest;
      console.log(
        `  market="${t.market}" | symbol="${t.symbol}" | base/index="${String(t.base ?? t.index_id ?? '')}" | funding_rate=${String(rate)} | oi=${String(oi)} | last=${String(t.last ?? t.price ?? '')}`,
      );
    }
    const sampleHl = relevant.find((t) => /hyperliquid/i.test(t.market ?? ''));
    if (sampleHl) {
      console.log('Raw sample Hyperliquid CG ticker:', JSON.stringify(sampleHl));
    }
    const sampleBin = relevant.find((t) => /binance/i.test(t.market ?? ''));
    if (sampleBin) {
      console.log('Raw sample Binance CG ticker:', JSON.stringify(sampleBin));
    }

    // Side-by-side comparison vs fresh Hyperliquid predictedFundings (same minute!)
    console.log(
      `\nSide-by-side CoinGecko funding_rate (${derivFetchedAt}) vs Hyperliquid predictedFundings (${freshPredTime}):`,
    );
    for (const target of TARGET_COINS) {
      const hlInfo = hlData.matchedCoins.get(target.asset);
      if (!hlInfo) continue;
      const predVenues = freshPredMap.get(hlInfo.coin) ?? [];
      const hlPerp = predVenues.find(([v]) => v === 'HlPerp')?.[1];
      const binPerp = predVenues.find(([v]) => v === 'BinPerp')?.[1];

      const cgHl = relevant.find(
        (t) =>
          /hyperliquid/i.test(t.market ?? '') &&
          (new RegExp(`^(k|1000)?${target.asset}([-_/]?USD(C|T)?)?$`, 'i').test(t.symbol) ||
            String(t.base ?? t.index_id ?? '').toUpperCase() === hlInfo.coin.toUpperCase() ||
            String(t.base ?? t.index_id ?? '').toUpperCase() === target.asset),
      );
      const cgBin = relevant.find(
        (t) =>
          /binance/i.test(t.market ?? '') &&
          /USDT$/i.test(t.symbol) &&
          new RegExp(`^(1000)?${target.asset}USDT$`, 'i').test(t.symbol),
      );

      const hlLiveRate = Number(hlInfo.ctx.funding);
      const hlPredRate = hlPerp ? Number(hlPerp.fundingRate) : null;
      const hlInterval = hlPerp?.fundingIntervalHours ?? 1;
      const binPredRate = binPerp ? Number(binPerp.fundingRate) : null;
      const binInterval = binPerp?.fundingIntervalHours ?? null;

      console.log(
        `  [${target.asset} / ${hlInfo.coin}] ` +
          `HL ctx.funding(1h)=${hlLiveRate} | HL HlPerp.pred(${hlInterval}h)=${hlPredRate ?? 'N/A'} | CG HL(${cgHl?.symbol ?? '-'}) funding_rate=${cgHl?.funding_rate ?? 'N/A'} ` +
          `(ratio CG/HL_ctx=${cgHl?.funding_rate != null && hlLiveRate !== 0 ? (cgHl.funding_rate / hlLiveRate).toFixed(2) : 'N/A'}, CG/HL_pred=${cgHl?.funding_rate != null && hlPredRate && hlPredRate !== 0 ? (cgHl.funding_rate / hlPredRate).toFixed(2) : 'N/A'}) | ` +
          `HL BinPerp.pred(${binInterval ?? '?'}h)=${binPredRate ?? 'N/A'} | CG Bin(${cgBin?.symbol ?? '-'}) funding_rate=${cgBin?.funding_rate ?? 'N/A'} ` +
          `(ratio CG/Bin_pred=${cgBin?.funding_rate != null && binPredRate && binPredRate !== 0 ? (cgBin.funding_rate / binPredRate).toFixed(2) : 'N/A'})`,
      );
    }
  } catch (err) {
    console.log(`/derivatives ERROR: ${formatError(err)}`);
  }

  // 2d. /derivatives/underlyings (Pro endpoint)
  console.log('\n--- 2d. /derivatives/underlyings ---');
  if (!hasKey) {
    console.log(
      'SKIPPED Pro /derivatives/underlyings (COINGECKO_PRO_STATUS: NEEDS_API_KEY).',
    );
  } else {
    try {
      const targetTokens = new Set([
        'solana',
        'jupiter-exchange-solana',
        'bonk',
        'dogwifcoin',
        'sol',
        'jup',
        'wif',
        'kbonk',
        '1000bonk',
      ]);
      const matchRow = (row: unknown): boolean => {
        if (!row || typeof row !== 'object') return false;
        const rec = row as Record<string, unknown>;
        const candidates = [
          rec.id,
          rec.coin_id,
          rec.symbol,
          rec.underlying,
          rec.underlying_symbol,
          rec.index_id,
          rec.name,
        ]
          .filter((v) => v !== undefined && v !== null)
          .map((v) => String(v).toLowerCase());
        return candidates.some((c) => targetTokens.has(c));
      };

      const undResp = await fetchJsonWithMeta(
        `${activeBase}/derivatives/underlyings?per_page=250&page=1`,
        { headers },
      );
      console.log(`Page 1 (?per_page=250&page=1) HTTP ${undResp.status} (${undResp.latencyMs}ms)`);
      if (!undResp.ok || undResp.json === null) {
        console.log(`Response body: ${undResp.rawText.slice(0, 500)}`);
      } else {
        let rows: unknown[] | null = null;
        if (Array.isArray(undResp.json)) {
          rows = undResp.json;
          console.log(`Top-level type: Array (page 1 length=${rows.length})`);
        } else if (typeof undResp.json === 'object') {
          const obj = undResp.json as Record<string, unknown>;
          console.log('Top-level keys:', Object.keys(obj));
          if (Array.isArray(obj.data)) {
            rows = obj.data;
            console.log(`data array length=${rows.length}`);
          } else {
            console.log('Payload sample:', JSON.stringify(obj).slice(0, 800));
          }
        }
        if (rows && rows.length > 0) {
          if (typeof rows[0] === 'object' && rows[0]) {
            console.log('Element keys:', Object.keys(rows[0] as Record<string, unknown>));
          }
          console.log('Raw sample[0]:', JSON.stringify(rows[0]));

          const allRows: unknown[] = [...rows];
          let matched = allRows.filter(matchRow);

          // If not all 4 assets found on page 1, check page 2 & page 3 (up to 750 underlyings)
          for (let page = 2; page <= 3 && matched.length < 4; page += 1) {
            const pResp = await fetchJsonWithMeta(
              `${activeBase}/derivatives/underlyings?per_page=250&page=${page}`,
              { headers },
            );
            const pRows = Array.isArray(pResp.json) ? pResp.json : [];
            console.log(
              `Page ${page} (?per_page=250&page=${page}) HTTP ${pResp.status} (${pResp.latencyMs}ms) | length=${pRows.length}`,
            );
            if (pRows.length === 0) break;
            allRows.push(...pRows);
            matched = allRows.filter(matchRow);
          }

          console.log(`Matched ${matched.length} target underlyings across ${allRows.length} rows:`);
          for (const row of matched) {
            console.log(' ', JSON.stringify(row));
          }
        }
      }
    } catch (err) {
      console.log(`/derivatives/underlyings ERROR: ${formatError(err)}`);
    }
  }

  // 2e. /onchain/networks/solana/tokens/multi/{addresses}
  console.log('\n--- 2e. /onchain/networks/solana/tokens/multi/{addresses} ---');
  if (!hasKey) {
    console.log(
      'SKIPPED Pro /onchain/networks/solana/tokens/multi/{addresses} (COINGECKO_PRO_STATUS: NEEDS_API_KEY).',
    );
  } else {
    const mintList = [
      solanaMints.get('SOL')?.mint ?? WSOL_MINT,
      solanaMints.get('JUP')?.mint ?? 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
      solanaMints.get('BONK')?.mint ?? 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
      solanaMints.get('WIF')?.mint ?? 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
    ];
    const multiUrl = `${activeBase}/onchain/networks/solana/tokens/multi/${mintList.join(',')}`;
    try {
      const multiResp = await fetchJsonWithMeta(multiUrl, { headers }, 20_000);
      console.log(`HTTP ${multiResp.status} (${multiResp.latencyMs}ms)`);
      if (!multiResp.ok || !multiResp.json || typeof multiResp.json !== 'object') {
        console.log(`Response body: ${multiResp.rawText.slice(0, 500)}`);
      } else {
        const obj = multiResp.json as Record<string, unknown>;
        console.log('Top-level keys:', Object.keys(obj));
        if (Array.isArray(obj.data)) {
          console.log(`data.length=${obj.data.length}`);
          if (obj.data.length > 0 && typeof obj.data[0] === 'object' && obj.data[0]) {
            const first = obj.data[0] as Record<string, unknown>;
            console.log('data[0] keys:', Object.keys(first));
            if (first.attributes && typeof first.attributes === 'object') {
              console.log(
                'data[0].attributes keys:',
                Object.keys(first.attributes as Record<string, unknown>),
              );
            }
            console.log('Raw data[0]:', JSON.stringify(first));
          }
          for (const item of obj.data) {
            if (!item || typeof item !== 'object') continue;
            const rec = item as {
              id?: string;
              type?: string;
              attributes?: Record<string, unknown>;
            };
            const attr = rec.attributes ?? {};
            console.log(
              `  id=${String(rec.id ?? '')} | symbol=${String(attr.symbol ?? '')} | address=${String(attr.address ?? '')} | decimals=${String(attr.decimals ?? '')} | price_usd=${String(attr.price_usd ?? 'N/A')} (typeof=${typeof attr.price_usd})`,
            );
          }
        } else {
          console.log('Payload sample:', JSON.stringify(obj).slice(0, 800));
        }
      }
    } catch (err) {
      console.log(`/onchain/networks/solana/tokens/multi ERROR: ${formatError(err)}`);
    }
  }

  return { spotPricesUsd, solanaMints };
}

async function verifyJupiter(refSolPriceUsd: number | undefined): Promise<void> {
  printSection('3. JUPITER SWAP V2 (/swap/v2/order, WITHOUT taker)');
  const apiKey = (process.env.JUPITER_API_KEY ?? '').trim();
  const baseUrl = (process.env.JUPITER_API_BASE_URL ?? DEFAULT_JUPITER_URL).replace(/\/+$/, '');
  const endpoint = `${baseUrl}/swap/v2/order`;

  console.log(`Endpoint: ${endpoint}`);
  console.log(`JUPITER_API_KEY configured: ${apiKey.length > 0 ? 'YES' : 'NO (empty)'}`);
  console.log(`Reference SOL/USD mid price: ${refSolPriceUsd ?? 'N/A'}`);

  const headers: Record<string, string> = apiKey.length > 0 ? { 'x-api-key': apiKey } : {};

  // First probe: $1,000 buy (USDC -> SOL)
  const firstParams = new URLSearchParams({
    inputMint: USDC_MINT,
    outputMint: WSOL_MINT,
    amount: String(1000 * 1_000_000),
  });
  const firstUrl = `${endpoint}?${firstParams.toString()}`;
  let firstResp: Awaited<ReturnType<typeof fetchJsonWithMeta>>;
  try {
    firstResp = await fetchJsonWithMeta(firstUrl, { headers });
  } catch (err) {
    console.log(`Initial probe ERROR: ${formatError(err)}`);
    if (!apiKey) {
      console.log('JUPITER_STATUS: NEEDS_API_KEY (JUPITER_API_KEY is empty in .env)');
    }
    return;
  }

  console.log(
    `Probe ($1,000 USDC -> SOL) HTTP ${firstResp.status} (${firstResp.latencyMs}ms)`,
  );

  if (!firstResp.ok) {
    console.log(`Raw error body: ${firstResp.rawText.slice(0, 400)}`);
    if (!apiKey && (firstResp.status === 401 || firstResp.status === 403)) {
      console.log('JUPITER_STATUS: NEEDS_API_KEY (JUPITER_API_KEY is empty in .env)');
    }
    return;
  }

  console.log('JUPITER_STATUS: OK');
  if (firstResp.json && typeof firstResp.json === 'object') {
    const obj = firstResp.json as Record<string, unknown>;
    console.log('Top-level response JSON keys:', Object.keys(obj));
    const sampleCompact = JSON.stringify(obj);
    console.log(
      `Raw $1,000 buy sample (${sampleCompact.length} bytes): ${sampleCompact.slice(0, 1200)}${sampleCompact.length > 1200 ? '...(truncated)' : ''}`,
    );
  }

  const refPrice = refSolPriceUsd && refSolPriceUsd > 0 ? refSolPriceUsd : null;

  for (let i = 0; i < JUPITER_SIZES_USD.length; i += 1) {
    const sizeUsd = JUPITER_SIZES_USD[i]!;

    // Buy leg: USDC -> SOL
    let buyResp: Awaited<ReturnType<typeof fetchJsonWithMeta>>;
    if (i === 0) {
      buyResp = firstResp;
    } else {
      await sleep(1150);
      const buyParams = new URLSearchParams({
        inputMint: USDC_MINT,
        outputMint: WSOL_MINT,
        amount: String(Math.round(sizeUsd * 1_000_000)),
      });
      buyResp = await fetchJsonWithMeta(`${endpoint}?${buyParams.toString()}`, { headers });
    }

    const buyData =
      buyResp.ok && buyResp.json && typeof buyResp.json === 'object'
        ? (buyResp.json as Record<string, unknown>)
        : null;

    // Wait >= 1100ms before Sell leg
    await sleep(1150);

    // Sell leg: SOL -> USDC (use exact bought SOL amount when available, else notional / refPrice)
    const sellLamports =
      buyData && typeof buyData.outAmount === 'string' && /^\d+$/.test(buyData.outAmount)
        ? buyData.outAmount
        : refPrice
          ? String(Math.round((sizeUsd / refPrice) * 1_000_000_000))
          : String(Math.round(10 * 1_000_000_000));

    const sellParams = new URLSearchParams({
      inputMint: WSOL_MINT,
      outputMint: USDC_MINT,
      amount: sellLamports,
    });
    const sellResp = await fetchJsonWithMeta(`${endpoint}?${sellParams.toString()}`, { headers });
    const sellData =
      sellResp.ok && sellResp.json && typeof sellResp.json === 'object'
        ? (sellResp.json as Record<string, unknown>)
        : null;

    console.log(`\n[SOL/USDC Notional $${sizeUsd.toLocaleString()}]`);
    if (buyData) {
      const inUsdc = Number(buyData.inAmount) / 1e6;
      const outSol = Number(buyData.outAmount) / 1e9;
      const buyCostBps =
        refPrice && inUsdc > 0
          ? ((inUsdc - outSol * refPrice) / inUsdc) * 10_000
          : null;
      console.log(
        `  BUY  HTTP ${buyResp.status} (${buyResp.latencyMs}ms) | inAmount=${String(buyData.inAmount)} (${inUsdc.toFixed(2)} USDC) -> outAmount=${String(buyData.outAmount)} (${outSol.toFixed(6)} SOL) | feeBps=${String(buyData.feeBps ?? 'N/A')} | router=${String(buyData.router ?? 'N/A')} | priceImpactPct=${String(buyData.priceImpactPct ?? buyData.priceImpact ?? 'N/A')} | costVsRefMid=${buyCostBps !== null ? buyCostBps.toFixed(2) + ' bps' : 'N/A'}`,
      );
    } else {
      console.log(`  BUY  FAILED HTTP ${buyResp.status}: ${buyResp.rawText.slice(0, 200)}`);
    }

    if (sellData) {
      const inSol = Number(sellData.inAmount) / 1e9;
      const outUsdc = Number(sellData.outAmount) / 1e6;
      const sellCostBps =
        refPrice && inSol > 0
          ? ((inSol * refPrice - outUsdc) / (inSol * refPrice)) * 10_000
          : null;
      console.log(
        `  SELL HTTP ${sellResp.status} (${sellResp.latencyMs}ms) | inAmount=${String(sellData.inAmount)} (${inSol.toFixed(6)} SOL) -> outAmount=${String(sellData.outAmount)} (${outUsdc.toFixed(2)} USDC) | feeBps=${String(sellData.feeBps ?? 'N/A')} | router=${String(sellData.router ?? 'N/A')} | priceImpactPct=${String(sellData.priceImpactPct ?? sellData.priceImpact ?? 'N/A')} | costVsRefMid=${sellCostBps !== null ? sellCostBps.toFixed(2) + ' bps' : 'N/A'}`,
      );
    } else {
      console.log(`  SELL FAILED HTTP ${sellResp.status}: ${sellResp.rawText.slice(0, 200)}`);
    }

    if (buyData && sellData) {
      const inUsdc = Number(buyData.inAmount) / 1e6;
      const outUsdc = Number(sellData.outAmount) / 1e6;
      const roundTripUsd = inUsdc - outUsdc;
      const roundTripBps = inUsdc > 0 ? (roundTripUsd / inUsdc) * 10_000 : NaN;
      console.log(
        `  ROUND-TRIP: $${inUsdc.toFixed(2)} -> SOL -> $${outUsdc.toFixed(2)} | totalCost=$${roundTripUsd.toFixed(4)} (${roundTripBps.toFixed(2)} bps)`,
      );
    }
  }
}

async function verifyInfrastructure(
  solanaMints: Map<'SOL' | 'JUP' | 'BONK' | 'WIF', { mint: string; decimals: number | null }>,
): Promise<void> {
  printSection('4. INFRASTRUCTURE CONNECTIVITY CHECK');

  // 4a. Redis
  const redisUrl = (process.env.REDIS_URL ?? '').trim();
  if (!redisUrl) {
    console.log('REDIS_STATUS: NOT_CONFIGURED (REDIS_URL is empty in .env)');
  } else {
    console.log(`Redis URL (sanitized): ${redactUrl(redisUrl)}`);
    const redis = new Redis(redisUrl, {
      lazyConnect: true,
      connectTimeout: 5000,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    });
    let lastRedisErr: string | null = null;
    redis.on('error', (err: Error) => {
      lastRedisErr = `${err.name}: ${err.message}`;
    });

    const start = Date.now();
    try {
      await Promise.race([
        (async () => {
          await redis.connect();
          const pong = await redis.ping();
          const latencyMs = Date.now() - start;
          console.log(`REDIS_STATUS: CONNECTED (PING=${pong}, ${latencyMs}ms)`);
        })(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Redis PING timed out after 7000ms')), 7000),
        ),
      ]);
    } catch (err) {
      console.log(`REDIS_STATUS: UNREACHABLE (${lastRedisErr ?? formatError(err)})`);
    } finally {
      redis.disconnect();
    }
  }

  // 4b. Turso
  const tursoUrl = (process.env.TURSO_DATABASE_URL ?? '').trim();
  const tursoToken = (process.env.TURSO_AUTH_TOKEN ?? '').trim();
  if (!tursoUrl) {
    console.log(
      `TURSO_STATUS: NOT_CONFIGURED (TURSO_DATABASE_URL is empty in .env; TURSO_AUTH_TOKEN is ${tursoToken ? 'SET' : 'EMPTY'})`,
    );
  } else {
    console.log(
      `Turso URL (sanitized): ${redactUrl(tursoUrl)} | TURSO_AUTH_TOKEN: ${tursoToken ? 'SET' : 'EMPTY'}`,
    );
    try {
      const { createClient } = await import('@libsql/client');
      const client = createClient({
        url: tursoUrl,
        ...(tursoToken ? { authToken: tursoToken } : {}),
      });
      const start = Date.now();
      try {
        const res = await Promise.race([
          client.execute('SELECT 1 AS ok'),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Turso SELECT 1 timed out after 8000ms')), 8000),
          ),
        ]);
        const latencyMs = Date.now() - start;
        console.log(
          `TURSO_STATUS: CONNECTED (SELECT 1 -> ${JSON.stringify(res.rows)}, ${latencyMs}ms)`,
        );
      } finally {
        client.close();
      }
    } catch (err) {
      console.log(`TURSO_STATUS: UNREACHABLE (${formatError(err)})`);
    }
  }

  // 4c. Solana RPC (on-chain slot + SPL mint decimals cross-check)
  const solanaRpcUrl = (process.env.SOLANA_RPC_URL ?? '').trim();
  if (!solanaRpcUrl) {
    console.log('SOLANA_RPC_STATUS: NOT_CONFIGURED (SOLANA_RPC_URL is empty in .env)');
  } else {
    console.log(`Solana RPC URL (sanitized): ${redactUrl(solanaRpcUrl)}`);
    try {
      const slotResp = await fetchJsonWithMeta(
        solanaRpcUrl,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSlot' }),
        },
        8000,
      );
      if (slotResp.ok && slotResp.json && typeof slotResp.json === 'object') {
        const rpcObj = slotResp.json as { result?: unknown; error?: unknown };
        console.log(
          `SOLANA_RPC_STATUS: CONNECTED (HTTP ${slotResp.status}, ${slotResp.latencyMs}ms, slot=${String(rpcObj.result ?? JSON.stringify(rpcObj.error))})`,
        );
      } else {
        console.log(
          `SOLANA_RPC_STATUS: ERROR (HTTP ${slotResp.status}: ${slotResp.rawText.slice(0, 200)})`,
        );
      }

      // Cross-verify SPL token decimals on-chain for discovered mints
      for (const [asset, info] of solanaMints.entries()) {
        if (asset === 'SOL') continue;
        const supplyResp = await fetchJsonWithMeta(
          solanaRpcUrl,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'getTokenSupply',
              params: [info.mint],
            }),
          },
          8000,
        );
        if (supplyResp.ok && supplyResp.json && typeof supplyResp.json === 'object') {
          const val = (
            supplyResp.json as { result?: { value?: { decimals?: number; uiAmountString?: string } } }
          ).result?.value;
          console.log(
            `  On-chain SPL verify [${asset}] mint=${info.mint} -> decimals=${String(val?.decimals ?? 'N/A')} (CoinGecko=${String(info.decimals)})`,
          );
        }
      }
    } catch (err) {
      console.log(`SOLANA_RPC_STATUS: UNREACHABLE (${formatError(err)})`);
    }
  }
}

async function main(): Promise<void> {
  console.log('BasisDesk — Day-1 Live API Verification');
  console.log(`Run started UTC: ${new Date().toISOString()}`);

  const hlUrl = (process.env.HYPERLIQUID_API_URL ?? DEFAULT_HYPERLIQUID_URL).trim();
  const hlData = await verifyHyperliquid(hlUrl);
  const cgData = await verifyCoinGecko(hlData);

  const refSolPrice =
    cgData.spotPricesUsd.get('SOL') ?? hlData.matchedCoins.get('SOL')?.oraclePx;
  await verifyJupiter(refSolPrice);
  await verifyInfrastructure(cgData.solanaMints);

  printSection('5. SUMMARY OF ENV KEY STATUS');
  const keyChecks: Array<{ name: string; set: boolean }> = [
    { name: 'COINGECKO_API_KEY', set: Boolean((process.env.COINGECKO_API_KEY ?? '').trim()) },
    { name: 'JUPITER_API_KEY', set: Boolean((process.env.JUPITER_API_KEY ?? '').trim()) },
    { name: 'REDIS_URL', set: Boolean((process.env.REDIS_URL ?? '').trim()) },
    { name: 'TURSO_DATABASE_URL', set: Boolean((process.env.TURSO_DATABASE_URL ?? '').trim()) },
    { name: 'TURSO_AUTH_TOKEN', set: Boolean((process.env.TURSO_AUTH_TOKEN ?? '').trim()) },
    { name: 'SOLANA_RPC_URL', set: Boolean((process.env.SOLANA_RPC_URL ?? '').trim()) },
  ];
  for (const item of keyChecks) {
    console.log(`  ${item.name}: ${item.set ? 'CONFIGURED' : 'EMPTY'}`);
  }
  console.log(`\nRun completed UTC: ${new Date().toISOString()}`);
}

main().catch((err) => {
  console.error('Fatal verification error:', formatError(err));
  process.exitCode = 1;
});
