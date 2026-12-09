'use client';

import { AlertCircle, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  feedFromMatrix,
  useFeedStatus,
} from '@/components/shell';
import { shortAddress, useBasisWallet, useIsClient } from '@/components/wallet';
import { WalletCarryBanner } from '@/components/wallet/WalletCarryBanner';
import type {
  EnrichedPaperPosition,
  FundingReconciliationReport,
  ListBlotterPositionsResult,
} from '@/lib/server/blotter-service';
import type { AssetSymbol } from '@/lib/types';
import {
  fmtSignedUsd,
  fmtUsd,
  signTone,
} from '@/components/asset/format';
import { DecisionLogPanel } from './DecisionLogPanel';
import { OpenPositionModal } from './OpenPositionModal';
import { PositionCard } from './PositionCard';
import { ReconciliationModal } from './ReconciliationModal';

const REFRESH_MS = 30_000;

export interface BlotterPrefill {
  asset: AssetSymbol;
  sizeUsd: number;
  leverage: number;
}

export interface PaperBlotterViewProps {
  initialPrefill?: BlotterPrefill | null;
}

type BlotterTab = 'open' | 'closed' | 'decisions';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ok'; data: ListBlotterPositionsResult };

function formatFundingSummary(value: number): string {
  const abs = Math.abs(value);
  if (abs < 1e-9) return '$0.00';
  return fmtSignedUsd(value, abs < 1 ? 4 : 2);
}

function formatProfitSummary(value: number): string {
  if (Math.abs(value) < 0.005) return '$0.00';
  return fmtSignedUsd(value, 2);
}

export function PaperBlotterView({ initialPrefill = null }: PaperBlotterViewProps) {
  const tabBaseId = useId();
  const isClient = useIsClient();
  const { reportFeed, registerRefresh, refreshLedgerCount } = useFeedStatus();
  const { address: walletAddress, ownerHeaders } = useBasisWallet();

  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [requestTick, setRequestTick] = useState(0);
  const [activeTab, setActiveTab] = useState<BlotterTab>('open');

  const prefillKey = initialPrefill
    ? `${initialPrefill.asset}:${initialPrefill.sizeUsd}:${initialPrefill.leverage}`
    : null;
  const [seenPrefillKey, setSeenPrefillKey] = useState<string | null>(prefillKey);
  const [openModalVisible, setOpenModalVisible] = useState(Boolean(initialPrefill));
  const [modalDefaults, setModalDefaults] = useState<BlotterPrefill>({
    asset: initialPrefill?.asset ?? 'SOL',
    sizeUsd: initialPrefill?.sizeUsd ?? 10000,
    leverage: initialPrefill?.leverage ?? 2,
  });

  if (prefillKey !== seenPrefillKey) {
    setSeenPrefillKey(prefillKey);
    if (initialPrefill) {
      setModalDefaults(initialPrefill);
      setOpenModalVisible(true);
    }
  }

  const [receiptState, setReceiptState] = useState<{
    open: boolean;
    report: FundingReconciliationReport | null;
    position: EnrichedPaperPosition | null;
    mode: 'reconcile' | 'close';
  }>({
    open: false,
    report: null,
    position: null,
    mode: 'reconcile',
  });

  const abortRef = useRef<AbortController | null>(null);
  const openTabRef = useRef<HTMLButtonElement | null>(null);
  const closedTabRef = useRef<HTMLButtonElement | null>(null);
  const decisionsTabRef = useRef<HTMLButtonElement | null>(null);

  const requestKey = `${walletAddress ?? 'session'}:${requestTick}`;

  const triggerRefresh = useCallback(() => {
    setRequestTick((n) => n + 1);
  }, []);

  useEffect(() => {
    return registerRefresh(triggerRefresh);
  }, [registerRefresh, triggerRefresh]);

  useEffect(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    fetch('/api/blotter/positions', {
      cache: 'no-store',
      signal: controller.signal,
      headers: { Accept: 'application/json', ...ownerHeaders },
    })
      .then(async (res) => {
        if (!res.ok) {
          let message = `Could not load paper trades (HTTP ${res.status}).`;
          try {
            const body = (await res.json()) as { error?: string };
            if (body.error) message = body.error;
          } catch {
            // ignore non-JSON body
          }
          setState((prev) => (prev.kind === 'ok' ? prev : { kind: 'error', message }));
          return;
        }
        const data = (await res.json()) as ListBlotterPositionsResult;
        if (data.updatedAt !== null) {
          reportFeed({
            ...feedFromMatrix({
              updatedAt: data.updatedAt,
              stale: data.stale,
              dataSource: data.stale ? 'turso_fallback' : 'redis',
            }),
            onRefresh: triggerRefresh,
          });
        }
        setState({ kind: 'ok', data });
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setState((prev) =>
          prev.kind === 'ok'
            ? prev
            : { kind: 'error', message: 'Could not reach the BasisDesk Paper Trading API.' },
        );
      });

    return () => {
      controller.abort();
    };
  }, [reportFeed, requestKey, ownerHeaders, triggerRefresh]);

  useEffect(() => {
    const id = window.setInterval(() => setRequestTick((n) => n + 1), REFRESH_MS);
    return () => window.clearInterval(id);
  }, []);

  // Strip query params once prefill modal has been dismissed so browser reload stays clean.
  const handleCloseOpenModal = useCallback(() => {
    setOpenModalVisible(false);
    if (typeof window !== 'undefined' && window.location.search) {
      window.history.replaceState(null, '', '/blotter');
    }
  }, []);

  const handleOpenNewModal = useCallback(() => {
    setModalDefaults({ asset: 'SOL', sizeUsd: 10000, leverage: 2 });
    setOpenModalVisible(true);
  }, []);

  const handlePositionOpened = useCallback(() => {
    setActiveTab('open');
    triggerRefresh();
    refreshLedgerCount();
  }, [triggerRefresh, refreshLedgerCount]);

  const handlePositionUpdated = useCallback(
    (
      position: EnrichedPaperPosition,
      reconciliation: FundingReconciliationReport,
      mode: 'reconcile' | 'close',
    ) => {
      setReceiptState({
        open: true,
        report: reconciliation,
        position,
        mode,
      });
      if (mode === 'close') {
        setActiveTab('closed');
      }
      triggerRefresh();
      refreshLedgerCount();
    },
    [triggerRefresh, refreshLedgerCount],
  );

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const order: BlotterTab[] = ['open', 'closed', 'decisions'];
      const curIdx = order.indexOf(activeTab);
      const nextIdx = (curIdx + (event.key === 'ArrowRight' ? 1 : -1) + order.length) % order.length;
      const next = order[nextIdx]!;
      setActiveTab(next);
      if (next === 'open') openTabRef.current?.focus();
      else if (next === 'closed') closedTabRef.current?.focus();
      else decisionsTabRef.current?.focus();
    }
  };

  const data = state.kind === 'ok' ? state.data : null;

  const { openPositions, closedPositions } = useMemo(() => {
    const all = data?.positions ?? [];
    return {
      openPositions: all.filter((p) => p.status === 'open'),
      closedPositions: all.filter((p) => p.status === 'closed'),
    };
  }, [data]);

  const visiblePositions = activeTab === 'open' ? openPositions : closedPositions;

  const resolvedWalletPubkey =
    (isClient && walletAddress) ||
    (data?.ownerId.startsWith('wallet:') ? data.ownerId.slice('wallet:'.length) : null);

  const scopeLabel = resolvedWalletPubkey
    ? `Showing trades for wallet ${shortAddress(resolvedWalletPubkey)}`
    : 'Showing trades for this browser session';

  return (
    <>
      <main className="mx-auto max-w-[1240px] px-4 sm:px-8">
        {/* Header row */}
        <section className="flex flex-wrap items-end justify-between gap-5 pt-8 sm:gap-6 sm:pt-12">
          <div className="min-w-0">
            <h1 className="m-0 text-[28px] font-bold leading-[1.15] tracking-[-0.02em] text-ink sm:text-[36px]">
              Paper Trading
            </h1>
            <p className="mt-2.5 max-w-[640px] text-[15.5px] leading-[1.5] text-ink-2 sm:text-[17px]">
              Practice the carry trade with no real money. We lock today’s real prices and track
              your funding and profit hour by hour.
            </p>
          </div>

          <button
            type="button"
            className="inline-flex min-h-[44px] w-full shrink-0 items-center justify-center rounded-[10px] border border-accent bg-accent px-5 text-[15px] font-semibold text-accent-ink transition-opacity hover:opacity-90 sm:w-auto"
            onClick={handleOpenNewModal}
          >
            + New paper position
          </button>
        </section>

        {/* Connected wallet spot-inventory carry scanner */}
        <div className="mt-6">
          <WalletCarryBanner />
        </div>

        {/* 4-Stat Summary Card */}
        <section aria-label="Portfolio summary" className="mt-6 sm:mt-8">
          <div className="overflow-hidden rounded-[14px] border border-line bg-surface">
            {state.kind === 'loading' ? (
              <div
                className="grid grid-cols-2 gap-px bg-line md:grid-cols-4"
                aria-busy="true"
              >
                {Array.from({ length: 4 }, (_, i) => (
                  <div key={i} className="bg-surface px-4 py-4 sm:px-6 sm:py-[22px]">
                    <div className="bd-skeleton h-3.5 w-24" />
                    <div className="bd-skeleton mt-2.5 h-8 w-24 sm:w-28" />
                  </div>
                ))}
              </div>
            ) : (
              <dl className="grid grid-cols-2 gap-px bg-line md:grid-cols-4">
                <SummaryStat
                  label="Open positions"
                  value={data ? `${data.summary.openCount}` : '—'}
                />
                <SummaryStat
                  label="Amount in trades"
                  value={data ? fmtUsd(data.summary.totalNotionalUsd, 0) : '—'}
                />
                <SummaryStat
                  label="Funding earned"
                  value={data ? formatFundingSummary(data.summary.totalAccruedFundingUsd) : '—'}
                  tone={data ? signTone(data.summary.totalAccruedFundingUsd) : undefined}
                />
                <SummaryStat
                  label="Total profit"
                  value={data ? formatProfitSummary(data.summary.totalNetPnlUsd) : '—'}
                  tone={data ? signTone(data.summary.totalNetPnlUsd) : undefined}
                />
              </dl>
            )}
          </div>
        </section>

        {/* Tabs & Wallet Scope Row */}
        <section className="mt-6 sm:mt-7">
          <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
            <div
              role="tablist"
              aria-label="Paper trading views"
              className="grid w-full grid-cols-3 gap-1 rounded-[10px] border border-line bg-surface p-1 sm:flex sm:w-auto sm:flex-wrap"
            >
              <button
                ref={openTabRef}
                id={`${tabBaseId}-tab-open`}
                role="tab"
                type="button"
                aria-selected={activeTab === 'open'}
                aria-controls={`${tabBaseId}-panel-open`}
                tabIndex={activeTab === 'open' ? 0 : -1}
                onClick={() => setActiveTab('open')}
                onKeyDown={handleTabKeyDown}
                className={`min-h-[44px] whitespace-nowrap rounded-[7px] px-2 text-[13px] font-semibold tabular-nums transition-colors sm:px-[18px] sm:text-[14px] ${
                  activeTab === 'open'
                    ? 'bg-raised text-ink shadow-[inset_0_0_0_1px_var(--accent)]'
                    : 'bg-transparent text-ink-2 hover:text-ink'
                }`}
              >
                Open ({openPositions.length})
              </button>
              <button
                ref={closedTabRef}
                id={`${tabBaseId}-tab-closed`}
                role="tab"
                type="button"
                aria-selected={activeTab === 'closed'}
                aria-controls={`${tabBaseId}-panel-closed`}
                tabIndex={activeTab === 'closed' ? 0 : -1}
                onClick={() => setActiveTab('closed')}
                onKeyDown={handleTabKeyDown}
                className={`min-h-[44px] whitespace-nowrap rounded-[7px] px-2 text-[13px] font-semibold tabular-nums transition-colors sm:px-[18px] sm:text-[14px] ${
                  activeTab === 'closed'
                    ? 'bg-raised text-ink shadow-[inset_0_0_0_1px_var(--accent)]'
                    : 'bg-transparent text-ink-2 hover:text-ink'
                }`}
              >
                Closed ({closedPositions.length})
              </button>
              <button
                ref={decisionsTabRef}
                id={`${tabBaseId}-tab-decisions`}
                role="tab"
                type="button"
                aria-selected={activeTab === 'decisions'}
                aria-controls={`${tabBaseId}-panel-decisions`}
                tabIndex={activeTab === 'decisions' ? 0 : -1}
                onClick={() => setActiveTab('decisions')}
                onKeyDown={handleTabKeyDown}
                className={`min-h-[44px] whitespace-nowrap rounded-[7px] px-2 text-[13px] font-semibold tabular-nums transition-colors sm:px-[18px] sm:text-[14px] ${
                  activeTab === 'decisions'
                    ? 'bg-raised text-ink shadow-[inset_0_0_0_1px_var(--accent)]'
                    : 'bg-transparent text-ink-2 hover:text-ink'
                }`}
              >
                Decision Log
              </button>
            </div>

            <span
              className="text-[13px] font-medium tabular-nums text-ink-2"
              title={
                resolvedWalletPubkey
                  ? 'Paper-only portfolio scoped by public Solana address (non-authenticated display view; no custody or funds at risk).'
                  : 'Paper-only portfolio scoped to this browser session cookie.'
              }
            >
              {scopeLabel}
            </span>
          </div>

          {/* Tabpanel Body */}
          <div
            id={`${tabBaseId}-panel-${activeTab}`}
            role="tabpanel"
            aria-labelledby={`${tabBaseId}-tab-${activeTab}`}
            className="space-y-4"
          >
            {activeTab === 'decisions' ? (
              <DecisionLogPanel />
            ) : state.kind === 'loading' ? (
              <div className="space-y-4" aria-busy="true">
                <div className="bd-skeleton h-64 w-full rounded-[14px]" />
              </div>
            ) : state.kind === 'error' ? (
              <div
                role="alert"
                className="rounded-[14px] border border-line bg-surface px-6 py-12 text-center"
              >
                <AlertCircle size={22} className="mx-auto text-warn" aria-hidden="true" />
                <h2 className="mt-3 text-[18px] font-bold text-ink">
                  Paper trading unavailable
                </h2>
                <p className="mx-auto mt-2 max-w-md text-[15px] text-ink-2">{state.message}</p>
                <button
                  type="button"
                  className="mt-6 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[10px] border border-accent bg-accent px-5 text-[15px] font-semibold text-accent-ink transition-opacity hover:opacity-90"
                  onClick={triggerRefresh}
                >
                  <RefreshCw size={15} aria-hidden="true" />
                  Retry
                </button>
              </div>
            ) : visiblePositions.length === 0 ? (
              <EmptyBlotterState
                tab={activeTab}
                hasOtherPositions={
                  activeTab === 'open' ? closedPositions.length > 0 : openPositions.length > 0
                }
                onNewPosition={handleOpenNewModal}
                onSwitchTab={() => setActiveTab(activeTab === 'open' ? 'closed' : 'open')}
              />
            ) : (
              visiblePositions.map((position) => (
                <PositionCard
                  key={position.id}
                  position={position}
                  onUpdated={handlePositionUpdated}
                />
              ))
            )}
          </div>
        </section>
      </main>

      <OpenPositionModal
        open={openModalVisible}
        onClose={handleCloseOpenModal}
        initialAsset={modalDefaults.asset}
        initialSizeUsd={modalDefaults.sizeUsd}
        initialLeverage={modalDefaults.leverage}
        onOpened={handlePositionOpened}
      />

      <ReconciliationModal
        open={receiptState.open}
        onClose={() => setReceiptState((prev) => ({ ...prev, open: false }))}
        report={receiptState.report}
        position={receiptState.position}
        mode={receiptState.mode}
      />
    </>
  );
}

function SummaryStat({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: string;
}) {
  return (
    <div className="bg-surface px-4 py-4 sm:px-6 sm:py-[22px]">
      <dt className="text-[12.5px] font-medium text-ink-2 sm:text-[13px]">{label}</dt>
      <dd
        className={`mt-1 text-[22px] font-bold leading-tight tabular-nums sm:text-[28px] ${
          tone ?? 'text-ink'
        }`}
      >
        {value}
      </dd>
    </div>
  );
}

function EmptyBlotterState({
  tab,
  hasOtherPositions,
  onNewPosition,
  onSwitchTab,
}: {
  tab: BlotterTab;
  hasOtherPositions: boolean;
  onNewPosition: () => void;
  onSwitchTab: () => void;
}) {
  if (tab === 'closed') {
    return (
      <div className="rounded-[14px] border border-line bg-surface px-5 py-9 text-center sm:px-8 sm:py-14">
        <h2 className="m-0 text-[22px] font-bold text-ink">No closed paper trades yet</h2>
        <p className="mx-auto mt-2 max-w-[520px] text-[15px] text-ink-2">
          When you close an open paper trade, we lock live exit prices, reconcile every settled
          Hyperliquid funding print, and save the completed trade here.
        </p>
        <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row sm:flex-wrap">
          {hasOtherPositions ? (
            <button
              type="button"
              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-[10px] border border-accent bg-accent px-5 text-[15px] font-semibold text-accent-ink transition-opacity hover:opacity-90 sm:w-auto"
              onClick={onSwitchTab}
            >
              View open positions
            </button>
          ) : (
            <button
              type="button"
              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-[10px] border border-accent bg-accent px-5 text-[15px] font-semibold text-accent-ink transition-opacity hover:opacity-90 sm:w-auto"
              onClick={onNewPosition}
            >
              + New paper position
            </button>
          )}
          <Link
            href="/"
            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-[10px] border border-line-strong bg-transparent px-5 text-[15px] font-semibold text-ink transition-colors hover:border-accent hover:bg-raised/50 sm:w-auto"
          >
            See which assets are viable
          </Link>
        </div>
        <div className="mt-6 text-[13px] font-medium text-ink-2">
          No sample or demo trades are ever added to your account.
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-[14px] border border-line bg-surface px-5 py-9 text-center sm:px-8 sm:py-14">
      <h2 className="m-0 text-[22px] font-bold text-ink">
        You haven’t opened a paper trade yet
      </h2>
      <p className="mx-auto mt-2 max-w-[520px] text-[15px] text-ink-2">
        It takes about a minute. Here is what happens when you start one:
      </p>

      <div className="mx-auto my-8 grid max-w-[820px] grid-cols-1 gap-6 text-left md:grid-cols-3">
        <div>
          <b className="mb-2.5 inline-flex h-8 w-8 items-center justify-center rounded-full bg-raised text-[14px] font-bold text-accent">
            1
          </b>
          <div className="font-semibold text-ink">Pick an asset and size</div>
          <div className="mt-0.5 text-[13px] font-medium text-ink-2">
            Choose any tracked Solana asset (SOL, JUP, BONK, WIF, PUMP, and more) and how much spot to hold against the matching short perp.
          </div>
        </div>
        <div>
          <b className="mb-2.5 inline-flex h-8 w-8 items-center justify-center rounded-full bg-raised text-[14px] font-bold text-accent">
            2
          </b>
          <div className="font-semibold text-ink">We lock the prices</div>
          <div className="mt-0.5 text-[13px] font-medium text-ink-2">
            Real spot, perp and swap costs are saved at the moment you open.
          </div>
        </div>
        <div>
          <b className="mb-2.5 inline-flex h-8 w-8 items-center justify-center rounded-full bg-raised text-[14px] font-bold text-accent">
            3
          </b>
          <div className="font-semibold text-ink">Check back anytime</div>
          <div className="mt-0.5 text-[13px] font-medium text-ink-2">
            Funding is added hour by hour. Close whenever you like.
          </div>
        </div>
      </div>

      <div className="flex flex-col justify-center gap-3 sm:flex-row sm:flex-wrap">
        <button
          type="button"
          className="inline-flex min-h-[44px] w-full items-center justify-center rounded-[10px] border border-accent bg-accent px-5 text-[15px] font-semibold text-accent-ink transition-opacity hover:opacity-90 sm:w-auto"
          onClick={onNewPosition}
        >
          + New paper position
        </button>
        <Link
          href="/"
          className="inline-flex min-h-[44px] w-full items-center justify-center rounded-[10px] border border-line-strong bg-transparent px-5 text-[15px] font-semibold text-ink transition-colors hover:border-accent hover:bg-raised/50 sm:w-auto"
        >
          See which assets are viable
        </Link>
        {hasOtherPositions && (
          <button
            type="button"
            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-[10px] border border-line-strong bg-transparent px-5 text-[15px] font-semibold text-ink transition-colors hover:border-accent hover:bg-raised/50 sm:w-auto"
            onClick={onSwitchTab}
          >
            View closed trades
          </button>
        )}
      </div>

      <div className="mt-6 text-[13px] font-medium text-ink-2">
        No sample or demo trades are ever added to your account.
      </div>
    </div>
  );
}
