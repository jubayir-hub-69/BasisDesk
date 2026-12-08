'use client';

import type { Adapter, WalletError } from '@solana/wallet-adapter-base';
import { ConnectionProvider, WalletProvider, useWallet } from '@solana/wallet-adapter-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { AssetSymbol } from '@/lib/types';
import { useFeedStatus } from '@/components/shell/FeedStatus';
import { parseWalletBalances, type SwapSide, type WalletBalances } from './wallet-format';

/**
 * Public mainnet endpoint used ONLY so the mobile wallet adapter can infer the
 * `mainnet-beta` cluster. BasisDesk never issues RPC calls from the browser:
 * balances come from the server-side `/api/solana/balances` proxy.
 */
const MAINNET_CLUSTER_ENDPOINT = 'https://api.mainnet-beta.solana.com';
const BALANCE_POLL_MS = 60_000;
export const WALLET_OWNER_HEADER = 'x-basisdesk-wallet';

export interface SwapRequest {
  asset: AssetSymbol;
  side: SwapSide;
  amountUsd: number;
  /** Optional matrix notional tier for the secondary "Sync matrix size" quick-fill button (modal always opens at safe $25 default). */
  matrixSizeUsd?: number;
}

export const DEFAULT_SWAP_REQUEST: SwapRequest = { asset: 'SOL', side: 'buy', amountUsd: 25 };

export type BalanceStatus = 'idle' | 'loading' | 'ready' | 'error';

type BalanceRecord =
  | { wallet: string; status: 'ready'; data: WalletBalances; fetchedAt: number }
  | { wallet: string; status: 'error'; message: string; fetchedAt: number; data: WalletBalances | null };

export interface BasisWalletContextValue {
  /** Base58 public key of the connected wallet, or `null`. */
  address: string | null;
  connected: boolean;
  connecting: boolean;
  walletName: string | null;
  walletIcon: string | null;

  balanceStatus: BalanceStatus;
  balances: WalletBalances | null;
  balanceError: string | null;
  balancesFetchedAt: number | null;
  refreshingBalances: boolean;
  /** `force = true` bypasses the 15s server cache (`?refresh=1`). */
  refreshBalances: (force?: boolean) => void;

  connectModalOpen: boolean;
  openConnectModal: () => void;
  closeConnectModal: () => void;
  walletError: string | null;
  clearWalletError: () => void;

  swapModalOpen: boolean;
  /** True when a swap was requested and is waiting on (or showing) its modal. */
  swapPending: boolean;
  swapRequest: SwapRequest;
  /** Increments on each open so the swap form re-initialises cleanly. */
  swapSession: number;
  /** Opens the swap modal (prompts to connect first when no wallet is connected). */
  openSwap: (request?: Partial<SwapRequest>) => void;
  closeSwap: () => void;

  /** `{ 'x-basisdesk-wallet': pubkey }` when connected, otherwise `{}`. */
  ownerHeaders: Record<string, string>;
  disconnect: () => Promise<void>;
}

const BasisWalletContext = createContext<BasisWalletContextValue | null>(null);

export function useBasisWallet(): BasisWalletContextValue {
  const ctx = useContext(BasisWalletContext);
  if (!ctx) {
    throw new Error('useBasisWallet must be used inside <SolanaWalletProvider>.');
  }
  return ctx;
}

const noopSubscribe = () => () => {};

/** `false` during SSR + hydration, `true` afterwards — avoids wallet-detection hydration mismatches. */
export function useIsClient(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
}

async function requestBalances(
  wallet: string,
  force: boolean,
  signal: AbortSignal,
): Promise<WalletBalances> {
  const params = new URLSearchParams({ wallet, refresh: force ? '1' : '0' });
  const res = await fetch(`/api/solana/balances?${params.toString()}`, {
    cache: 'no-store',
    signal,
    headers: { Accept: 'application/json' },
  });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !body) {
    const message =
      (body && typeof body.error === 'string' && body.error) ||
      `Balance lookup failed (HTTP ${res.status}).`;
    throw new Error(message);
  }
  return parseWalletBalances(body, wallet);
}

function describeWalletError(error: WalletError): string {
  const raw = error.message?.trim();
  if (raw && /reject|denied|cancel/i.test(raw)) return 'Request was rejected in the wallet.';
  if (error.name === 'WalletNotReadyError') return 'Wallet extension not detected in this browser.';
  return raw || error.name || 'Wallet error.';
}

function BasisWalletStateProvider({
  children,
  walletError,
  clearWalletError,
}: {
  children: ReactNode;
  walletError: string | null;
  clearWalletError: () => void;
}) {
  const { publicKey, connected, connecting, wallet, disconnect: adapterDisconnect } = useWallet();
  const { refreshLedgerCount } = useFeedStatus();
  const address = useMemo(() => publicKey?.toBase58() ?? null, [publicKey]);

  /* ---------------------------------------------------------- modals */
  const [connectRequested, setConnectRequested] = useState(false);
  const [pendingSwap, setPendingSwap] = useState<SwapRequest | null>(null);
  const [swapRequest, setSwapRequest] = useState<SwapRequest>(DEFAULT_SWAP_REQUEST);
  const [swapSession, setSwapSession] = useState(0);

  // Close the connect prompt the moment the adapter reports a connection.
  useEffect(() => {
    const adapter = wallet?.adapter;
    if (!adapter) return;
    const onConnect = () => setConnectRequested(false);
    adapter.on('connect', onConnect);
    return () => {
      adapter.off('connect', onConnect);
    };
  }, [wallet]);

  const openConnectModal = useCallback(() => {
    clearWalletError();
    setConnectRequested(true);
  }, [clearWalletError]);

  const closeConnectModal = useCallback(() => {
    setConnectRequested(false);
    setPendingSwap(null);
  }, []);

  const openSwap = useCallback(
    (request?: Partial<SwapRequest>) => {
      const next: SwapRequest = { ...DEFAULT_SWAP_REQUEST, ...request };
      setSwapRequest(next);
      setSwapSession((n) => n + 1);
      setPendingSwap(next);
      if (!connected) clearWalletError();
    },
    [connected, clearWalletError],
  );

  const closeSwap = useCallback(() => setPendingSwap(null), []);

  const swapModalOpen = connected && pendingSwap !== null;
  const connectModalOpen = !connected && (connectRequested || pendingSwap !== null);

  /* -------------------------------------------------------- balances */
  const [balanceRecord, setBalanceRecord] = useState<BalanceRecord | null>(null);
  const [balanceTick, setBalanceTick] = useState(0);
  const [completedKey, setCompletedKey] = useState('');
  const forceRef = useRef(false);
  const requestKey = `${address ?? 'none'}:${balanceTick}`;

  useEffect(() => {
    if (!address) return;
    const controller = new AbortController();
    const force = forceRef.current;
    forceRef.current = false;

    requestBalances(address, force, controller.signal)
      .then((data) => {
        setBalanceRecord({ wallet: address, status: 'ready', data, fetchedAt: Date.now() });
        refreshLedgerCount();
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : 'Could not load wallet balances.';
        setBalanceRecord((prev) => ({
          wallet: address,
          status: 'error',
          message,
          fetchedAt: Date.now(),
          // Keep the last good read for this wallet visible; flag the error alongside.
          data: prev && prev.wallet === address ? prev.data : null,
        }));
        refreshLedgerCount();
      })
      .finally(() => {
        if (!controller.signal.aborted) setCompletedKey(requestKey);
      });

    return () => controller.abort();
  }, [address, requestKey, refreshLedgerCount]);

  useEffect(() => {
    if (!address) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') setBalanceTick((n) => n + 1);
    }, BALANCE_POLL_MS);
    return () => window.clearInterval(id);
  }, [address]);

  const refreshBalances = useCallback((force = true) => {
    forceRef.current = force;
    setBalanceTick((n) => n + 1);
  }, []);

  const recordForWallet = balanceRecord && balanceRecord.wallet === address ? balanceRecord : null;
  const balanceStatus: BalanceStatus = !address
    ? 'idle'
    : !recordForWallet
      ? 'loading'
      : recordForWallet.status;
  const balances = recordForWallet?.data ?? null;
  const balanceError = recordForWallet?.status === 'error' ? recordForWallet.message : null;
  const refreshingBalances = Boolean(address) && completedKey !== requestKey;

  /* ---------------------------------------------------------- misc */
  const ownerHeaders = useMemo<Record<string, string>>(() => {
    const headers: Record<string, string> = {};
    if (address) {
      headers[WALLET_OWNER_HEADER] = address;
    }
    return headers;
  }, [address]);

  const disconnect = useCallback(async () => {
    setPendingSwap(null);
    setConnectRequested(false);
    await adapterDisconnect().catch(() => undefined);
  }, [adapterDisconnect]);

  const value = useMemo<BasisWalletContextValue>(
    () => ({
      address: connected ? address : null,
      connected: connected && address !== null,
      connecting,
      walletName: connected ? (wallet?.adapter.name ?? null) : null,
      walletIcon: connected ? (wallet?.adapter.icon ?? null) : null,
      balanceStatus,
      balances,
      balanceError,
      balancesFetchedAt: recordForWallet?.fetchedAt ?? null,
      refreshingBalances,
      refreshBalances,
      connectModalOpen,
      openConnectModal,
      closeConnectModal,
      walletError,
      clearWalletError,
      swapModalOpen,
      swapPending: pendingSwap !== null,
      swapRequest,
      swapSession,
      openSwap,
      closeSwap,
      ownerHeaders,
      disconnect,
    }),
    [
      address,
      connected,
      connecting,
      wallet,
      balanceStatus,
      balances,
      balanceError,
      recordForWallet,
      refreshingBalances,
      refreshBalances,
      connectModalOpen,
      openConnectModal,
      closeConnectModal,
      walletError,
      clearWalletError,
      swapModalOpen,
      pendingSwap,
      swapRequest,
      swapSession,
      openSwap,
      closeSwap,
      ownerHeaders,
      disconnect,
    ],
  );

  return <BasisWalletContext.Provider value={value}>{children}</BasisWalletContext.Provider>;
}

/**
 * Non-custodial Solana wallet context for BasisDesk.
 * - Wallet Standard wallets (Phantom, Solflare, Backpack, …) are auto-detected, so no
 *   heavy multi-chain adapter bundle ships to the client; install links render when absent.
 * - Read-only balances come from the server proxy; the browser never holds a key
 *   and never sees an RPC/API secret.
 */
export function SolanaWalletProvider({ children }: { children: ReactNode }) {
  const wallets = useMemo<Adapter[]>(() => [], []);
  const [walletError, setWalletError] = useState<string | null>(null);

  const onError = useCallback((error: WalletError) => {
    setWalletError(describeWalletError(error));
  }, []);
  const clearWalletError = useCallback(() => setWalletError(null), []);

  return (
    <ConnectionProvider endpoint={MAINNET_CLUSTER_ENDPOINT}>
      <WalletProvider wallets={wallets} autoConnect onError={onError} localStorageKey="basisdesk:wallet">
        <BasisWalletStateProvider walletError={walletError} clearWalletError={clearWalletError}>
          {children}
        </BasisWalletStateProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
