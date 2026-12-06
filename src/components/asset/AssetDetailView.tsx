'use client';

import { ArrowLeft, ArrowLeftRight, ArrowUpRight, RefreshCw, Wallet } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  feedFromMatrix,
  StaleBanner,
  useFeedStatus,
  useNow,
  VerdictBadge,
  verdictToneClass,
} from '@/components/shell';
import {
  formatTokenAmount,
  shortAddress,
  useBasisWallet,
  useIsClient,
} from '@/components/wallet';
import { ASSET_REGISTRY, normalizeAssetSymbol } from '@/lib/assets';
import { resolveMaintenanceMarginRate } from '@/lib/math';
import type { AssetDetailPayload } from '@/lib/server/matrix-service';
import { ASSETS, STANDARD_LEVERAGES, STANDARD_SIZES_USD } from '@/lib/types';
import type { LeverageTier, StandardSizeUsd } from '@/lib/types';
import { CostWaterfall } from './CostWaterfall';
import { CrossVenueTable } from './CrossVenueTable';
import { SqueezeRadarChart } from './SqueezeRadarChart';
import { StressPanel } from './StressPanel';
import {
  DASH,
  fmtAgeSeconds,
  fmtPct,
  fmtPctFromFraction,
  fmtPrice,
  fmtSignedBps,
  fmtUsd,
  fmtUtcDateTime,
  signTone,
} from './format';
import { buildScenario, HORIZONS, type HorizonDays } from './model';

const REFRESH_MS = 30_000;

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error'; httpStatus: number | null; code: string | null; message: string }
  | { kind: 'ok'; data: AssetDetailPayload };

interface ErrorBody {
  error?: string;
  code?: string;
  supportedAssets?: string[];
}

function Skeleton() {
  return (
    <main className="mx-auto max-w-[1360px] px-4 py-6 sm:px-6 sm:py-8">
      <div className="space-y-5" aria-busy="true" aria-live="polite">
        <div className="bd-skeleton h-52 w-full rounded-[14px]" />
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          <div className="bd-skeleton h-[440px] rounded-[14px]" />
          <div className="bd-skeleton h-[440px] rounded-[14px]" />
        </div>
        <div className="bd-skeleton h-96 w-full rounded-[14px]" />
        <span className="sr-only">Loading live asset detail…</span>
      </div>
    </main>
  );
}

function ErrorPanel({
  title,
  message,
  hint,
  onRetry,
}: {
  title: string;
  message: string;
  hint?: string;
  onRetry?: () => void;
}) {
  return (
    <main className="mx-auto max-w-[1360px] px-4 py-8 sm:px-6 sm:py-12">
      <div role="alert" className="bd-card mx-auto max-w-xl p-8 text-center">
        <h1 className="text-base font-semibold text-ink">{title}</h1>
        <p className="mx-auto mt-2 max-w-md text-sm text-ink-2">{message}</p>
        {hint && <p className="mx-auto mt-1.5 max-w-md text-xs text-ink-3">{hint}</p>}
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          {onRetry && (
            <button type="button" className="bd-btn bd-btn-primary" onClick={onRetry}>
              <RefreshCw size={13} aria-hidden="true" />
              Retry
            </button>
          )}
          <Link href="/" className="bd-btn">
            <ArrowLeft size={13} aria-hidden="true" />
            Back to Carry Matrix
          </Link>
        </div>
      </div>
    </main>
  );
}

function Stat({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="bd-eyebrow">{label}</dt>
      <dd className={`mt-2 truncate font-mono text-[18px] font-semibold tabular-nums ${tone ?? 'text-ink'}`}>
        {value}
      </dd>
      {sub && <div className="mt-1 truncate font-mono text-[10.5px] tabular-nums text-ink-3">{sub}</div>}
    </div>
  );
}

function Segmented<T extends number>({
  label,
  options,
  value,
  onChange,
  format,
}: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (v: T) => void;
  format: (v: T) => string;
}) {
  return (
    <div>
      <div className="bd-eyebrow mb-2">{label}</div>
      <div className="bd-seg" role="group" aria-label={label}>
        {options.map((opt) => (
          <button
            key={opt}
            type="button"
            aria-pressed={opt === value}
            onClick={() => onChange(opt)}
            className="font-mono tabular-nums"
          >
            {format(opt)}
          </button>
        ))}
      </div>
    </div>
  );
}

export interface AssetDetailViewProps {
  symbol: string;
  initialSizeUsd?: StandardSizeUsd;
  initialLeverage?: LeverageTier;
}

export function AssetDetailView({
  symbol: rawSymbol,
  initialSizeUsd = 10000,
  initialLeverage = 2,
}: AssetDetailViewProps) {
  const symbol = normalizeAssetSymbol(rawSymbol);
  const isClient = useIsClient();
  const { feed, reportFeed } = useFeedStatus();
  const {
    connected: walletConnected,
    address: walletAddress,
    balances: walletBalances,
    balanceStatus: walletBalanceStatus,
    openSwap,
  } = useBasisWallet();
  const now = useNow(1000);
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [sizeUsd, setSizeUsd] = useState<StandardSizeUsd>(initialSizeUsd);
  const [leverage, setLeverage] = useState<LeverageTier>(initialLeverage);
  const [horizon, setHorizon] = useState<HorizonDays>(30);
  const [fixedCostInput, setFixedCostInput] = useState('');
  const [requestTick, setRequestTick] = useState(0);
  const [completedKey, setCompletedKey] = useState<string>('');
  const abortRef = useRef<AbortController | null>(null);

  const requestKey = `${symbol ?? 'invalid'}:${requestTick}`;
  const refreshing = Boolean(symbol) && completedKey !== requestKey;

  const triggerRefresh = useCallback(() => {
    setRequestTick((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!symbol) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    fetch(`/api/assets/${symbol}`, {
      cache: 'no-store',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    })
      .then(async (res) => {
        if (!res.ok) {
          let body: ErrorBody = {};
          try {
            body = (await res.json()) as ErrorBody;
          } catch {
            // non-JSON error body
          }
          if (res.status === 503 && body.code === 'MATRIX_COLD') {
            reportFeed({ state: 'cold', updatedAt: null, stale: false, dataSource: 'none' });
          }
          setState((prev) =>
            prev.kind === 'ok'
              ? prev
              : {
                  kind: 'error',
                  httpStatus: res.status,
                  code: body.code ?? null,
                  message: body.error ?? `Request failed with HTTP ${res.status}`,
                },
          );
          return;
        }
        const data = (await res.json()) as AssetDetailPayload;
        reportFeed(
          feedFromMatrix({
            updatedAt: data.updatedAt,
            stale: data.stale,
            dataSource: data.dataSource,
          }),
        );
        setState({ kind: 'ok', data });
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setState((prev) =>
          prev.kind === 'ok'
            ? prev
            : {
                kind: 'error',
                httpStatus: null,
                code: 'NETWORK',
                message: 'Could not reach the BasisDesk API.',
              },
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setCompletedKey(requestKey);
        }
      });

    return () => {
      controller.abort();
    };
  }, [reportFeed, requestKey, symbol]);

  useEffect(() => {
    if (!symbol) return;
    const id = window.setInterval(() => setRequestTick((n) => n + 1), REFRESH_MS);
    return () => window.clearInterval(id);
  }, [symbol]);

  const fixedCostUsd = useMemo(() => {
    const n = Number(fixedCostInput);
    return fixedCostInput.trim() !== '' && Number.isFinite(n) && n >= 0 ? n : 0;
  }, [fixedCostInput]);
  const fixedCostInvalid =
    fixedCostInput.trim() !== '' && !(Number.isFinite(Number(fixedCostInput)) && Number(fixedCostInput) >= 0);

  const data = state.kind === 'ok' ? state.data : null;
  const scenario = useMemo(
    () =>
      data ? buildScenario({ detail: data, sizeUsd, leverage, horizonDays: horizon, fixedCostUsd }) : null,
    [data, sizeUsd, leverage, horizon, fixedCostUsd],
  );

  if (!symbol) {
    return (
      <ErrorPanel
        title="Unsupported asset"
        message={`“${rawSymbol}” is not tracked by BasisDesk.`}
        hint={`Supported assets: ${ASSETS.join(', ')}`}
      />
    );
  }

  if (state.kind === 'loading') {
    return <Skeleton />;
  }

  if (state.kind === 'error') {
    const { httpStatus, code, message } = state;
    if (httpStatus === 404) {
      return <ErrorPanel title="Asset not found" message={message} onRetry={triggerRefresh} />;
    }
    if (httpStatus === 400) {
      return <ErrorPanel title="Unsupported asset" message={message} hint={`Supported assets: ${ASSETS.join(', ')}`} />;
    }
    if (httpStatus === 503) {
      return (
        <ErrorPanel
          title={code === 'MATRIX_COLD' ? 'Carry matrix is warming up' : 'Data temporarily unavailable'}
          message={message}
          hint={
            code === 'MATRIX_COLD'
              ? 'The collector has not published a snapshot yet. No placeholder figures are shown.'
              : 'Storage could not be reached. Retry in a moment.'
          }
          onRetry={triggerRefresh}
        />
      );
    }
    return <ErrorPanel title="Could not load asset" message={message} onRetry={triggerRefresh} />;
  }

  const detail = state.data;
  const asset = detail.asset;
  const cfg = ASSET_REGISTRY[symbol];
  const hl = detail.venues.hyperliquid;

  if (!asset || !scenario) {
    return (
      <ErrorPanel
        title={`No snapshot for ${symbol}`}
        message="The latest carry matrix does not include this asset yet."
        onRetry={triggerRefresh}
      />
    );
  }

  let flatMm: number | null = null;
  if (asset.marginTiers.length === 1) {
    try {
      flatMm = resolveMaintenanceMarginRate(sizeUsd, asset.marginTiers);
    } catch {
      flatMm = null;
    }
  }
  const priceScale = asset.hyperliquidPriceScale ?? cfg.hyperliquidPriceScale;
  const hlCoin = asset.hyperliquidCoin ?? cfg.hyperliquidCoin;
  const currentApr = hl?.current ? hl.current.apr * 100 : null;
  const trailingApr = typeof hl?.trailing7dApr === 'number' ? hl.trailing7dApr * 100 : null;
  const liveAgeSeconds = Math.max(detail.ageSeconds, Math.floor((now - detail.updatedAt) / 1000));
  const blotterHref = `/blotter?asset=${symbol}&size=${sizeUsd}&leverage=${leverage}`;
  const shellAlreadyShowsStale = feed.stale && feed.state === 'stale';
  const assetWalletToken = walletBalances?.tokens[symbol] ?? null;
  const wsolWalletAmount = symbol === 'SOL' ? (walletBalances?.tokens.WSOL.amount ?? 0) : 0;
  const walletUsdcAmount = walletBalances?.usdcBalance ?? null;

  return (
    <>
      {detail.stale && !shellAlreadyShowsStale && (
        <StaleBanner updatedAt={detail.updatedAt} dataSource={detail.dataSource} />
      )}

      <main className="mx-auto max-w-[1360px] space-y-5 px-4 py-6 sm:px-6 sm:py-8">
        {/* Top breadcrumb & asset quick-switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-ink-2 transition-colors duration-150 hover:text-ink"
          >
            <ArrowLeft size={14} aria-hidden="true" />
            Back to Carry Matrix
          </Link>

          <nav aria-label="Switch asset" className="flex items-center gap-1">
            {ASSETS.map((sym) => {
              const isCurrent = sym === symbol;
              return (
                <Link
                  key={sym}
                  href={`/asset/${sym}`}
                  aria-current={isCurrent ? 'page' : undefined}
                  className={`rounded-md px-2.5 py-1 font-mono text-[12px] font-medium transition-colors duration-150 ${
                    isCurrent
                      ? 'bg-[rgba(56,189,248,0.12)] text-[#e8f7ff] ring-1 ring-inset ring-[rgba(56,189,248,0.32)]'
                      : 'text-ink-3 hover:bg-white/[0.04] hover:text-ink'
                  }`}
                >
                  {sym}
                </Link>
              );
            })}
          </nav>
        </div>

        {/* Header + desk controls */}
        <section aria-labelledby="asset-title" className="bd-card overflow-hidden">
          <div className="flex flex-wrap items-start justify-between gap-4 px-5 pb-5 pt-5">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <h1 id="asset-title" className="text-[26px] font-semibold leading-none tracking-[-0.02em] text-ink">
                  {symbol}
                </h1>
                <span className="text-[13.5px] text-ink-3">
                  {cfg.name} · Spot / {hlCoin}-PERP
                </span>
                {priceScale > 1 && (
                  <span className="bd-pill tone-friction">
                    <span className="bd-dot" aria-hidden="true" />
                    {hlCoin} {priceScale.toLocaleString('en-US')}x scaled
                  </span>
                )}
                {flatMm !== null && (
                  <span className="bd-pill tone-neutral">
                    flat {(flatMm * 100).toFixed(0)}% MM tier
                  </span>
                )}
              </div>

              {/* Verdict badge + explicit ruleFired callout */}
              <div
                className={`mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-white/[0.07] bg-white/[0.02] px-3.5 py-2.5 ${verdictToneClass(
                  scenario.verdict.label,
                )}`}
              >
                <VerdictBadge label={scenario.verdict.label} ruleFired={scenario.ruleFired} />
                <p className="min-w-0 flex-1 font-mono text-[12px] leading-snug tabular-nums text-ink-2">
                  {scenario.ruleFired}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 flex-col items-end gap-2.5">
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  className="bd-btn bd-btn-icon"
                  onClick={triggerRefresh}
                  disabled={refreshing}
                  aria-label="Refresh asset snapshot"
                  title="Refresh snapshot"
                >
                  <RefreshCw size={13} className={refreshing ? 'bd-spin' : ''} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="bd-btn border-[rgba(56,189,248,0.32)] bg-[rgba(56,189,248,0.08)] text-[#e8f7ff] hover:border-[rgba(56,189,248,0.52)] hover:bg-[rgba(56,189,248,0.14)]"
                  onClick={() => openSwap({ asset: symbol, side: 'buy', amountUsd: 25 })}
                >
                  <ArrowLeftRight size={13.5} className="text-accent" aria-hidden="true" />
                  Swap Spot (Jupiter V2)
                </button>
                <Link href={blotterHref} className="bd-btn bd-btn-primary">
                  Open Paper Position
                  <ArrowUpRight size={14} aria-hidden="true" />
                </Link>
              </div>
              {isClient && walletConnected && walletAddress ? (
                <div className="flex flex-wrap items-center justify-end gap-2 rounded-md border border-[rgba(16,185,129,0.22)] bg-[rgba(16,185,129,0.05)] px-2.5 py-1 font-mono text-[11px] tabular-nums text-ink-2">
                  <Wallet size={11.5} className="text-emerald-400" aria-hidden="true" />
                  <span className="text-ink-3" title={walletAddress}>
                    {shortAddress(walletAddress)}
                  </span>
                  <span className="text-ink-3" aria-hidden="true">
                    ·
                  </span>
                  {walletBalanceStatus === 'loading' && !walletBalances ? (
                    <span className="text-ink-3">Loading balance…</span>
                  ) : (
                    <>
                      <span>
                        <strong className="font-semibold text-ink">
                          {formatTokenAmount(assetWalletToken?.amount, symbol)}
                        </strong>{' '}
                        {symbol}
                        {assetWalletToken?.usdValue !== null &&
                        assetWalletToken?.usdValue !== undefined
                          ? ` (${fmtUsd(assetWalletToken.usdValue)})`
                          : ''}
                      </span>
                      {wsolWalletAmount > 0 ? (
                        <span className="text-ink-3">
                          +{formatTokenAmount(wsolWalletAmount, 'SOL')} WSOL
                        </span>
                      ) : null}
                      <span className="text-ink-3" aria-hidden="true">
                        ·
                      </span>
                      <span>
                        <strong className="font-medium text-ink">
                          {formatTokenAmount(walletUsdcAmount, 'USDC')}
                        </strong>{' '}
                        USDC
                      </span>
                    </>
                  )}
                </div>
              ) : null}
              <div className="text-right font-mono text-[11px] tabular-nums text-ink-3">
                <div>Snapshot {fmtUtcDateTime(detail.updatedAt)}</div>
                <div className="mt-0.5 text-ink-3/80">
                  age {fmtAgeSeconds(liveAgeSeconds)} · {detail.dataSource === 'redis' ? 'Redis live' : 'Turso fallback'}
                </div>
              </div>
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-x-6 gap-y-4 border-t border-white/[0.07] px-5 py-4 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Spot mid" value={fmtPrice(asset.spotMidPrice)} sub="CoinGecko on-chain" />
            <Stat label="Perp mark" value={fmtPrice(asset.perpMarkPrice)} sub={`Hyperliquid ${hlCoin}`} />
            <Stat
              label="Basis"
              value={fmtSignedBps(asset.basisBps)}
              tone={signTone(asset.basisBps)}
              sub="(mark − spot) / spot"
            />
            <Stat
              label="Funding APR now"
              value={currentApr === null ? DASH : fmtPct(currentApr, 2)}
              tone={signTone(currentApr)}
              sub={hl?.current ? `${hl.current.intervalHours}h interval` : undefined}
            />
            <Stat
              label="7d avg APR"
              value={trailingApr === null ? DASH : fmtPct(trailingApr, 2)}
              tone={signTone(trailingApr)}
              sub={hl ? `${hl.trailing7dSampleCount} prints` : undefined}
            />
            <Stat label="Maint. margin m" value={fmtMm(asset, sizeUsd)} sub="live HL tier" />
          </dl>

          {/* Interactive desk controls */}
          <div className="flex flex-wrap items-end gap-x-6 gap-y-4 border-t border-white/[0.07] bg-white/[0.012] px-5 py-4">
            <Segmented
              label="Size"
              options={STANDARD_SIZES_USD}
              value={sizeUsd}
              onChange={setSizeUsd}
              format={(v) => `$${v.toLocaleString('en-US')}`}
            />
            <Segmented
              label="Leverage"
              options={STANDARD_LEVERAGES}
              value={leverage}
              onChange={setLeverage}
              format={(v) => `${v}x`}
            />
            <Segmented
              label="Horizon"
              options={HORIZONS}
              value={horizon}
              onChange={setHorizon}
              format={(v) => `${v}d`}
            />
            <div>
              <label htmlFor="fixed-cost" className="bd-eyebrow mb-2 block">
                Fixed / bridging cost
              </label>
              <div className="relative">
                <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 font-mono text-xs text-ink-3">
                  $
                </span>
                <input
                  id="fixed-cost"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="0.01"
                  placeholder="0.00"
                  value={fixedCostInput}
                  onChange={(e) => setFixedCostInput(e.target.value)}
                  aria-invalid={fixedCostInvalid || undefined}
                  aria-describedby={fixedCostInvalid ? 'fixed-cost-err' : undefined}
                  className="bd-input w-32 pl-6 font-mono tabular-nums"
                />
              </div>
              {fixedCostInvalid && (
                <p id="fixed-cost-err" className="mt-1 text-[11px] text-neg">
                  Enter a non-negative amount
                </p>
              )}
            </div>
            <div className="ml-auto max-w-sm text-[11.5px] leading-relaxed text-ink-3">
              Recalculates waterfall, carry, and verdict live via BasisDesk math. Capital{' '}
              <span className="font-mono tabular-nums text-ink-2">{fmtUsd(sizeUsd + sizeUsd / leverage)}</span>.
            </div>
          </div>
        </section>

        <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2">
          <CostWaterfall scenario={scenario} />
          <StressPanel
            symbol={symbol}
            sizeUsd={sizeUsd}
            marginTiers={asset.marginTiers}
            entryPerp={asset.perpMarkPrice}
            selectedLeverage={leverage}
          />
        </div>

        <SqueezeRadarChart
          symbol={symbol}
          history={detail.fundingHistory30d}
          fundingPercentile30d={asset.fundingPercentile30d ?? hl?.fundingPercentile30d ?? null}
          oiChange24hPct={asset.oiChange24hPct}
          oiChange1hPct={asset.oiChange1hPct ?? null}
          openInterestUsd={asset.openInterestUsd}
        />

        <CrossVenueTable symbol={symbol} venues={detail.venues} />
      </main>
    </>
  );
}

function fmtMm(asset: NonNullable<AssetDetailPayload['asset']>, sizeUsd: number): string {
  try {
    return fmtPctFromFraction(resolveMaintenanceMarginRate(sizeUsd, asset.marginTiers), 2);
  } catch {
    return DASH;
  }
}
