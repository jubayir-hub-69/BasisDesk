'use client';

import { RefreshCw, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { LedgerResponsePayload } from '@/lib/server/ledger-service';
import type { ApiLedgerEntry, ApiSource, CacheStatus } from '@/lib/types';
import { formatInt, formatPct, formatTimestampUtc } from './formatters';

type SourceTab = 'all' | ApiSource;

const SOURCE_TABS: ReadonlyArray<{ id: SourceTab; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'coingecko', label: 'CoinGecko' },
  { id: 'hyperliquid', label: 'Hyperliquid' },
  { id: 'jupiter', label: 'Jupiter' },
  { id: 'solana_rpc', label: 'Solana RPC' },
];

const SOURCE_LABEL: Record<ApiSource, string> = {
  coingecko: 'CoinGecko',
  hyperliquid: 'Hyperliquid',
  jupiter: 'Jupiter',
  solana_rpc: 'Solana RPC',
};

const LEDGER_LIMIT = 250;
const AUTO_REFRESH_MS = 15_000;
const CLOSE_TIMEOUT_MS = 400;

let cachedDisplayTransitionSupport: boolean | undefined;

function canTransitionDisplay(): boolean {
  if (cachedDisplayTransitionSupport !== undefined) return cachedDisplayTransitionSupport;
  if (
    typeof window === 'undefined' ||
    !window.CSS?.supports?.('transition-behavior', 'allow-discrete') ||
    !document.body
  ) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  void getComputedStyle(probe).display;
  probe.style.display = 'none';
  cachedDisplayTransitionSupport = getComputedStyle(probe).display === 'block';
  probe.remove();
  return cachedDisplayTransitionSupport;
}

function supportsTopLayerExit(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.CSS?.supports?.('overlay', 'auto')) &&
    canTransitionDisplay()
  );
}

interface LedgerResult {
  source: SourceTab;
  key: string;
  payload: LedgerResponsePayload | null;
  error: string | null;
}

async function fetchLedger(source: SourceTab, signal: AbortSignal): Promise<LedgerResult['payload']> {
  const qs = new URLSearchParams({ limit: String(LEDGER_LIMIT) });
  if (source !== 'all') qs.set('source', source);
  const res = await fetch(`/api/ledger?${qs.toString()}`, { cache: 'no-store', signal });
  if (!res.ok) {
    throw new Error(
      res.status === 503
        ? 'The Redis ledger is currently unavailable.'
        : `Ledger request failed (HTTP ${res.status}).`,
    );
  }
  return (await res.json()) as LedgerResponsePayload;
}

function statusTone(entry: ApiLedgerEntry): string {
  if (entry.error || entry.status === 0 || entry.status >= 400) return 'text-neg';
  if (entry.status >= 300) return 'text-ink-2';
  return 'text-pos';
}

function cacheTone(status: CacheStatus): string {
  switch (status) {
    case 'HIT':
      return 'tone-viable';
    case 'STALE':
      return 'tone-friction';
    default:
      return 'tone-neutral';
  }
}

export interface ApiLedgerDrawerProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Global slide-over audit drawer for every upstream API call BasisDesk makes
 * (live `GET /api/ledger`). Built on a native modal <dialog>, which supplies
 * dialog semantics, `aria-modal`, focus containment, Esc dismissal and focus return.
 */
export function ApiLedgerDrawer({ open, onClose }: ApiLedgerDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOutsideRef = useRef(false);
  const titleId = useId();
  const [source, setSource] = useState<SourceTab>('all');
  const [tick, setTick] = useState(0);
  const [result, setResult] = useState<LedgerResult | null>(null);

  const requestKey = `${source}:${tick}`;

  /* Sync native dialog with `open`, using native discrete exit when supported and `data-closing` fallback otherwise. */
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      dialog.removeAttribute('data-closing');
      if (!dialog.open) dialog.showModal();
      return;
    }
    if (!dialog.open) return;

    if (supportsTopLayerExit()) {
      dialog.close();
      return;
    }

    let cancelled = false;
    dialog.setAttribute('data-closing', '');
    const animations = dialog.getAnimations({ subtree: true });
    const settled =
      animations.length > 0
        ? Promise.race([
            Promise.allSettled(animations.map((a) => a.finished)),
            new Promise((resolve) => window.setTimeout(resolve, CLOSE_TIMEOUT_MS)),
          ])
        : Promise.resolve();

    void settled.then(() => {
      if (cancelled) return;
      dialog.removeAttribute('data-closing');
      if (dialog.open) dialog.close();
    });

    return () => {
      cancelled = true;
    };
  }, [open]);

  /* Live data: fetch on open / source change / manual refresh, auto-refresh while open. */
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();

    fetchLedger(source, controller.signal)
      .then((payload) => setResult({ source, key: requestKey, payload, error: null }))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setResult((prev) => ({
          source,
          key: requestKey,
          payload: prev?.source === source ? prev.payload : null,
          error: err instanceof Error ? err.message : 'Ledger request failed.',
        }));
      });

    return () => controller.abort();
  }, [open, source, requestKey]);

  useEffect(() => {
    if (!open) return;
    const id = window.setInterval(() => setTick((t) => t + 1), AUTO_REFRESH_MS);
    return () => window.clearInterval(id);
  }, [open]);

  const handleRefresh = useCallback(() => setTick((t) => t + 1), []);

  const sourceMatches = result?.source === source;
  const payload = sourceMatches ? result?.payload ?? null : null;
  const error = sourceMatches ? result?.error ?? null : null;
  const refreshing = open && result?.key !== requestKey;
  const initialLoading = !sourceMatches;
  const stats = payload?.stats;
  const entries = payload?.entries ?? [];
  const hitRate =
    stats && stats.hitCount + stats.missCount > 0
      ? stats.hitCount / (stats.hitCount + stats.missCount)
      : null;

  const isOutsideDialog = useCallback(
    (clientX: number, clientY: number, dialog: HTMLDialogElement): boolean => {
      const rect = dialog.getBoundingClientRect();
      return (
        clientX < rect.left ||
        clientX > rect.right ||
        clientY < rect.top ||
        clientY > rect.bottom
      );
    },
    [],
  );

  return (
    <dialog
      ref={dialogRef}
      className="bd-drawer"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={() => {
        if (open) onClose();
      }}
      onPointerDown={(event) => {
        pressedOutsideRef.current = isOutsideDialog(
          event.clientX,
          event.clientY,
          event.currentTarget,
        );
      }}
      onPointerUp={(event) => {
        const shouldClose =
          pressedOutsideRef.current &&
          isOutsideDialog(event.clientX, event.clientY, event.currentTarget);
        pressedOutsideRef.current = false;
        if (shouldClose) onClose();
      }}
    >
      {/* Header */}
      <header className="flex items-start justify-between gap-4 border-b border-line px-5 pb-4 pt-5">
        <div className="min-w-0">
          <p className="bd-eyebrow">Audit trail</p>
          <h1 id={titleId} className="mt-2 text-[17px] font-semibold tracking-tight text-ink">
            API Ledger
          </h1>
          <p className="mt-1.5 max-w-[56ch] text-[12.5px] leading-relaxed text-ink-2">
            Every upstream call made by the BasisDesk collector and API — source, endpoint, status, latency,
            and cache state, read live from Redis.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            className="bd-btn"
            onClick={handleRefresh}
            disabled={refreshing}
            aria-label="Refresh API ledger"
          >
            <RefreshCw size={13} className={refreshing ? 'bd-spin' : ''} aria-hidden="true" />
            Refresh
          </button>
          <button
            type="button"
            className="bd-btn bd-btn-icon"
            onClick={onClose}
            aria-label="Close API ledger"
            autoFocus
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Summary strip */}
      <section
        aria-label="Ledger summary"
        className="grid grid-cols-2 gap-px border-b border-line bg-line sm:grid-cols-4"
      >
        <SummaryCell label="Total calls">
          <span className="font-mono tabular-nums text-[18px] font-semibold text-ink">
            {formatInt(stats?.total)}
          </span>
        </SummaryCell>
        <SummaryCell label="Errors">
          {stats ? (
            <span
              className={`bd-pill font-mono tabular-nums ${stats.errorCount === 0 ? 'tone-viable' : 'tone-squeeze'}`}
            >
              <span className="bd-dot" aria-hidden="true" />
              {stats.errorCount === 0 ? '0 errors' : `${formatInt(stats.errorCount)} errors`}
            </span>
          ) : (
            <span className="font-mono tabular-nums text-[18px] text-ink-3">—</span>
          )}
        </SummaryCell>
        <SummaryCell label="Avg latency">
          <span className="font-mono tabular-nums text-[18px] font-semibold text-ink">
            {stats?.avgLatencyMs != null ? Math.round(stats.avgLatencyMs).toLocaleString('en-US') : '—'}
            {stats?.avgLatencyMs != null ? (
              <span className="ml-1 text-[12px] font-medium text-ink-3">ms</span>
            ) : null}
          </span>
        </SummaryCell>
        <SummaryCell label="Cache hit rate">
          <span className="font-mono tabular-nums text-[18px] font-semibold text-ink">
            {formatPct(hitRate, { digits: 0 })}
          </span>
        </SummaryCell>
      </section>

      {/* Source filter */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
        <div className="bd-seg" role="group" aria-label="Filter by source">
          {SOURCE_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-pressed={source === tab.id}
              onClick={() => setSource(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <p className="font-mono tabular-nums text-[11.5px] text-ink-3">
          {payload ? (
            <>
              Read {formatTimestampUtc(payload.checkedAt)}
              <span className="text-ink-3"> · showing {formatInt(entries.length)} of {formatInt(payload.totalMatching)}</span>
            </>
          ) : (
            'Awaiting ledger read'
          )}
        </p>
      </div>

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-auto" tabIndex={0} role="region" aria-label="API call log">
        {error ? (
          <div className="m-5 rounded-[10px] border border-[rgba(244,63,94,0.28)] bg-[rgba(244,63,94,0.07)] p-4 tone-squeeze">
            <p className="text-[13px] font-semibold text-tone">Ledger unavailable</p>
            <p className="mt-1 text-[12.5px] leading-relaxed text-ink-2">{error}</p>
            <button type="button" className="bd-btn mt-3" onClick={handleRefresh}>
              Retry
            </button>
          </div>
        ) : initialLoading ? (
          <div className="space-y-2 p-5" aria-busy="true" aria-label="Loading ledger">
            {Array.from({ length: 10 }, (_, i) => (
              <div key={i} className="bd-skeleton h-7" />
            ))}
          </div>
        ) : entries.length === 0 ? (
          <div className="m-5 rounded-[10px] border border-line p-6 text-center">
            <p className="text-[13px] font-medium text-ink">No API calls recorded</p>
            <p className="mt-1 text-[12.5px] text-ink-3">
              {source === 'all'
                ? 'The Redis ledger is empty. It fills as the collector polls upstream sources.'
                : `No ${SOURCE_LABEL[source]} calls in the ledger buffer.`}
            </p>
          </div>
        ) : (
          <table className="bd-ledger-table">
            <thead>
              <tr>
                <th scope="col">Time (UTC)</th>
                <th scope="col">Source</th>
                <th scope="col">Endpoint</th>
                <th scope="col" className="text-right">
                  Status
                </th>
                <th scope="col" className="text-right">
                  Latency
                </th>
                <th scope="col">Cache</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry, index) => (
                <tr key={`${entry.ts}-${entry.source}-${index}`}>
                  <td
                    className="font-mono tabular-nums text-ink-2"
                    title={formatTimestampUtc(entry.ts)}
                  >
                    {formatTimestampUtc(entry.ts, { date: false }).replace(' UTC', '')}
                  </td>
                  <td>
                    <span className="bd-pill tone-neutral">{SOURCE_LABEL[entry.source] ?? entry.source}</span>
                  </td>
                  <td className="max-w-[260px]">
                    <span
                      className="block truncate font-mono tabular-nums text-ink"
                      title={entry.error ? `${entry.endpoint} — ${entry.error}` : entry.endpoint}
                    >
                      {entry.endpoint}
                    </span>
                  </td>
                  <td className={`text-right font-mono tabular-nums font-medium ${statusTone(entry)}`}>
                    {entry.status === 0 ? 'ERR' : entry.status}
                  </td>
                  <td className="text-right font-mono tabular-nums text-ink-2">
                    {Math.round(entry.latencyMs).toLocaleString('en-US')}
                    <span className="text-ink-3"> ms</span>
                  </td>
                  <td>
                    <span className={`bd-pill font-mono tabular-nums ${cacheTone(entry.cacheStatus)}`}>
                      {entry.cacheStatus}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </dialog>
  );
}

function SummaryCell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 bg-[#0b0e14] px-5 py-3.5">
      <span className="bd-eyebrow">{label}</span>
      <div className="flex h-[26px] items-center">{children}</div>
    </div>
  );
}
