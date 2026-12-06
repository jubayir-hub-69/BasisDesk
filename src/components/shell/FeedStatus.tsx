'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

export type FeedState = 'connecting' | 'live' | 'stale' | 'cold' | 'error';

export type FeedDataSource = 'redis' | 'turso_fallback' | 'none';

export interface FeedStatus {
  state: FeedState;
  /** Matrix snapshot timestamp (epoch ms) — the data timestamp every figure is tied to. */
  updatedAt: number | null;
  stale: boolean;
  dataSource: FeedDataSource | null;
}

const INITIAL_FEED: FeedStatus = {
  state: 'connecting',
  updatedAt: null,
  stale: false,
  dataSource: null,
};

interface FeedContextValue {
  feed: FeedStatus;
  /** Number of API calls currently buffered in the Redis ledger (null until first read). */
  ledgerCount: number | null;
  /** Pages that load `/api/matrix` push their freshest status here for instant header updates. */
  reportFeed: (next: FeedStatus) => void;
  refreshLedgerCount: () => void;
}

const FeedContext = createContext<FeedContextValue | null>(null);

const POLL_INTERVAL_MS = 20_000;
const PAGE_REPORT_PRECEDENCE_MS = 45_000;

interface HealthBody {
  updatedAt?: number | null;
  stale?: boolean;
  dataSource?: FeedDataSource;
}

/** Map a matrix payload (or error) to header feed status. */
export function feedFromMatrix(input: {
  updatedAt: number;
  stale: boolean;
  dataSource?: 'redis' | 'turso_fallback';
}): FeedStatus {
  return {
    state: input.stale ? 'stale' : 'live',
    updatedAt: input.updatedAt,
    stale: input.stale,
    dataSource: input.dataSource ?? (input.stale ? 'turso_fallback' : 'redis'),
  };
}

export function FeedStatusProvider({ children }: { children: ReactNode }) {
  const [feed, setFeed] = useState<FeedStatus>(INITIAL_FEED);
  const [ledgerCount, setLedgerCount] = useState<number | null>(null);
  const lastPageReportAt = useRef<number>(0);

  const reportFeed = useCallback((next: FeedStatus) => {
    lastPageReportAt.current = Date.now();
    setFeed(next);
  }, []);

  const loadLedgerCount = useCallback(async () => {
    try {
      const res = await fetch('/api/ledger?limit=1', { cache: 'no-store' });
      if (!res.ok) return;
      const body = (await res.json()) as { totalBuffered?: number };
      if (typeof body.totalBuffered === 'number') setLedgerCount(body.totalBuffered);
    } catch {
      /* header badge is best-effort */
    }
  }, []);

  const refreshLedgerCount = useCallback(() => {
    void loadLedgerCount();
  }, [loadLedgerCount]);

  useEffect(() => {
    let active = true;

    const pollHealth = async () => {
      // A page that fetched /api/matrix recently is authoritative.
      if (Date.now() - lastPageReportAt.current < PAGE_REPORT_PRECEDENCE_MS) return;
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        const body = (await res.json()) as HealthBody;
        if (!active) return;
        const updatedAt = typeof body.updatedAt === 'number' ? body.updatedAt : null;
        if (updatedAt === null || body.dataSource === 'none') {
          setFeed({ state: 'cold', updatedAt: null, stale: false, dataSource: 'none' });
          return;
        }
        setFeed({
          state: body.stale ? 'stale' : 'live',
          updatedAt,
          stale: Boolean(body.stale),
          dataSource: body.dataSource ?? null,
        });
      } catch {
        if (!active) return;
        setFeed((prev) =>
          prev.state === 'connecting'
            ? { state: 'error', updatedAt: null, stale: false, dataSource: null }
            : prev,
        );
      }
    };

    const tick = () => {
      void pollHealth();
      void loadLedgerCount();
    };

    tick();
    const id = window.setInterval(tick, POLL_INTERVAL_MS);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [loadLedgerCount]);

  const value = useMemo<FeedContextValue>(
    () => ({ feed, ledgerCount, reportFeed, refreshLedgerCount }),
    [feed, ledgerCount, reportFeed, refreshLedgerCount],
  );

  return <FeedContext.Provider value={value}>{children}</FeedContext.Provider>;
}

export function useFeedStatus(): FeedContextValue {
  const ctx = useContext(FeedContext);
  if (!ctx) {
    throw new Error('useFeedStatus must be used inside <AppShell />');
  }
  return ctx;
}
