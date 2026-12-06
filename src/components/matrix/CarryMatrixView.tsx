'use client';

import { AlertCircle, Clock, Database, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BPS_PER_UNIT,
  computeCapitalRequiredUsd,
  computeCarryAnalysis,
  computeDailyFundingUsd,
  computeShortLiquidationPriceRiseFraction,
  computeTotalFriction,
  evaluateCarryVerdict,
  resolveMaintenanceMarginRate,
  type PerpSlippageSource,
} from '@/lib/math';
import {
  ASSETS,
  type AssetSymbol,
  type LeverageTier,
  type MatrixSnapshotPayload,
  type StandardSizeUsd,
} from '@/lib/types';
import {
  EM_DASH,
  feedFromMatrix,
  formatApr,
  formatBps,
  formatPct,
  formatRelativeAge,
  formatTimestampUtc,
  formatUsd,
  median,
  useFeedStatus,
  useNow,
} from '@/components/shell';
import { WalletBalanceBar, useBasisWallet } from '@/components/wallet';
import { MatrixControls, type HorizonDays } from './MatrixControls';
import { MatrixTable, type ComputedMatrixRow } from './MatrixTable';

const AUTO_REFRESH_MS = 30_000;

interface MatrixApiPayload extends MatrixSnapshotPayload {
  ageSeconds?: number;
}

type FetchState =
  | { status: 'loading' }
  | { status: 'ready'; payload: MatrixApiPayload; fetchedAt: number }
  | { status: 'cold'; message: string; checkedAt: number }
  | { status: 'error'; message: string; code?: string; checkedAt: number };

function parseFixedCost(raw: string): { value: number; valid: boolean } {
  const trimmed = raw.trim();
  if (trimmed === '') return { value: 0, valid: true };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { value: 0, valid: false };
  }
  return { value: parsed, valid: true };
}

function computeMatrixRows(
  payload: MatrixSnapshotPayload,
  sizeUsd: StandardSizeUsd,
  leverage: LeverageTier,
  horizonDays: HorizonDays,
  fixedCostUsd: number,
): ComputedMatrixRow[] {
  return ASSETS.map((symbol: AssetSymbol): ComputedMatrixRow => {
    const asset = payload.assets[symbol] ?? null;
    const venues = payload.venues[symbol];
    const hlVenue = venues?.hyperliquid ?? null;
    const quotePair = payload.quotes[symbol]?.[sizeUsd] ?? null;
    const precomputed = payload.verdicts[symbol]?.[sizeUsd]?.[leverage] ?? null;

    const trailing7dAvgHourlyRate = hlVenue?.trailing7dHourlyRate ?? null;
    const currentHourlyRate = hlVenue?.current?.hourlyRate ?? null;
    const trailing7dFundingApr =
      hlVenue?.trailing7dApr ?? precomputed?.trailing7dFundingApr ?? null;
    const currentFundingApr =
      hlVenue?.current?.apr ?? precomputed?.currentFundingApr ?? null;
    const trailing7dSampleCount = hlVenue?.trailing7dSampleCount ?? 0;

    const spotCostUsd = quotePair?.roundTripCostUsd ?? precomputed?.spotCostUsd ?? null;
    const capitalRequiredUsd = computeCapitalRequiredUsd(sizeUsd, leverage);

    // Resolve live maintenance margin rate & liquidation rise from Hyperliquid marginTiers.
    let maintenanceMarginRate: number | null = null;
    let liquidationRisePct: number | null = precomputed?.liquidationRisePct ?? null;

    if (asset && asset.marginTiers.length > 0) {
      try {
        maintenanceMarginRate = resolveMaintenanceMarginRate(sizeUsd, asset.marginTiers);
        liquidationRisePct =
          computeShortLiquidationPriceRiseFraction(leverage, maintenanceMarginRate) * 100;
      } catch {
        maintenanceMarginRate = null;
      }
    }

    const fundingPercentile30d = asset?.fundingPercentile30d ?? null;
    const oiChange24hPct = asset?.oiChange24hPct ?? null;

    if (spotCostUsd !== null) {
      // Preserve live L2 orderbook slippage rate when available; otherwise fall back to explicit 2 bps assumption.
      const slippageSourceHint =
        precomputed?.perpSlippageSource ?? asset?.perpSlippageSource ?? 'assumption_2bps';
      let orderBookSlippageRate: number | null = null;
      if (slippageSourceHint === 'orderbook') {
        const bps = asset?.perpSlippageBpsBySize?.[sizeUsd];
        if (typeof bps === 'number' && Number.isFinite(bps) && bps >= 0) {
          orderBookSlippageRate = bps / BPS_PER_UNIT;
        } else if (
          typeof precomputed?.perpSlippageUsd === 'number' &&
          Number.isFinite(precomputed.perpSlippageUsd) &&
          precomputed.perpSlippageUsd >= 0
        ) {
          orderBookSlippageRate = precomputed.perpSlippageUsd / (2 * sizeUsd);
        }
      }

      const friction = computeTotalFriction({
        notionalUsd: sizeUsd,
        spotCostUsd,
        orderBookSlippageRate,
        fixedCostUsd,
      });

      const carry = computeCarryAnalysis({
        notionalUsd: sizeUsd,
        leverage,
        totalFrictionUsd: friction.totalFrictionUsd,
        trailing7dAvgHourlyRate,
        currentHourlyRate,
        horizonDays,
      });

      const primary = carry.trailing7d;
      const breakevenDays = primary?.breakevenDays ?? null;
      const verdict = evaluateCarryVerdict({
        trailing7dAvgHourlyRate,
        breakevenDays,
        fundingPercentile30d,
        oiChange24hPct,
      });

      return {
        symbol,
        asset,
        venues,
        trailing7dFundingApr,
        trailing7dSampleCount,
        currentFundingApr,
        dailyFundingUsd: primary?.dailyFundingUsd ?? null,
        totalFrictionUsd: friction.totalFrictionUsd,
        totalFrictionBps: friction.totalFrictionBps,
        spotCostUsd: friction.spotCostUsd,
        perpTotalUsd: friction.perpTotalUsd,
        perpSlippageSource: friction.perpSlippageSource,
        fixedCostUsd: friction.fixedCostUsd,
        breakevenDays,
        netCarryUsd: primary?.netCarryUsd ?? null,
        returnOnCapital: primary?.returnOnCapital ?? null,
        annualizedRoc: primary?.annualizedRoc ?? null,
        capitalRequiredUsd: carry.capitalRequiredUsd,
        liquidationRisePct,
        maintenanceMarginRate,
        verdictLabel: verdict.label,
        ruleFired: verdict.ruleFired,
      };
    }

    // Missing spot quote: never fabricate friction, breakeven, or net yield.
    const dailyFundingUsd =
      trailing7dAvgHourlyRate !== null
        ? computeDailyFundingUsd(sizeUsd, trailing7dAvgHourlyRate)
        : null;

    const verdict = evaluateCarryVerdict({
      trailing7dAvgHourlyRate,
      breakevenDays: null,
      fundingPercentile30d,
      oiChange24hPct,
    });

    const ruleFired =
      verdict.label === 'HIGH FRICTION'
        ? 'Spot quote unavailable (cannot compute friction or breakeven)'
        : verdict.ruleFired;

    const fallbackSlippageSource: PerpSlippageSource | null =
      precomputed?.perpSlippageSource ?? asset?.perpSlippageSource ?? null;

    return {
      symbol,
      asset,
      venues,
      trailing7dFundingApr,
      trailing7dSampleCount,
      currentFundingApr,
      dailyFundingUsd,
      totalFrictionUsd: null,
      totalFrictionBps: null,
      spotCostUsd: null,
      perpTotalUsd: null,
      perpSlippageSource: fallbackSlippageSource,
      fixedCostUsd,
      breakevenDays: null,
      netCarryUsd: null,
      returnOnCapital: null,
      annualizedRoc: null,
      capitalRequiredUsd,
      liquidationRisePct,
      maintenanceMarginRate,
      verdictLabel: verdict.label,
      ruleFired,
    };
  });
}

export function CarryMatrixView() {
  const { reportFeed, refreshLedgerCount } = useFeedStatus();
  const { connected, balances, openSwap } = useBasisWallet();
  const now = useNow();

  const [sizeUsd, setSizeUsd] = useState<StandardSizeUsd>(10_000);
  const [leverage, setLeverage] = useState<LeverageTier>(3);
  const [horizonDays, setHorizonDays] = useState<HorizonDays>(30);
  const [fixedCostInput, setFixedCostInput] = useState<string>('0');

  const [state, setState] = useState<FetchState>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const { value: fixedCostUsd, valid: fixedCostValid } = useMemo(
    () => parseFixedCost(fixedCostInput),
    [fixedCostInput],
  );

  const loadMatrix = useCallback(
    async (isManual = false) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (isManual) setRefreshing(true);

      try {
        const res = await fetch('/api/matrix', {
          cache: 'no-store',
          signal: controller.signal,
        });
        const checkedAt = Date.now();

        if (res.status === 503) {
          let code: string | undefined;
          let message = 'Carry matrix has not been populated by the collector yet.';
          try {
            const body = (await res.json()) as { error?: string; code?: string };
            code = body.code;
            if (body.error) message = body.error;
          } catch {
            /* keep default message */
          }

          if (code === 'MATRIX_COLD') {
            setState({ status: 'cold', message, checkedAt });
            reportFeed({
              state: 'cold',
              updatedAt: null,
              stale: false,
              dataSource: 'none',
            });
          } else {
            setState({ status: 'error', message, code, checkedAt });
            reportFeed({
              state: 'error',
              updatedAt: null,
              stale: false,
              dataSource: null,
            });
          }
          return;
        }

        if (!res.ok) {
          setState({
            status: 'error',
            message: `Carry matrix endpoint returned HTTP ${res.status}.`,
            checkedAt,
          });
          reportFeed({
            state: 'error',
            updatedAt: null,
            stale: false,
            dataSource: null,
          });
          return;
        }

        const payload = (await res.json()) as MatrixApiPayload;
        setState({ status: 'ready', payload, fetchedAt: checkedAt });
        reportFeed(feedFromMatrix(payload));
        if (isManual) refreshLedgerCount();
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        const checkedAt = Date.now();
        setState((prev) => {
          // Keep existing live snapshot visible if a background poll blips; surface error if no data yet.
          if (prev.status === 'ready' && !isManual) return prev;
          return {
            status: 'error',
            message:
              err instanceof Error
                ? err.message
                : 'Unable to reach /api/matrix.',
            checkedAt,
          };
        });
      } finally {
        if (!controller.signal.aborted) {
          setRefreshing(false);
        }
      }
    },
    [reportFeed, refreshLedgerCount],
  );

  useEffect(() => {
    void loadMatrix(false);
    const id = window.setInterval(() => {
      void loadMatrix(false);
    }, AUTO_REFRESH_MS);

    return () => {
      window.clearInterval(id);
      abortRef.current?.abort();
    };
  }, [loadMatrix]);

  const rows = useMemo<ComputedMatrixRow[]>(() => {
    if (state.status !== 'ready') return [];
    return computeMatrixRows(
      state.payload,
      sizeUsd,
      leverage,
      horizonDays,
      fixedCostUsd,
    );
  }, [state, sizeUsd, leverage, horizonDays, fixedCostUsd]);

  const kpis = useMemo(() => {
    if (rows.length === 0) return null;

    const withNet = rows.filter(
      (r): r is ComputedMatrixRow & { netCarryUsd: number } => r.netCarryUsd !== null,
    );
    const bestNetRow =
      withNet.length > 0
        ? withNet.reduce((best, cur) => (cur.netCarryUsd > best.netCarryUsd ? cur : best))
        : null;

    const viableCount = rows.filter((r) => r.verdictLabel === 'VIABLE CARRY').length;
    const frictionCount = rows.filter((r) => r.verdictLabel === 'HIGH FRICTION').length;
    const squeezeCount = rows.filter((r) => r.verdictLabel === 'SQUEEZE DANGER').length;
    const noCarryCount = rows.filter((r) => r.verdictLabel === 'NO CARRY').length;

    const aprs = rows
      .map((r) => r.trailing7dFundingApr)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    const topApr = aprs.length > 0 ? Math.max(...aprs) : null;
    const topAprRow =
      topApr !== null ? rows.find((r) => r.trailing7dFundingApr === topApr) ?? null : null;

    const frictionBpsList = rows
      .map((r) => r.totalFrictionBps)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    const medianFrictionBps = median(frictionBpsList);

    return {
      bestNetRow,
      viableCount,
      frictionCount,
      squeezeCount,
      noCarryCount,
      topApr,
      topAprSymbol: topAprRow?.symbol ?? null,
      medianFrictionBps,
    };
  }, [rows]);

  const payload = state.status === 'ready' ? state.payload : null;
  const relativeAge =
    payload && now > 0 ? formatRelativeAge(payload.updatedAt, now) : null;

  return (
    <main className="mx-auto flex w-full max-w-[1360px] flex-col gap-5 px-4 pb-16 pt-7 sm:px-6">
      {/* Header & Live Sync Strip */}
      <section className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
        <div className="min-w-0">
          <p className="bd-eyebrow text-accent">Live Carry Matrix · Solana Spot × Hyperliquid Perp</p>
          <h1 className="mt-2 text-[24px] font-semibold tracking-[-0.025em] text-ink sm:text-[28px]">
            Spot Solana × Short Perp Carry After Real Execution Costs
          </h1>
          <p className="mt-1.5 max-w-[74ch] text-[13.5px] leading-relaxed text-ink-2">
            Trailing 7-day funding evaluated net of real Jupiter Swap V2 spot round-trip quotes,
            Hyperliquid perp fees &amp; orderbook slippage, and live isolated margin tiers.
          </p>
        </div>

        {/* Timestamp + Manual Refresh */}
        <div className="flex flex-wrap items-center gap-2.5 lg:shrink-0">
          {payload ? (
            <div className="flex items-center gap-2 rounded-[8px] border border-line bg-surface/80 px-3 py-1.5 font-mono text-[11.5px] tabular-nums text-ink-2">
              <Clock size={12.5} aria-hidden="true" className="text-ink-3" />
              <span title={`Snapshot timestamp: ${formatTimestampUtc(payload.updatedAt)}`}>
                {formatTimestampUtc(payload.updatedAt)}
              </span>
              {relativeAge ? <span className="text-ink-3">({relativeAge})</span> : null}
              <span className="text-ink-3">·</span>
              <span className={payload.stale ? 'tone-friction text-tone' : 'text-pos'}>
                {payload.dataSource === 'turso_fallback' || payload.stale
                  ? 'Turso fallback'
                  : 'Redis'}
              </span>
            </div>
          ) : null}

          <button
            type="button"
            className="bd-btn"
            onClick={() => void loadMatrix(true)}
            disabled={refreshing || state.status === 'loading'}
            aria-label="Refresh live carry matrix"
          >
            <RefreshCw
              size={13}
              aria-hidden="true"
              className={refreshing ? 'bd-spin' : ''}
            />
            <span>Refresh</span>
          </button>
        </div>
      </section>

      {/* Hero KPI Summary Strip */}
      {state.status === 'loading' ? (
        <section
          aria-label="Loading carry summary"
          className="grid grid-cols-1 gap-3 md:grid-cols-3"
          aria-busy="true"
        >
          {[0, 1, 2].map((idx) => (
            <div key={idx} className="bd-card flex flex-col gap-3 p-4">
              <div className="bd-skeleton h-3 w-32" />
              <div className="bd-skeleton h-7 w-28" />
              <div className="bd-skeleton h-3.5 w-44" />
            </div>
          ))}
        </section>
      ) : kpis ? (
        <section
          aria-label="Matrix summary statistics"
          className="grid grid-cols-1 gap-3 md:grid-cols-3"
        >
          {/* KPI 1: Best Net Carry */}
          <div className="bd-card bd-rise flex flex-col justify-between gap-2 p-4" style={{ ['--i' as string]: 0 }}>
            <div className="flex items-center justify-between gap-2">
              <span className="bd-eyebrow">Best net {horizonDays}d carry</span>
              {kpis.bestNetRow ? (
                <span className="rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-ink-2">
                  {kpis.bestNetRow.symbol}
                </span>
              ) : null}
            </div>
            <div className="flex items-baseline gap-2.5">
              <span
                className={`font-mono text-[24px] font-semibold leading-none tracking-[-0.02em] tabular-nums ${
                  kpis.bestNetRow
                    ? kpis.bestNetRow.netCarryUsd > 0
                      ? 'text-pos'
                      : kpis.bestNetRow.netCarryUsd < 0
                        ? 'text-neg'
                        : 'text-ink'
                    : 'text-ink-3'
                }`}
              >
                {kpis.bestNetRow
                  ? formatUsd(kpis.bestNetRow.netCarryUsd, { signed: true })
                  : EM_DASH}
              </span>
              {kpis.bestNetRow?.returnOnCapital != null ? (
                <span className="font-mono text-[12px] tabular-nums text-ink-2">
                  {formatPct(kpis.bestNetRow.returnOnCapital, { signed: true })} on K
                </span>
              ) : null}
            </div>
            <p className="font-mono text-[11.5px] tabular-nums text-ink-3">
              {kpis.bestNetRow
                ? `Ann. ROC ${formatApr(kpis.bestNetRow.annualizedRoc)} · ${formatUsd(sizeUsd, { digits: 0 })} @ ${leverage}x`
                : 'Awaiting complete spot & funding snapshots'}
            </p>
          </div>

          {/* KPI 2: Viable Assets */}
          <div className="bd-card bd-rise flex flex-col justify-between gap-2 p-4" style={{ ['--i' as string]: 1 }}>
            <div className="flex items-center justify-between gap-2">
              <span className="bd-eyebrow">Viable assets</span>
              <span className="font-mono text-[10.5px] tabular-nums text-ink-3">
                ≤ 14d breakeven · no squeeze
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span
                className={`font-mono text-[24px] font-semibold leading-none tracking-[-0.02em] tabular-nums ${
                  kpis.viableCount > 0 ? 'text-pos' : 'text-ink'
                }`}
              >
                {kpis.viableCount}
              </span>
              <span className="font-mono text-[14px] tabular-nums text-ink-3">
                / {ASSETS.length} tracked
              </span>
            </div>
            <p className="font-mono text-[11.5px] tabular-nums text-ink-3">
              {kpis.frictionCount} high friction · {kpis.squeezeCount} squeeze · {kpis.noCarryCount}{' '}
              no carry
            </p>
          </div>

          {/* KPI 3: Active Funding / Median Friction */}
          <div className="bd-card bd-rise flex flex-col justify-between gap-2 p-4" style={{ ['--i' as string]: 2 }}>
            <div className="flex items-center justify-between gap-2">
              <span className="bd-eyebrow">Top 7d funding · median friction</span>
              {kpis.topAprSymbol ? (
                <span className="rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-ink-2">
                  {kpis.topAprSymbol}
                </span>
              ) : null}
            </div>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span
                className={`font-mono text-[24px] font-semibold leading-none tracking-[-0.02em] tabular-nums ${
                  kpis.topApr !== null && kpis.topApr > 0
                    ? 'text-pos'
                    : kpis.topApr !== null && kpis.topApr < 0
                      ? 'text-neg'
                      : 'text-ink-3'
                }`}
              >
                {formatApr(kpis.topApr)}
              </span>
              <span className="text-ink-3" aria-hidden="true">
                /
              </span>
              <span className="font-mono text-[18px] font-semibold leading-none tabular-nums text-ink">
                {formatBps(kpis.medianFrictionBps)}
              </span>
            </div>
            <p className="font-mono text-[11.5px] tabular-nums text-ink-3">
              Peak 7d avg APR vs median round-trip cost at {formatUsd(sizeUsd, { digits: 0 })}
            </p>
          </div>
        </section>
      ) : null}

      {/* Connected Solana Wallet Balance Strip (renders only when connected) */}
      <WalletBalanceBar
        currentSizeUsd={sizeUsd}
        onPrefillSize={setSizeUsd}
        defaultSwapAsset={kpis?.bestNetRow?.symbol ?? 'SOL'}
      />

      {/* Desk Controls */}
      <MatrixControls
        sizeUsd={sizeUsd}
        onSizeChange={setSizeUsd}
        leverage={leverage}
        onLeverageChange={setLeverage}
        horizonDays={horizonDays}
        onHorizonChange={setHorizonDays}
        fixedCostInput={fixedCostInput}
        fixedCostUsd={fixedCostUsd}
        fixedCostValid={fixedCostValid}
        onFixedCostChange={setFixedCostInput}
        walletConnected={connected}
        walletUsdcBalance={balances?.usdcBalance ?? null}
        suggestedWalletTier={balances?.suggestedCarryTierUsd ?? null}
        onPrefillFromWallet={
          balances?.suggestedCarryTierUsd
            ? () => setSizeUsd(balances.suggestedCarryTierUsd!)
            : undefined
        }
      />

      {/* Matrix Body: Loading / Cold / Error / Ready */}
      {state.status === 'loading' ? (
        <div className="bd-card p-5" aria-busy="true" aria-label="Loading carry matrix rows">
          <div className="space-y-3">
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="bd-skeleton h-[72px] w-full" />
            ))}
          </div>
        </div>
      ) : state.status === 'cold' ? (
        <section
          role="status"
          className="bd-card flex flex-col items-start gap-4 px-6 py-8 sm:px-8"
        >
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-line-strong bg-raised text-accent">
              <Database size={17} aria-hidden="true" />
            </span>
            <div>
              <p className="bd-eyebrow">MATRIX_COLD · HTTP 503</p>
              <h2 className="mt-1 text-[16px] font-semibold text-ink">
                Live Carry Matrix Not Populated Yet
              </h2>
            </div>
          </div>
          <p className="max-w-[68ch] text-[13.5px] leading-relaxed text-ink-2">
            BasisDesk never renders synthetic or placeholder market figures. The collector has not
            written a live snapshot to Redis or Turso yet ({state.message}). Once the background
            collector completes its first cycle, live quotes, funding rates, and verdicts will
            populate here automatically.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              className="bd-btn bd-btn-primary"
              onClick={() => void loadMatrix(true)}
              disabled={refreshing}
            >
              <RefreshCw size={13} className={refreshing ? 'bd-spin' : ''} aria-hidden="true" />
              Retry now
            </button>
            <span className="font-mono text-[11.5px] tabular-nums text-ink-3">
              Checked {formatTimestampUtc(state.checkedAt)}
            </span>
          </div>
        </section>
      ) : state.status === 'error' ? (
        <section
          role="alert"
          className="bd-card tone-squeeze flex flex-col items-start gap-4 border-[rgba(244,63,94,0.28)] px-6 py-8 sm:px-8"
        >
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[rgba(244,63,94,0.3)] bg-[rgba(244,63,94,0.08)] text-tone">
              <AlertCircle size={17} aria-hidden="true" />
            </span>
            <div>
              <p className="bd-eyebrow text-tone">
                {state.code ? `${state.code} · ` : ''}Feed unavailable
              </p>
              <h2 className="mt-1 text-[16px] font-semibold text-ink">
                Could Not Load Live Carry Snapshot
              </h2>
            </div>
          </div>
          <p className="max-w-[68ch] text-[13.5px] leading-relaxed text-ink-2">{state.message}</p>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              className="bd-btn"
              onClick={() => void loadMatrix(true)}
              disabled={refreshing}
            >
              <RefreshCw size={13} className={refreshing ? 'bd-spin' : ''} aria-hidden="true" />
              Retry
            </button>
            <span className="font-mono text-[11.5px] tabular-nums text-ink-3">
              Checked {formatTimestampUtc(state.checkedAt)}
            </span>
          </div>
        </section>
      ) : (
        <div className="bd-rise" style={{ ['--i' as string]: 3 }}>
          <MatrixTable
            rows={rows}
            sizeUsd={sizeUsd}
            leverage={leverage}
            horizonDays={horizonDays}
            onSwapSpot={(symbol) => openSwap({ asset: symbol, side: 'buy', amountUsd: 25 })}
          />
        </div>
      )}

      {/* Methodology note & upstream source timestamps */}
      <section
        aria-label="Methodology and source timestamps"
        className="flex flex-col gap-3 rounded-[10px] border border-line bg-surface/60 px-4 py-3.5 text-[12px] leading-relaxed text-ink-3 sm:px-5"
      >
        <p className="text-ink-2">
          <strong className="font-medium text-ink">BasisDesk methodology:</strong> Verdicts are
          computed by BasisDesk using trailing <span className="text-ink">7-day average funding</span>{' '}
          (not a single elevated hour), evaluated against live{' '}
          <span className="text-ink">Jupiter Swap V2</span> round-trip spot quotes (platform fee
          already baked into quote outputs — never double-counted) and Hyperliquid isolated short
          margin tiers.
        </p>

        {payload?.sourceTimestamps ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-line pt-2.5 font-mono text-[11px] tabular-nums">
            <span className="text-[10.5px] font-sans font-medium uppercase tracking-[0.07em] text-ink-3">
              Source timestamps
            </span>
            <SourceStamp label="CoinGecko" ts={payload.sourceTimestamps.coingecko} />
            <SourceStamp label="Hyperliquid" ts={payload.sourceTimestamps.hyperliquid} />
            <SourceStamp label="Jupiter" ts={payload.sourceTimestamps.jupiter} />
            <SourceStamp label="30d Pct" ts={payload.sourceTimestamps.percentile} />
          </div>
        ) : null}
      </section>
    </main>
  );
}

function SourceStamp({ label, ts }: { label: string; ts: number | null }) {
  return (
    <span className="inline-flex items-baseline gap-1.5">
      <span className="text-ink-3">{label}</span>
      <span className="text-ink-2">{formatTimestampUtc(ts)}</span>
    </span>
  );
}
