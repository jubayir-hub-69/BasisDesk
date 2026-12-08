'use client';

import { ArrowLeft, ArrowLeftRight, BookmarkCheck, Check, Link2, RefreshCw, Wallet } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  feedFromMatrix,
  useFeedStatus,
  useNow,
  VerdictBadge,
} from '@/components/shell';
import {
  formatTokenAmount,
  shortAddress,
  useBasisWallet,
  useIsClient,
} from '@/components/wallet';
import { ASSET_REGISTRY, isDeepAssetSymbol, normalizeAssetSymbol } from '@/lib/assets';
import type { WalletTokenSymbol } from '@/lib/clients/solana-rpc';
import { DEFAULT_HURDLE_RATE_PCT, resolveMaintenanceMarginRate } from '@/lib/math';
import type { AssetDetailPayload } from '@/lib/server/matrix-service';
import { ALL_TRACKED_ASSETS, ASSETS, STANDARD_LEVERAGES, STANDARD_SIZES_USD } from '@/lib/types';
import type { LeverageTier, StandardSizeUsd } from '@/lib/types';
import { BacktestPanel } from './BacktestPanel';
import { CostWaterfall } from './CostWaterfall';
import { CrossVenueTable } from './CrossVenueTable';
import { SpotSafetyCard } from './SpotSafetyCard';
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
    <main className="mx-auto max-w-[1120px] px-4 pt-10 sm:px-8">
      <div className="space-y-6" aria-busy="true" aria-live="polite">
        <div className="bd-skeleton h-56 w-full rounded-[14px]" />
        <div className="bd-skeleton h-96 w-full rounded-[14px]" />
        <div className="bd-skeleton h-80 w-full rounded-[14px]" />
        <span className="sr-only">Loading live asset breakdown…</span>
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
    <main className="mx-auto max-w-[1120px] px-4 py-12 sm:px-8">
      <div
        role="alert"
        className="mx-auto max-w-xl rounded-[14px] border border-[#1f2733] bg-[#121821] p-8 text-center"
      >
        <h1 className="text-[20px] font-bold text-[#e8edf3]">{title}</h1>
        <p className="mx-auto mt-2 max-w-md text-[15px] text-[#9aa7b6]">{message}</p>
        {hint && <p className="mx-auto mt-1.5 max-w-md text-[13px] text-[#9aa7b6]">{hint}</p>}
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          {onRetry && (
            <button
              type="button"
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[10px] border border-[#3ea6ff] bg-[#3ea6ff] px-5 text-[15px] font-semibold text-[#06121f] transition-opacity hover:opacity-90"
              onClick={onRetry}
            >
              <RefreshCw size={15} aria-hidden="true" />
              Retry
            </button>
          )}
          <Link
            href="/"
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[10px] border border-[#2a3647] bg-transparent px-5 text-[15px] font-semibold text-[#e8edf3] transition-colors hover:border-[#3ea6ff] hover:bg-[#1b2a3d]/50"
          >
            <ArrowLeft size={15} aria-hidden="true" />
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
      <dt className="text-[13px] font-medium text-[#9aa7b6]">{label}</dt>
      <dd className={`mt-1 truncate text-[18px] font-semibold tabular-nums ${tone ?? 'text-[#e8edf3]'}`}>
        {value}
      </dd>
      {sub && <div className="mt-0.5 truncate text-[12px] tabular-nums text-[#9aa7b6]">{sub}</div>}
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
    <div className="min-w-0">
      <div className="mb-2 text-[13px] font-medium text-[#9aa7b6]">{label}</div>
      <div
        className="flex flex-wrap gap-1 rounded-[10px] border border-[#1f2733] bg-[#0b0f14] p-1"
        role="group"
        aria-label={label}
      >
        {options.map((opt) => {
          const active = opt === value;
          return (
            <button
              key={opt}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(opt)}
              className={`min-h-[44px] flex-1 rounded-[7px] px-3 text-[14px] font-semibold tabular-nums transition-colors ${
                active
                  ? 'bg-[#1b2a3d] text-white shadow-[inset_0_0_0_1px_#3ea6ff]'
                  : 'bg-transparent text-[#9aa7b6] hover:text-[#e8edf3]'
              }`}
            >
              {format(opt)}
            </button>
          );
        })}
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
  const { reportFeed, registerRefresh } = useFeedStatus();
  const {
    connected: walletConnected,
    address: walletAddress,
    balances: walletBalances,
    balanceStatus: walletBalanceStatus,
    openSwap,
    ownerHeaders,
  } = useBasisWallet();
  const now = useNow(1000);
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [sizeUsd, setSizeUsd] = useState<StandardSizeUsd>(initialSizeUsd);
  const [leverage, setLeverage] = useState<LeverageTier>(initialLeverage);
  const [horizon, setHorizon] = useState<HorizonDays>(30);
  const [hurdleRatePct, setHurdleRatePct] = useState<number>(DEFAULT_HURDLE_RATE_PCT);
  const [fixedCostInput, setFixedCostInput] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [requestTick, setRequestTick] = useState(0);
  const [blinkCopied, setBlinkCopied] = useState(false);
  const [decisionLogged, setDecisionLogged] = useState(false);
  const [loggingDecision, setLoggingDecision] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const isTier1OnDemand = symbol !== null && !isDeepAssetSymbol(symbol);
  const requestKey = `${symbol ?? 'invalid'}:${isTier1OnDemand ? sizeUsd : 'all'}:${requestTick}`;

  const triggerRefresh = useCallback(() => {
    setRequestTick((n) => n + 1);
  }, [setRequestTick]);

  useEffect(() => {
    return registerRefresh(triggerRefresh);
  }, [registerRefresh, triggerRefresh]);

  useEffect(() => {
    if (!symbol) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    fetch(`/api/assets/${symbol}?size=${sizeUsd}`, {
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
            reportFeed({
              state: 'cold',
              updatedAt: null,
              stale: false,
              dataSource: 'none',
              onRefresh: triggerRefresh,
            });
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
        reportFeed({
          ...feedFromMatrix({
            updatedAt: data.updatedAt,
            stale: data.stale,
            dataSource: data.dataSource,
          }),
          onRefresh: triggerRefresh,
        });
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
      });

    return () => {
      controller.abort();
    };
  }, [reportFeed, requestKey, symbol, sizeUsd, triggerRefresh]);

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
      data
        ? buildScenario({
            detail: data,
            sizeUsd,
            leverage,
            horizonDays: horizon,
            fixedCostUsd,
            hurdleRatePct,
          })
        : null,
    [data, sizeUsd, leverage, horizon, fixedCostUsd, hurdleRatePct],
  );

  if (!symbol) {
    return (
      <ErrorPanel
        title="Unsupported asset"
        message={`“${rawSymbol}” is not tracked by BasisDesk.`}
        hint={`Supported assets (${ALL_TRACKED_ASSETS.length}): ${ALL_TRACKED_ASSETS.join(', ')}`}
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
  const assetWalletToken =
    walletBalances && symbol in walletBalances.tokens
      ? walletBalances.tokens[symbol as WalletTokenSymbol]
      : null;
  const wsolWalletAmount = symbol === 'SOL' ? (walletBalances?.tokens.WSOL.amount ?? 0) : 0;
  const walletUsdcAmount = walletBalances?.usdcBalance ?? null;

  return (
    <main className="mx-auto max-w-[1240px] space-y-6 px-4 pt-8 sm:px-8">
      {/* Top breadcrumb & asset quick-switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/"
          className="inline-flex min-h-[44px] items-center gap-2 text-[14px] font-medium text-[#3ea6ff] transition-opacity hover:opacity-85"
        >
          <ArrowLeft size={15} aria-hidden="true" />
          Back to Carry Matrix
        </Link>

        <nav
          aria-label="Switch asset"
          className="flex flex-wrap gap-1 rounded-[10px] border border-[#1f2733] bg-[#121821] p-1"
        >
          {ASSETS.map((sym) => {
            const isCurrent = sym === symbol;
            return (
              <Link
                key={sym}
                href={`/asset/${sym}?size=${sizeUsd}&leverage=${leverage}`}
                aria-current={isCurrent ? 'page' : undefined}
                className={`inline-flex min-h-[44px] items-center rounded-[7px] px-4 text-[14px] font-semibold transition-colors ${
                  isCurrent
                    ? 'bg-[#1b2a3d] text-white shadow-[inset_0_0_0_1px_#3ea6ff]'
                    : 'text-[#9aa7b6] hover:text-[#e8edf3]'
                }`}
              >
                {sym}
              </Link>
            );
          })}
        </nav>
      </div>

      {/* Header + live metrics + interactive controls */}
      <section aria-labelledby="asset-title" className="overflow-hidden rounded-[14px] border border-[#1f2733] bg-[#121821]">
        <div className="flex flex-wrap items-start justify-between gap-5 p-6">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-3">
              <h1 id="asset-title" className="m-0 text-[30px] font-bold leading-[1.15] tracking-[-0.02em] text-[#e8edf3] sm:text-[34px]">
                {symbol}
              </h1>
              <span className="text-[16px] text-[#9aa7b6]">
                {cfg.name} · Spot / {hlCoin}-PERP
              </span>
              {priceScale > 1 && (
                <span className="inline-flex items-center rounded-full bg-[#241d0c] px-3 py-0.5 text-[12px] font-semibold tabular-nums text-[#fcd679]">
                  {hlCoin} {priceScale.toLocaleString('en-US')}x scaled
                </span>
              )}
              {flatMm !== null && (
                <span className="inline-flex items-center rounded-full bg-[#1b2a3d] px-3 py-0.5 text-[12px] font-semibold tabular-nums text-[#e8edf3]">
                  Flat {(flatMm * 100).toFixed(0)}% MM tier
                </span>
              )}
            </div>

            <div className="mt-3">
              <VerdictBadge
                label={scenario.verdict.label}
                ruleFired={scenario.ruleFired}
                showRule
              />
            </div>
          </div>

          <div className="flex shrink-0 flex-col items-end gap-3">
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-[10px] border border-[#2a3647] bg-transparent px-3.5 text-[13.5px] font-semibold text-[#e8edf3] transition-colors hover:border-[#3ea6ff] hover:bg-[#1b2a3d]/50"
                onClick={() => {
                  const actionUrl = `${window.location.origin}/api/actions/spot-leg?asset=${symbol}&amount=25`;
                  const blinkUrl = `https://dial.to/?action=solana-action:${encodeURIComponent(actionUrl)}`;
                  void navigator.clipboard?.writeText(blinkUrl).then(() => {
                    setBlinkCopied(true);
                    window.setTimeout(() => setBlinkCopied(false), 2500);
                  });
                }}
                title="Copy shareable Solana Action / Blink URL for this spot leg"
              >
                {blinkCopied ? (
                  <Check size={14} className="text-[#34d399]" aria-hidden="true" />
                ) : (
                  <Link2 size={14} className="text-[#3ea6ff]" aria-hidden="true" />
                )}
                {blinkCopied ? 'Blink copied' : 'Copy Blink'}
              </button>
              <button
                type="button"
                disabled={loggingDecision}
                className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-[10px] border border-[#2a3647] bg-transparent px-3.5 text-[13.5px] font-semibold text-[#e8edf3] transition-colors hover:border-[#3ea6ff] hover:bg-[#1b2a3d]/50 disabled:opacity-50"
                onClick={() => {
                  setLoggingDecision(true);
                  void fetch('/api/blotter/decisions', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', ...ownerHeaders },
                    body: JSON.stringify({
                      action: 'manual_log',
                      asset: symbol,
                      sizeUsd,
                      leverage,
                      horizonDays: horizon,
                      verdict: scenario.verdict.label,
                      ruleFired: scenario.ruleFired,
                      apr7d: hl?.trailing7dApr ?? null,
                      aprLive: hl?.current?.apr ?? null,
                      frictionBps: scenario.friction?.totalFrictionBps ?? null,
                      gtScore: detail.spotSafety?.gtScore ?? null,
                      top10ExLpPct: detail.spotSafety?.top10ExLpHolderPct ?? null,
                      liquidationRisePct:
                        detail.verdicts[sizeUsd]?.[leverage]?.liquidationRisePct ?? null,
                    }),
                  })
                    .then((r) => {
                      if (r.ok) {
                        setDecisionLogged(true);
                        window.setTimeout(() => setDecisionLogged(false), 3000);
                      }
                    })
                    .finally(() => setLoggingDecision(false));
                }}
              >
                <BookmarkCheck size={14} className="text-[#34d399]" aria-hidden="true" />
                {decisionLogged ? 'Logged' : loggingDecision ? 'Logging…' : 'Log decision'}
              </button>
              <button
                type="button"
                className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-[#2a3647] bg-transparent px-4 text-[14px] font-semibold text-[#e8edf3] transition-colors hover:border-[#3ea6ff] hover:bg-[#1b2a3d]/50"
                onClick={() =>
                  openSwap({ asset: symbol, side: 'buy', amountUsd: 25, matrixSizeUsd: sizeUsd })
                }
              >
                <ArrowLeftRight size={14} className="text-[#3ea6ff]" aria-hidden="true" />
                Swap spot
              </button>
              <Link
                href={blotterHref}
                className="inline-flex min-h-[44px] items-center justify-center rounded-[10px] border border-[#3ea6ff] bg-[#3ea6ff] px-5 text-[15px] font-semibold text-[#06121f] transition-opacity hover:opacity-90"
              >
                Practice with a paper trade
              </Link>
            </div>

            {isClient && walletConnected && walletAddress ? (
              <div className="flex flex-wrap items-center justify-end gap-2 rounded-[10px] border border-[#1f2733] bg-[#0b0f14] px-3 py-1.5 text-[12px] tabular-nums text-[#9aa7b6]">
                <Wallet size={13} className="text-[#34d399]" aria-hidden="true" />
                <span title={walletAddress}>{shortAddress(walletAddress)}</span>
                <span aria-hidden="true">·</span>
                {walletBalanceStatus === 'loading' && !walletBalances ? (
                  <span>Loading balance…</span>
                ) : (
                  <>
                    <span>
                      <strong className="font-semibold text-[#e8edf3]">
                        {formatTokenAmount(assetWalletToken?.amount, symbol)}
                      </strong>{' '}
                      {symbol}
                      {assetWalletToken?.usdValue !== null &&
                      assetWalletToken?.usdValue !== undefined
                        ? ` (${fmtUsd(assetWalletToken.usdValue)})`
                        : ''}
                    </span>
                    {wsolWalletAmount > 0 ? (
                      <span>+{formatTokenAmount(wsolWalletAmount, 'SOL')} WSOL</span>
                    ) : null}
                    <span aria-hidden="true">·</span>
                    <span>
                      <strong className="font-semibold text-[#e8edf3]">
                        {formatTokenAmount(walletUsdcAmount, 'USDC')}
                      </strong>{' '}
                      USDC
                    </span>
                  </>
                )}
              </div>
            ) : null}

            <div className="text-right text-[12px] tabular-nums text-[#9aa7b6]">
              Snapshot {fmtUtcDateTime(detail.updatedAt)} · age {fmtAgeSeconds(liveAgeSeconds)}
            </div>
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 border-t border-[#1f2733] px-6 py-5 sm:grid-cols-3 lg:grid-cols-6">
          <Stat label="Spot price" value={fmtPrice(asset.spotMidPrice)} sub="CoinGecko on-chain" />
          <Stat label="Perp price" value={fmtPrice(asset.perpMarkPrice)} sub={`Hyperliquid ${hlCoin}`} />
          <Stat
            label="Basis"
            value={fmtSignedBps(asset.basisBps)}
            tone={signTone(asset.basisBps)}
            sub="(perp − spot) ÷ spot"
          />
          <Stat
            label="Funding now"
            value={currentApr === null ? DASH : fmtPct(currentApr, 2)}
            tone={signTone(currentApr)}
            sub={hl?.current ? `${hl.current.intervalHours}h interval` : undefined}
          />
          <Stat
            label="7-day avg funding"
            value={trailingApr === null ? DASH : fmtPct(trailingApr, 2)}
            tone={signTone(trailingApr)}
            sub={hl ? `${hl.trailing7dSampleCount} prints` : undefined}
          />
          <Stat label="Maint. margin" value={fmtMm(asset, sizeUsd)} sub="live HL tier" />
        </dl>

        {/* Interactive trade setup controls */}
        <div className="border-t border-[#1f2733] px-6 py-5">
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-[15px] font-semibold text-[#e8edf3]">Adjust trade parameters</span>
            <span className="text-[13px] font-medium tabular-nums text-[#9aa7b6]">
              Capital needed:{' '}
              <strong className="font-semibold text-[#e8edf3]">
                {fmtUsd(sizeUsd + sizeUsd / leverage, 0)}
              </strong>{' '}
              ({fmtUsd(sizeUsd, 0)} in {symbol} + {fmtUsd(sizeUsd / leverage, 0)} margin)
            </span>
          </div>

          <div className="grid grid-cols-1 gap-5 md:grid-cols-[1fr_1fr_1.3fr]">
            <Segmented
              label="How much to invest"
              options={STANDARD_SIZES_USD}
              value={sizeUsd}
              onChange={setSizeUsd}
              format={(v) => `$${v.toLocaleString('en-US')}`}
            />
            <Segmented
              label="Leverage on the short"
              options={STANDARD_LEVERAGES}
              value={leverage}
              onChange={setLeverage}
              format={(v) => `${v}x`}
            />
            <Segmented
              label="How long to hold"
              options={HORIZONS}
              value={horizon}
              onChange={setHorizon}
              format={(v) => `${v} days`}
            />
          </div>

          <div className="mt-4">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              aria-expanded={showAdvanced}
              className="inline-flex min-h-[44px] items-center text-[14px] font-medium text-[#3ea6ff] transition-opacity hover:opacity-85"
            >
              {showAdvanced
                ? 'Hide advanced controls'
                : `Advanced: ${hurdleRatePct > 0 ? `${hurdleRatePct.toFixed(1)}% USDC hurdle` : 'no hurdle'}${fixedCostUsd > 0 ? ` · ${fmtUsd(fixedCostUsd)} fixed cost` : ' · fixed / bridge cost'}`}
            </button>

            {showAdvanced && (
              <div className="mt-3 flex flex-wrap items-end gap-6 border-t border-[#1f2733] pt-4">
                <div>
                  <div className="mb-1.5 text-[13px] font-medium text-[#9aa7b6]">
                    Minimum annualized RoC hurdle (USDC benchmark)
                  </div>
                  <div
                    className="inline-flex flex-wrap gap-1 rounded-[10px] border border-[#1f2733] bg-[#0b0f14] p-1"
                    role="group"
                    aria-label="Minimum annualized RoC hurdle"
                  >
                    {[0, 4, 6, 8].map((rate) => {
                      const active = hurdleRatePct === rate;
                      return (
                        <button
                          key={rate}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setHurdleRatePct(rate)}
                          className={`min-h-[44px] rounded-[7px] px-3 text-[13px] font-semibold tabular-nums transition-colors ${
                            active
                              ? 'bg-[#1b2a3d] text-white shadow-[inset_0_0_0_1px_#3ea6ff]'
                              : 'bg-transparent text-[#9aa7b6] hover:text-[#e8edf3]'
                          }`}
                        >
                          {rate === 0 ? 'Off (0%)' : `${rate}%`}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="max-w-xs">
                  <label htmlFor="fixed-cost" className="mb-1.5 block text-[13px] font-medium text-[#9aa7b6]">
                    Fixed / bridge cost (USD)
                  </label>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[14px] text-[#9aa7b6]">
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
                      className="min-h-[44px] w-full rounded-[10px] border border-[#1f2733] bg-[#0b0f14] pl-7 pr-3.5 text-[15px] tabular-nums text-[#e8edf3] focus-visible:border-[#3ea6ff] focus-visible:outline-none"
                    />
                  </div>
                  {fixedCostInvalid && (
                    <p id="fixed-cost-err" className="mt-1 text-[12px] text-[#fbbf24]">
                      Enter a non-negative amount
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      <CostWaterfall scenario={scenario} />

      <SpotSafetyCard symbol={symbol} safety={detail.spotSafety ?? null} />

      <StressPanel
        symbol={symbol}
        sizeUsd={sizeUsd}
        marginTiers={asset.marginTiers}
        entryPerp={asset.perpMarkPrice}
        selectedLeverage={leverage}
      />

      <BacktestPanel
        symbol={symbol}
        scenario={scenario}
        history={detail.fundingHistory30d}
      />

      <SqueezeRadarChart
        symbol={symbol}
        history={detail.fundingHistory30d}
        fundingPercentile30d={asset.fundingPercentile30d ?? hl?.fundingPercentile30d ?? null}
        oiChange24hPct={asset.oiChange24hPct}
        oiChange1hPct={asset.oiChange1hPct ?? null}
        openInterestUsd={asset.openInterestUsd}
        openInterestSource={typeof hl?.openInterestUsd === 'number' ? 'hyperliquid' : 'coingecko'}
        trailing7dApr={hl?.trailing7dApr ?? null}
        trailing7dSampleCount={hl?.trailing7dSampleCount ?? null}
      />

      <CrossVenueTable symbol={symbol} venues={detail.venues} />
    </main>
  );
}

function fmtMm(asset: NonNullable<AssetDetailPayload['asset']>, sizeUsd: number): string {
  try {
    return fmtPctFromFraction(resolveMaintenanceMarginRate(sizeUsd, asset.marginTiers), 2);
  } catch {
    return DASH;
  }
}
