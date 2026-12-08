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

export type RefreshHandler = () => void | Promise<void>;

export interface FeedStatus {
  state: FeedState;
  /** Matrix snapshot timestamp (epoch ms) — the data timestamp every figure is tied to. */
  updatedAt: number | null;
  stale: boolean;
  dataSource: FeedDataSource | null;
}

export interface ReportFeedInput extends FeedStatus {
  /** Optional active-page refresh callback wired into the global footer Refresh button. */
  onRefresh?: RefreshHandler | null;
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
  /** True while a manual footer refresh is currently running. */
  refreshing: boolean;
  /** Pages that load `/api/matrix` or `/api/blotter` push their freshest status (and optional onRefresh) here. */
  reportFeed: (next: ReportFeedInput) => void;
  /** Register an active-page refresh handler; returns an unregister cleanup function. */
  registerRefresh: (handler: RefreshHandler | null) => () => void;
  /** Trigger the active page's refresh handler (or re-poll `/api/health` if none is registered). */
  triggerRefresh: () => void;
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
  const [refreshing, setRefreshing] = useState(false);
  const lastPageReportAt = useRef<number>(0);
  const refreshHandlerRef = useRef<RefreshHandler | null>(null);

  const loadLedgerCount = useCallback(async () => {
    try {
      const res = await fetch('/api/ledger?limit=1', { cache: 'no-store' });
      if (!res.ok) return;
      const body = (await res.json()) as { totalBuffered?: number };
      if (typeof body.totalBuffered === 'number') setLedgerCount(body.totalBuffered);
    } catch {
      /* ledger badge is best-effort */
    }
  }, []);

  const pollHealth = useCallback(async (force = false) => {
    if (!force && Date.now() - lastPageReportAt.current < PAGE_REPORT_PRECEDENCE_MS) return;
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      const body = (await res.json()) as HealthBody;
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
      setFeed((prev) =>
        prev.state === 'connecting' || force
          ? { state: 'error', updatedAt: null, stale: false, dataSource: null }
          : prev,
      );
    }
  }, []);

  const reportFeed = useCallback((next: ReportFeedInput) => {
    lastPageReportAt.current = Date.now();
    if (next.onRefresh !== undefined) {
      refreshHandlerRef.current = next.onRefresh;
    }
    setFeed({
      state: next.state,
      updatedAt: next.updatedAt,
      stale: next.stale,
      dataSource: next.dataSource,
    });
  }, []);

  const registerRefresh = useCallback((handler: RefreshHandler | null) => {
    refreshHandlerRef.current = handler;
    return () => {
      if (refreshHandlerRef.current === handler) {
        refreshHandlerRef.current = null;
      }
    };
  }, []);

  const refreshLedgerCount = useCallback(() => {
    void loadLedgerCount();
  }, [loadLedgerCount]);

  const triggerRefresh = useCallback(() => {
    setRefreshing(true);
    const run = async () => {
      try {
        if (refreshHandlerRef.current) {
          await refreshHandlerRef.current();
        } else {
          await pollHealth(true);
        }
        await loadLedgerCount();
      } finally {
        setRefreshing(false);
      }
    };
    void run();
  }, [pollHealth, loadLedgerCount]);

  useEffect(() => {
    const initTimer = window.setTimeout(() => {
      void pollHealth(false);
      void loadLedgerCount();
    }, 0);
    const id = window.setInterval(() => {
      void pollHealth(false);
    }, POLL_INTERVAL_MS);
    return () => {
      window.clearTimeout(initTimer);
      window.clearInterval(id);
    };
  }, [pollHealth, loadLedgerCount]);

  const value = useMemo<FeedContextValue>(
    () => ({
      feed,
      ledgerCount,
      refreshing,
      reportFeed,
      registerRefresh,
      triggerRefresh,
      refreshLedgerCount,
    }),
    [feed, ledgerCount, refreshing, reportFeed, registerRefresh, triggerRefresh, refreshLedgerCount],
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
