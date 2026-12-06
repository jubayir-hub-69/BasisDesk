'use client';

import {
  AlertCircle,
  BookOpen,
  Lock,
  Plus,
  RefreshCw,
  Wallet,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  feedFromMatrix,
  StaleBanner,
  useFeedStatus,
  useNow,
} from '@/components/shell';
import { useBasisWallet } from '@/components/wallet';
import type {
  EnrichedPaperPosition,
  FundingReconciliationReport,
  ListBlotterPositionsResult,
} from '@/lib/server/blotter-service';
import type { AssetSymbol } from '@/lib/types';
import {
  fmtAgeSeconds,
  fmtSignedUsd,
  fmtUsd,
  fmtUtcDateTime,
  signTone,
} from '@/components/asset/format';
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

type BlotterTab = 'open' | 'closed';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ok'; data: ListBlotterPositionsResult };

function formatOwnerBadge(ownerId: string): {
  label: string;
  detail: string;
  isWallet: boolean;
} {
  if (ownerId.startsWith('wallet:')) {
    const pubkey = ownerId.slice('wallet:'.length);
    const short = pubkey.length > 10 ? `${pubkey.slice(0, 4)}…${pubkey.slice(-4)}` : pubkey;
    return {
      label: `Wallet ${short}`,
      detail: `Isolated paper blotter scoped to Solana wallet ${pubkey}.`,
      isWallet: true,
    };
  }
  const short = ownerId.length > 14 ? `${ownerId.slice(0, 12)}…` : ownerId;
  return {
    label: `Session ${short}`,
    detail: `Isolated multi-user paper blotter scoped to your HttpOnly session (${ownerId}). Other users cannot view or modify your positions.`,
    isWallet: false,
  };
}

function formatFundingMetric(value: number): string {
  const abs = Math.abs(value);
  return fmtSignedUsd(value, abs > 0 && abs < 1 ? 4 : 2);
}

export function PaperBlotterView({ initialPrefill = null }: PaperBlotterViewProps) {
  const tabBaseId = useId();
  const { feed, reportFeed, refreshLedgerCount } = useFeedStatus();
  const { address: walletAddress, ownerHeaders } = useBasisWallet();
  const now = useNow(1000);

  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [requestTick, setRequestTick] = useState(0);
  const [completedKey, setCompletedKey] = useState('');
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

  const requestKey = `${walletAddress ?? 'session'}:${requestTick}`;
  const refreshing = completedKey !== requestKey;

  const triggerRefresh = useCallback(() => {
    setRequestTick((n) => n + 1);
  }, []);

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
          let message = `Could not load paper blotter (HTTP ${res.status}).`;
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
          reportFeed(
            feedFromMatrix({
              updatedAt: data.updatedAt,
              stale: data.stale,
              dataSource: data.stale ? 'turso_fallback' : 'redis',
            }),
          );
        }
        setState({ kind: 'ok', data });
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setState((prev) =>
          prev.kind === 'ok'
            ? prev
            : { kind: 'error', message: 'Could not reach the BasisDesk Paper Blotter API.' },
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
  }, [reportFeed, requestKey, ownerHeaders]);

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
      const next: BlotterTab = activeTab === 'open' ? 'closed' : 'open';
      setActiveTab(next);
      (next === 'open' ? openTabRef.current : closedTabRef.current)?.focus();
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

  const ownerBadge = data ? formatOwnerBadge(data.ownerId) : null;
  const visiblePositions = activeTab === 'open' ? openPositions : closedPositions;
  const shellAlreadyShowsStale = feed.stale && feed.state === 'stale';
  const liveAgeSeconds =
    data && data.updatedAt !== null ? Math.max(0, Math.floor((now - data.updatedAt) / 1000)) : null;

  return (
    <>
      {data?.stale && !shellAlreadyShowsStale && (
        <StaleBanner updatedAt={data.updatedAt} dataSource="turso_fallback" />
      )}

      <main className="mx-auto max-w-[1360px] space-y-5 px-4 py-6 sm:px-6 sm:py-8">
        {/* Page Header */}
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-ink">
                Paper Blotter
              </h1>
              <span className="bd-pill tone-accent">Perp Leg: Paper Traded</span>
              {ownerBadge && (
                <span
                  className={`bd-pill font-mono ${ownerBadge.isWallet ? 'tone-viable' : 'tone-neutral'}`}
                  title={ownerBadge.detail}
                >
                  {ownerBadge.isWallet ? (
                    <Wallet size={11} aria-hidden="true" />
                  ) : (
                    <Lock size={11} aria-hidden="true" />
                  )}
                  {ownerBadge.label}
                </span>
              )}
            </div>
            <p className="mt-1.5 max-w-[66ch] text-[13px] leading-relaxed text-ink-2">
              Track delta-neutral spot + short perp paper trades marked against live CoinGecko spot,
              Hyperliquid perp marks, real Jupiter execution friction, and settled Hyperliquid
              hourly funding prints.
            </p>
          </div>

          <div className="flex shrink-0 flex-col items-end gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="bd-btn bd-btn-icon"
                onClick={triggerRefresh}
                disabled={refreshing}
                aria-label="Refresh paper blotter"
                title="Refresh positions"
              >
                <RefreshCw size={13} className={refreshing ? 'bd-spin' : ''} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="bd-btn bd-btn-primary"
                onClick={handleOpenNewModal}
              >
                <Plus size={14} aria-hidden="true" />
                New Paper Position
              </button>
            </div>
            {data?.updatedAt && (
              <div className="font-mono text-[11px] tabular-nums text-ink-3">
                Marked {fmtUtcDateTime(data.updatedAt)} · age {fmtAgeSeconds(liveAgeSeconds)}
              </div>
            )}
          </div>
        </header>

        {/* Portfolio Summary KPI Strip */}
        <section aria-label="Portfolio summary" className="bd-card overflow-hidden">
          {state.kind === 'loading' ? (
            <div className="grid grid-cols-2 gap-px bg-white/[0.07] lg:grid-cols-4" aria-busy="true">
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="bg-[#0E1118] p-5">
                  <div className="bd-skeleton h-3 w-24" />
                  <div className="bd-skeleton mt-3 h-7 w-32" />
                </div>
              ))}
            </div>
          ) : (
            <dl className="grid grid-cols-2 gap-px bg-white/[0.07] lg:grid-cols-4">
              <KpiCell
                label="Open Positions"
                value={data ? `${data.summary.openCount}` : '—'}
                sub={data ? `${data.summary.closedCount} closed & reconciled` : undefined}
              />
              <KpiCell
                label="Active Notional"
                value={data ? fmtUsd(data.summary.totalNotionalUsd, 0) : '—'}
                sub="Open spot + short perp size"
              />
              <KpiCell
                label="Total Accrued Funding"
                value={data ? formatFundingMetric(data.summary.totalAccruedFundingUsd) : '—'}
                tone={data ? signTone(data.summary.totalAccruedFundingUsd) : undefined}
                sub="Settled Hyperliquid hourly prints"
              />
              <KpiCell
                label="Total Net PnL"
                value={data ? fmtSignedUsd(data.summary.totalNetPnlUsd, 2) : '—'}
                tone={data ? signTone(data.summary.totalNetPnlUsd) : undefined}
                sub="Basis + funding − entry/exit friction"
              />
            </dl>
          )}
        </section>

        {/* Tabs & Action bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3">
          <div role="tablist" aria-label="Blotter views" className="bd-seg">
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
              className={`inline-flex items-center gap-2 ${
                activeTab === 'open'
                  ? '!bg-[rgba(56,189,248,0.1)] !text-[#e8f7ff] shadow-[inset_0_0_0_1px_rgba(56,189,248,0.32)]'
                  : ''
              }`}
            >
              <span>Open Positions</span>
              <span className="rounded-full bg-white/[0.08] px-1.5 py-px font-mono text-[10.5px] tabular-nums">
                {openPositions.length}
              </span>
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
              className={`inline-flex items-center gap-2 ${
                activeTab === 'closed'
                  ? '!bg-[rgba(56,189,248,0.1)] !text-[#e8f7ff] shadow-[inset_0_0_0_1px_rgba(56,189,248,0.32)]'
                  : ''
              }`}
            >
              <span>Closed &amp; Reconciled</span>
              <span className="rounded-full bg-white/[0.08] px-1.5 py-px font-mono text-[10.5px] tabular-nums">
                {closedPositions.length}
              </span>
            </button>
          </div>

          <span className="text-[11.5px] text-ink-3">
            {ownerBadge
              ? ownerBadge.isWallet
                ? `Wallet-bound blotter active · scoped to ${ownerBadge.label}`
                : 'Multi-user isolation active · private to this browser session'
              : 'Loading session…'}
          </span>
        </div>

        {/* Tabpanel Body */}
        <section
          id={`${tabBaseId}-panel-${activeTab}`}
          role="tabpanel"
          aria-labelledby={`${tabBaseId}-tab-${activeTab}`}
          className="space-y-4"
        >
          {state.kind === 'loading' ? (
            <div className="space-y-4" aria-busy="true">
              <div className="bd-skeleton h-56 w-full rounded-[14px]" />
              <div className="bd-skeleton h-56 w-full rounded-[14px]" />
            </div>
          ) : state.kind === 'error' ? (
            <div role="alert" className="bd-card p-8 text-center">
              <AlertCircle size={22} className="mx-auto text-rose-400" aria-hidden="true" />
              <h2 className="mt-3 text-[15px] font-semibold text-ink">Paper blotter unavailable</h2>
              <p className="mx-auto mt-1.5 max-w-md text-[13px] text-ink-2">{state.message}</p>
              <button
                type="button"
                className="bd-btn bd-btn-primary mt-5"
                onClick={triggerRefresh}
              >
                <RefreshCw size={13} aria-hidden="true" />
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

function KpiCell({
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
    <div className="bg-[#0E1118] px-5 py-4">
      <dt className="bd-eyebrow">{label}</dt>
      <dd className={`mt-2 font-mono text-[22px] font-semibold leading-none tabular-nums ${tone ?? 'text-ink'}`}>
        {value}
      </dd>
      {sub && <div className="mt-1.5 text-[11px] text-ink-3">{sub}</div>}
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
  return (
    <div className="bd-card px-6 py-12 text-center">
      <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-white/[0.08] bg-white/[0.03] text-ink-2">
        <BookOpen size={18} aria-hidden="true" />
      </div>
      <h2 className="mt-4 text-[15px] font-semibold text-ink">
        {tab === 'open'
          ? 'No open paper positions in your session'
          : 'No closed & reconciled positions yet'}
      </h2>
      <p className="mx-auto mt-2 max-w-lg text-[13px] leading-relaxed text-ink-2">
        {tab === 'open'
          ? 'Opening a paper position locks the live CoinGecko spot mid, Hyperliquid perp mark, and real Jupiter Swap V2 buy friction. As UTC hours pass, sync or close at any time to reconcile accrued funding print-by-print against settled Hyperliquid fundingHistory.'
          : 'When you close an open paper position, BasisDesk locks live exit prices and Jupiter sell friction, reconciles every settled Hyperliquid hourly funding print, and archives the verified trade here.'}
      </p>
      <p className="mt-2 text-[11.5px] text-ink-3">
        Zero sample or demo rows are ever injected into your blotter.
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
        {tab === 'open' ? (
          <>
            <button type="button" className="bd-btn bd-btn-primary" onClick={onNewPosition}>
              <Plus size={14} aria-hidden="true" />
              New Paper Position
            </button>
            <Link href="/" className="bd-btn">
              Inspect Carry Matrix
            </Link>
            {hasOtherPositions && (
              <button type="button" className="bd-btn" onClick={onSwitchTab}>
                View Closed &amp; Reconciled
              </button>
            )}
          </>
        ) : (
          <>
            {hasOtherPositions ? (
              <button type="button" className="bd-btn bd-btn-primary" onClick={onSwitchTab}>
                View Open Positions
              </button>
            ) : (
              <button type="button" className="bd-btn bd-btn-primary" onClick={onNewPosition}>
                <Plus size={14} aria-hidden="true" />
                New Paper Position
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
