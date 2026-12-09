'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ASSET_REGISTRY } from '@/lib/assets';
import {
  BPS_PER_UNIT,
  computeCapitalRequiredUsd,
  computeCarryAnalysis,
  computeDailyFundingUsd,
  computeShortLiquidationPriceRiseFraction,
  computeTotalFriction,
  DEFAULT_HURDLE_RATE_PCT,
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
  VerdictBadge,
  feedFromMatrix,
  formatApr,
  formatBps,
  formatPct,
  formatPctPoints,
  formatPrice,
  formatTimestampUtc,
  formatUsd,
  useFeedStatus,
} from '@/components/shell';
import { useBasisWallet, WalletBalanceBar } from '@/components/wallet';
import { WalletCarryBanner } from '@/components/wallet/WalletCarryBanner';
import { MatrixControls, type HorizonDays } from './MatrixControls';
import { MatrixTable, type ComputedMatrixRow } from './MatrixTable';
import { LongTailScanner } from './LongTailScanner';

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
  hurdleRatePct: number,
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
    const spotSafety = payload.spotSafetyByAsset?.[symbol] ?? null;
    const spotRiskReasons = spotSafety && !spotSafety.passed ? spotSafety.riskReasons : undefined;

    if (spotCostUsd !== null) {
      const slippageSourceHint =
        asset?.perpSlippageSourceBySize?.[sizeUsd] ??
        precomputed?.perpSlippageSource ??
        asset?.perpSlippageSource ??
        'assumption_2bps';
      const isInsufficientDepth = slippageSourceHint === 'insufficient_depth';
      let orderBookSlippageRate: number | null = null;
      if (slippageSourceHint === 'orderbook' || isInsufficientDepth) {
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
        insufficientDepth: isInsufficientDepth,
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
        currentHourlyRate,
        horizonDays,
        annualizedRoc: primary?.annualizedRoc ?? null,
        minAnnualizedRocPct: hurdleRatePct,
        insufficientPerpDepth: isInsufficientDepth,
        availablePerpDepthUsd: asset?.perpBookDepthUsd ?? null,
        notionalUsd: sizeUsd,
        spotRiskReasons,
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

    const fallbackSlippageSource: PerpSlippageSource | null =
      asset?.perpSlippageSourceBySize?.[sizeUsd] ??
      precomputed?.perpSlippageSource ??
      asset?.perpSlippageSource ??
      null;

    const verdict = evaluateCarryVerdict({
      trailing7dAvgHourlyRate,
      breakevenDays: null,
      fundingPercentile30d,
      oiChange24hPct,
      currentHourlyRate,
      horizonDays,
      insufficientPerpDepth: fallbackSlippageSource === 'insufficient_depth',
      availablePerpDepthUsd: asset?.perpBookDepthUsd ?? null,
      notionalUsd: sizeUsd,
      spotRiskReasons,
    });

    const ruleFired =
      verdict.label === 'HIGH FRICTION'
        ? 'Spot quote unavailable (cannot compute friction or breakeven)'
        : verdict.ruleFired;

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

function buildUnderHoodSummary(rows: ReadonlyArray<ComputedMatrixRow>, viableCount: number): string {
  const total = rows.length;
  if (total === 0) return 'No tracked assets available.';
  if (viableCount === total) {
    return `All ${total} tracked assets qualify for carry right now.`;
  }
  if (viableCount === 0) {
    const allNoCarry = rows.every((r) => r.verdictLabel === 'NO CARRY');
    return allNoCarry
      ? `All ${total} tracked assets have no carry right now.`
      : `None of the ${total} tracked assets qualify for carry right now.`;
  }
  const otherRows = rows.filter((r) => r.verdictLabel !== 'VIABLE CARRY');
  const otherCount = otherRows.length;
  const allOtherNoCarry = otherRows.every((r) => r.verdictLabel === 'NO CARRY');
  if (allOtherNoCarry) {
    return `The other ${otherCount} tracked ${otherCount === 1 ? 'asset has' : 'assets have'} no carry right now.`;
  }
  return `The other ${otherCount} tracked ${otherCount === 1 ? 'asset does' : 'assets do'} not qualify right now.`;
}

export function CarryMatrixView() {
  const { reportFeed, registerRefresh, refreshLedgerCount } = useFeedStatus();
  const { connected, balances, openSwap, ownerHeaders } = useBasisWallet();
  const [decisionSavedKey, setDecisionSavedKey] = useState<string | null>(null);
  const [savingDecision, setSavingDecision] = useState(false);

  const [sizeUsd, setSizeUsd] = useState<StandardSizeUsd>(10_000);
  const [leverage, setLeverage] = useState<LeverageTier>(2);
  const [horizonDays, setHorizonDays] = useState<HorizonDays>(30);
  const [hurdleRatePct, setHurdleRatePct] = useState<number>(DEFAULT_HURDLE_RATE_PCT);
  const [fixedCostInput, setFixedCostInput] = useState<string>('0');
  const [selectedSymbol, setSelectedSymbol] = useState<AssetSymbol | null>(null);
  const [showAllAssets, setShowAllAssets] = useState(true);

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
          if (prev.status === 'ready' && !isManual) return prev;
          return {
            status: 'error',
            message: err instanceof Error ? err.message : 'Unable to reach /api/matrix.',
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

  // Wire global footer Refresh button to live matrix reload.
  useEffect(() => {
    return registerRefresh(() => loadMatrix(true));
  }, [registerRefresh, loadMatrix]);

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
      hurdleRatePct,
    );
  }, [state, sizeUsd, leverage, horizonDays, fixedCostUsd, hurdleRatePct]);

  const { bestViableRow, closestRow, viableCount } = useMemo(() => {
    const viable = rows.filter((r) => r.verdictLabel === 'VIABLE CARRY');
    const best =
      viable.length > 0
        ? viable.reduce((acc, cur) =>
            (cur.netCarryUsd ?? -Infinity) > (acc.netCarryUsd ?? -Infinity) ? cur : acc,
          )
        : null;

    const closest =
      rows.length > 0
        ? rows.reduce((acc, cur) => {
            const curScore = cur.netCarryUsd ?? cur.trailing7dFundingApr ?? -Infinity;
            const accScore = acc.netCarryUsd ?? acc.trailing7dFundingApr ?? -Infinity;
            return curScore > accScore ? cur : acc;
          })
        : null;

    return {
      bestViableRow: best,
      closestRow: closest,
      viableCount: viable.length,
    };
  }, [rows]);

  const manualRow = useMemo(
    () => (selectedSymbol ? rows.find((r) => r.symbol === selectedSymbol) ?? null : null),
    [rows, selectedSymbol],
  );

  // Featured row for Section 2: user-selected asset if chosen, else best viable asset.
  const resultRow = manualRow ?? bestViableRow;
  // Asset displayed in `Under the hood` and capital caption (falls back to closest or SOL).
  const underHoodRow = resultRow ?? closestRow ?? rows[0] ?? null;
  const featuredSymbol: AssetSymbol = underHoodRow?.symbol ?? 'SOL';
  const payload = state.status === 'ready' ? state.payload : null;

  const showHeadsUp =
    resultRow !== null &&
    resultRow.currentFundingApr !== null &&
    resultRow.trailing7dFundingApr !== null &&
    resultRow.currentFundingApr < resultRow.trailing7dFundingApr;

  return (
    <main className="pb-4">
      {/* Hero */}
      <section className="bd-wrap pt-10 sm:pt-12">
        <div className="text-[12px] font-semibold tracking-[0.08em] text-accent">
          SOLANA CARRY DESK
        </div>
        <h1 className="mb-3 mt-2.5 max-w-[760px] text-[30px] font-bold leading-[1.15] tracking-[-0.02em] text-ink sm:text-[40px]">
          Is a Solana carry trade worth it right now?
        </h1>
        <p className="m-0 max-w-[740px] text-[17px] leading-[1.5] text-ink-2">
          Hold spot Solana SPL tokens and short the matching perpetual on Hyperliquid to earn the
          funding rate. BasisDesk screens 27 Solana-ecosystem perps via CoinGecko and computes exact
          net profit after real Jupiter Swap V2 quotes, Hyperliquid L2 depth, and on-chain safety gates.
        </p>
        <div className="mt-6 flex flex-wrap gap-x-7 gap-y-3">
          <div className="bd-step">
            <b>1</b>Set up your trade
          </div>
          <div className="bd-step">
            <b>2</b>Read the verdict
          </div>
          <div className="bd-step">
            <b>3</b>Practice with a paper trade
          </div>
        </div>
      </section>

      {/* Connected Solana wallet balance strip + CoinGecko Wallet Carry Scanner */}
      {connected ? (
        <div className="bd-wrap mt-6 space-y-3">
          <WalletBalanceBar
            currentSizeUsd={sizeUsd}
            onPrefillSize={setSizeUsd}
            defaultSwapAsset={featuredSymbol}
          />
          <WalletCarryBanner />
        </div>
      ) : null}

      {/* 1 · Set up your trade */}
      <MatrixControls
        featuredSymbol={featuredSymbol}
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
        hurdleRatePct={hurdleRatePct}
        onHurdleRateChange={setHurdleRatePct}
        walletConnected={connected}
        walletUsdcBalance={balances?.usdcBalance ?? null}
        suggestedWalletTier={
          balances && (balances.totalTrackedUsd ?? 0) >= 100
            ? balances.suggestedCarryTierUsd
            : null
        }
        onPrefillFromWallet={
          balances && (balances.totalTrackedUsd ?? 0) >= 100 && balances.suggestedCarryTierUsd
            ? () => setSizeUsd(balances.suggestedCarryTierUsd!)
            : undefined
        }
      />

      {/* 2 · Your result */}
      <section aria-label="Your result" className="bd-wrap mt-6">
        {state.status === 'loading' ? (
          <div
            className="bd-card grid grid-cols-1 lg:grid-cols-[1.5fr_1fr]"
            aria-busy="true"
            aria-label="Loading carry result"
          >
            <div className="space-y-4 p-6 sm:p-7">
              <div className="bd-skeleton h-6 w-36" />
              <div className="bd-skeleton h-6 w-48" />
              <div className="bd-skeleton h-14 w-52" />
              <div className="bd-skeleton h-5 w-72" />
              <div className="flex gap-3 pt-2">
                <div className="bd-skeleton h-11 w-52" />
                <div className="bd-skeleton h-11 w-40" />
              </div>
            </div>
            <div className="flex flex-col justify-center gap-6 border-t border-line p-6 sm:p-7 lg:border-l lg:border-t-0">
              <div className="bd-skeleton h-12 w-44" />
              <div className="bd-skeleton h-12 w-48" />
              <div className="bd-skeleton h-12 w-40" />
            </div>
          </div>
        ) : state.status === 'cold' ? (
          <div role="status" className="bd-card p-6 sm:p-7">
            <h2 className="m-0 text-[20px] font-bold text-ink">2 · Your result</h2>
            <p className="mb-2 mt-4 text-[22px] font-bold text-ink">
              Live data is not ready yet
            </p>
            <p className="m-0 max-w-[64ch] text-[15px] text-ink-2">
              BasisDesk never displays sample or placeholder market numbers. The collector has not
              saved its first live snapshot yet ({state.message}).
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-4">
              <button
                type="button"
                className="bd-btn bd-btn-primary"
                onClick={() => void loadMatrix(true)}
                disabled={refreshing}
              >
                {refreshing ? 'Retrying…' : 'Retry now'}
              </button>
              <span className="bd-lbl bd-num">Checked {formatTimestampUtc(state.checkedAt)}</span>
            </div>
          </div>
        ) : state.status === 'error' ? (
          <div role="alert" className="bd-card p-6 sm:p-7">
            <h2 className="m-0 text-[20px] font-bold text-ink">2 · Your result</h2>
            <div className="mt-4 rounded-[10px] bg-warn-bg px-4 py-3.5 text-[14px] text-warn-ink">
              <strong className="font-bold">Could not load live carry data:</strong> {state.message}
            </div>
            <div className="mt-6 flex flex-wrap items-center gap-4">
              <button
                type="button"
                className="bd-btn bd-btn-primary"
                onClick={() => void loadMatrix(true)}
                disabled={refreshing}
              >
                {refreshing ? 'Retrying…' : 'Retry'}
              </button>
              <span className="bd-lbl bd-num">Checked {formatTimestampUtc(state.checkedAt)}</span>
            </div>
          </div>
        ) : resultRow ? (
          <div className="bd-card grid grid-cols-1 lg:grid-cols-[1.5fr_1fr]">
            {/* Left column */}
            <div className="p-4 sm:p-7">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <h2 className="m-0 text-[20px] font-bold text-ink">2 · Your result</h2>
                {selectedSymbol !== null && bestViableRow && selectedSymbol !== bestViableRow.symbol ? (
                  <button
                    type="button"
                    onClick={() => setSelectedSymbol(null)}
                    className="cursor-pointer text-[13px] font-medium text-accent hover:underline"
                  >
                    Back to best viable ({bestViableRow.symbol})
                  </button>
                ) : null}
              </div>

              <div className="flex flex-wrap items-start gap-3">
                <span className="pt-0.5 text-[18px] font-bold text-ink">
                  {resultRow.symbol}{' '}
                  <span className="font-normal text-ink-2">
                    {ASSET_REGISTRY[resultRow.symbol].name}
                  </span>
                </span>
                <VerdictBadge
                  label={resultRow.verdictLabel}
                  ruleFired={resultRow.ruleFired}
                  showRule
                />
              </div>

              <div
                className={`bd-num mt-[18px] text-[44px] font-bold leading-[1.1] tracking-[-0.02em] sm:text-[52px] ${
                  resultRow.netCarryUsd === null
                    ? 'text-ink-2'
                    : resultRow.netCarryUsd >= 0
                      ? 'text-good'
                      : 'text-warn'
                }`}
              >
                {formatUsd(resultRow.netCarryUsd, { signed: true })}
              </div>

              <div className="bd-num mt-1.5 text-[16px] text-ink-2">
                {resultRow.netCarryUsd !== null ? (
                  <>
                    {resultRow.netCarryUsd >= 0 ? 'profit' : 'net'} over {horizonDays} days ·{' '}
                    {formatPct(resultRow.returnOnCapital, { signed: true })} on capital ·{' '}
                    {formatApr(resultRow.annualizedRoc, {
                      signed: (resultRow.annualizedRoc ?? 0) < 0,
                    })}{' '}
                    a year
                  </>
                ) : (
                  'Live spot quote required to estimate net profit'
                )}
              </div>

              {showHeadsUp ? (
                <div className="bd-num mt-[22px] rounded-[10px] bg-warn-bg px-4 py-3.5 text-[14px] text-warn-ink">
                  <strong className="font-bold">Heads up:</strong> funding right now is{' '}
                  {formatApr(resultRow.currentFundingApr)} a year, below its 7-day average of{' '}
                  {formatApr(resultRow.trailing7dFundingApr)}. Your profit depends on it staying
                  positive.
                </div>
              ) : resultRow.verdictLabel !== 'VIABLE CARRY' ? (
                <div className="bd-num mt-[22px] rounded-[10px] bg-warn-bg px-4 py-3.5 text-[14px] text-warn-ink">
                  <strong className="font-bold">Why not viable:</strong> {resultRow.ruleFired}.
                </div>
              ) : null}

              <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:gap-3">
                <Link
                  href={`/blotter?asset=${resultRow.symbol}&size=${sizeUsd}&leverage=${leverage}`}
                  className="bd-btn bd-btn-primary w-full sm:w-auto"
                >
                  Practice with a paper trade
                </Link>
                <Link
                  href={`/asset/${resultRow.symbol}?size=${sizeUsd}&leverage=${leverage}`}
                  className="bd-btn w-full sm:w-auto"
                >
                  See full breakdown
                </Link>
                <button
                  type="button"
                  className="bd-btn w-full sm:w-auto"
                  disabled={savingDecision}
                  onClick={() => {
                    const key = `${resultRow.symbol}:${sizeUsd}:${leverage}:${horizonDays}:${resultRow.verdictLabel}`;
                    setSavingDecision(true);
                    const safety = payload?.spotSafetyByAsset?.[resultRow.symbol] ?? null;
                    void fetch('/api/blotter/decisions', {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                        ...ownerHeaders,
                      },
                      body: JSON.stringify({
                        action: 'manual_log',
                        asset: resultRow.symbol,
                        sizeUsd,
                        leverage,
                        horizonDays,
                        verdict: resultRow.verdictLabel,
                        ruleFired: resultRow.ruleFired,
                        apr7d: resultRow.trailing7dFundingApr,
                        aprLive: resultRow.currentFundingApr,
                        frictionBps: resultRow.totalFrictionBps,
                        gtScore: safety?.gtScore ?? null,
                        top10ExLpPct: safety?.top10ExLpHolderPct ?? null,
                        liquidationRisePct: resultRow.liquidationRisePct,
                      }),
                    })
                      .then((r) => {
                        if (r.ok) setDecisionSavedKey(key);
                      })
                      .finally(() => setSavingDecision(false));
                  }}
                >
                  {decisionSavedKey ===
                  `${resultRow.symbol}:${sizeUsd}:${leverage}:${horizonDays}:${resultRow.verdictLabel}`
                    ? 'Logged to blotter'
                    : savingDecision
                      ? 'Logging…'
                      : 'Log decision'}
                </button>
              </div>
            </div>

            {/* Right column */}
            <div className="flex flex-col justify-center gap-5 border-t border-line p-4 sm:gap-[22px] sm:p-7 lg:border-l lg:border-t-0">
              <div>
                <div className="bd-lbl">Breaks even in</div>
                <div className="bd-num text-[24px] font-bold text-ink">
                  {resultRow.breakevenDays !== null
                    ? `${resultRow.breakevenDays.toFixed(1)} days`
                    : EM_DASH}
                </div>
                <div className="bd-lbl bd-num">
                  {resultRow.dailyFundingUsd !== null
                    ? resultRow.dailyFundingUsd >= 0
                      ? `earning about ${formatUsd(resultRow.dailyFundingUsd)} a day`
                      : `paying about ${formatUsd(Math.abs(resultRow.dailyFundingUsd))} a day`
                    : 'funding rate unavailable'}
                </div>
              </div>

              <div>
                <div className="bd-lbl">Trading costs (one-off)</div>
                <div className="bd-num text-[24px] font-bold text-ink">
                  {formatUsd(resultRow.totalFrictionUsd)}
                </div>
                <div className="bd-lbl bd-num">
                  {resultRow.totalFrictionUsd !== null
                    ? `${formatBps(resultRow.totalFrictionBps)} · spot ${formatUsd(resultRow.spotCostUsd)} + perp ${formatUsd(resultRow.perpTotalUsd)}${resultRow.fixedCostUsd > 0 ? ` + fixed ${formatUsd(resultRow.fixedCostUsd)}` : ''}`
                    : 'spot quote unavailable'}
                </div>
                {resultRow.perpSlippageSource ? (
                  <div className="mt-1">
                    <span
                      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        resultRow.perpSlippageSource === 'orderbook'
                          ? 'bg-good-bg text-good'
                          : 'bg-warn-bg text-warn-ink'
                      }`}
                    >
                      Perp slippage:{' '}
                      {resultRow.perpSlippageSource === 'orderbook'
                        ? 'L2 Orderbook'
                        : resultRow.perpSlippageSource === 'insufficient_depth'
                          ? 'Insufficient L2 depth'
                          : '2 bps assumption'}
                    </span>
                  </div>
                ) : null}
              </div>

              <div>
                <div className="bd-lbl">Short is liquidated if {resultRow.symbol} rises</div>
                <div className="bd-num text-[24px] font-bold text-ink">
                  {formatPctPoints(resultRow.liquidationRisePct, { digits: 1, signed: true })}
                </div>
                <div className="bd-lbl bd-num">at {leverage}x leverage</div>
              </div>
            </div>
          </div>
        ) : (
          /* Calm empty-result state when no tracked asset qualifies as VIABLE CARRY */
          <div className="bd-card p-4 sm:p-7">
            <h2 className="m-0 mb-3 text-[20px] font-bold text-ink">2 · Your result</h2>
            <p className="m-0 text-[20px] font-bold text-ink sm:text-[22px]">
              No carry trade qualifies right now
            </p>
            {closestRow ? (
              <div className="mt-3 flex flex-wrap items-start gap-3">
                <span className="pt-0.5 text-[15px] font-semibold text-ink">
                  Closest asset: {closestRow.symbol}{' '}
                  <span className="font-normal text-ink-2">
                    {ASSET_REGISTRY[closestRow.symbol].name}
                  </span>
                </span>
                <VerdictBadge
                  label={closestRow.verdictLabel}
                  ruleFired={closestRow.ruleFired}
                  showRule
                />
              </div>
            ) : (
              <p className="bd-num mb-0 mt-2 max-w-[66ch] text-[15px] text-ink-2">
                None of the tracked assets currently have positive 7-day carry that clears trading
                costs within 14 days.
              </p>
            )}
            <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:gap-3">
              {closestRow ? (
                <Link
                  href={`/asset/${closestRow.symbol}?size=${sizeUsd}&leverage=${leverage}`}
                  className="bd-btn bd-btn-primary w-full sm:w-auto"
                >
                  Inspect {closestRow.symbol} breakdown
                </Link>
              ) : null}
              <a
                href="#all-assets-matrix"
                className={
                  closestRow
                    ? 'bd-btn w-full sm:w-auto'
                    : 'bd-btn bd-btn-primary w-full sm:w-auto'
                }
                onClick={() => setShowAllAssets(true)}
              >
                {showAllAssets ? `View all ${ASSETS.length} deep-quoted assets below` : `Show all ${ASSETS.length} assets`}
              </a>
              <Link href="/blotter" className="bd-btn w-full sm:w-auto">
                Open Paper Trading
              </Link>
            </div>
          </div>
        )}
      </section>

      {/* Under the hood */}
      {state.status === 'ready' ? (
        <section aria-label="Under the hood" className="bd-wrap mt-6">
          <div className="bd-card p-4 sm:p-6">
            <h2 className="m-0 mb-4 text-[16px] font-semibold text-ink-2">Under the hood</h2>

            <div className="grid grid-cols-2 gap-4 sm:gap-5 lg:grid-cols-5">
              <div>
                <div className="bd-lbl">Spot price ({featuredSymbol})</div>
                <div className="bd-num text-[17px] font-semibold text-ink sm:text-[18px]">
                  {formatPrice(underHoodRow?.asset?.spotMidPrice)}
                </div>
              </div>
              <div>
                <div className="bd-lbl">Perp price ({featuredSymbol})</div>
                <div className="bd-num text-[17px] font-semibold text-ink sm:text-[18px]">
                  {formatPrice(underHoodRow?.asset?.perpMarkPrice)}
                </div>
              </div>
              <div>
                <div className="bd-lbl">Basis (perp − spot)</div>
                <div
                  className={`bd-num text-[17px] font-semibold sm:text-[18px] ${
                    underHoodRow?.asset?.basisBps == null
                      ? 'text-ink-2'
                      : underHoodRow.asset.basisBps >= 0
                        ? 'text-good'
                        : 'text-warn'
                  }`}
                >
                  {formatBps(underHoodRow?.asset?.basisBps, { signed: true })}
                </div>
              </div>
              <div>
                <div className="bd-lbl">7-day avg funding</div>
                <div className="bd-num text-[17px] font-semibold text-ink sm:text-[18px]">
                  {underHoodRow?.trailing7dFundingApr != null
                    ? `${formatApr(underHoodRow.trailing7dFundingApr)} a year`
                    : EM_DASH}
                </div>
              </div>
              <div className="col-span-2 lg:col-span-1">
                <div className="bd-lbl">Assets that work</div>
                <div className="bd-num text-[17px] font-semibold text-ink sm:text-[18px]">
                  {viableCount} of {rows.length} tracked
                </div>
              </div>
            </div>

            <div className="mt-[18px] flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line pt-2 text-[14px] text-ink-2">
              <span>{buildUnderHoodSummary(rows, viableCount)}</span>
              <button
                type="button"
                onClick={() => setShowAllAssets((open) => !open)}
                aria-expanded={showAllAssets}
                className="inline-flex min-h-[44px] cursor-pointer items-center font-medium text-accent hover:underline"
              >
                {showAllAssets ? 'Hide all assets' : 'Show all assets'}
              </button>
            </div>

            {showAllAssets ? (
              <div id="all-assets-matrix" className="mt-4 scroll-mt-24 border-t border-line pt-4">
                <MatrixTable
                  rows={rows}
                  sizeUsd={sizeUsd}
                  leverage={leverage}
                  horizonDays={horizonDays}
                  featuredSymbol={resultRow?.symbol ?? null}
                  onSelectAsset={(sym) => setSelectedSymbol(sym)}
                  onSwapSpot={(sym) =>
                    openSwap({ asset: sym, side: 'buy', amountUsd: 25, matrixSizeUsd: sizeUsd })
                  }
                />

                {payload?.sourceTimestamps ? (
                  <div className="bd-num mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-line pt-3 text-[12px] text-ink-2">
                    <span>Source timestamps:</span>
                    <span>CoinGecko {formatTimestampUtc(payload.sourceTimestamps.coingecko)}</span>
                    <span>Hyperliquid {formatTimestampUtc(payload.sourceTimestamps.hyperliquid)}</span>
                    <span>Jupiter {formatTimestampUtc(payload.sourceTimestamps.jupiter)}</span>
                    <span>30d pct {formatTimestampUtc(payload.sourceTimestamps.percentile)}</span>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* Full 27-asset Long-Tail Solana Perp Scanner */}
      {state.status === 'ready' && payload?.longTailScanner && payload.longTailScanner.length > 0 ? (
        <LongTailScanner
          entries={payload.longTailScanner}
          sizeUsd={sizeUsd}
          leverage={leverage}
        />
      ) : null}
    </main>
  );
}
