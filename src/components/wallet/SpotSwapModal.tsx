'use client';

import { useWallet } from '@solana/wallet-adapter-react';
import { VersionedTransaction } from '@solana/web3.js';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ModalDialog } from '@/components/blotter/ModalDialog';
import { useFeedStatus } from '@/components/shell/FeedStatus';
import {
  EM_DASH,
  formatAgeSeconds,
  formatBps,
  formatPrice,
  formatUsd,
} from '@/components/shell/formatters';
import { useNow } from '@/components/shell/useNow';
import { ASSET_REGISTRY } from '@/lib/assets';
import { ASSETS, type AssetSymbol } from '@/lib/types';
import { useBasisWallet, type SwapRequest } from './SolanaWalletProvider';
import {
  atomicToUi,
  base64ToBytes,
  bytesToBase64,
  formatTokenAmount,
  shortAddress,
  tokenDecimals,
  type SwapSide,
} from './wallet-format';

const SIZE_PRESETS_USD: readonly number[] = [10, 25, 50, 100, 1000] as const;
const MIN_SWAP_USD = 1;
const MAX_SWAP_USD = 100_000;
const HIGH_NOTIONAL_GUARD_USD = 500;
const QUOTE_DEBOUNCE_MS = 380;
const QUOTE_STALE_WARN_SEC = 30;

interface SwapOrderQuote {
  asset: AssetSymbol;
  side: SwapSide;
  amountUsd: number;
  taker: string;
  requestId: string;
  transaction: string | null;
  inAmount: string;
  outAmount: string;
  inAmountDecimal: number;
  outAmountDecimal: number;
  feeBps: number | null;
  router: string | null;
  swapType: string | null;
  priceImpactPct: number | null;
  midPrice: number | null;
  costBps: number | null;
  errorCode: number | string | null;
  errorMessage: string | null;
}

interface SwapExecuteResponse {
  status: string;
  code: number | null;
  signature: string | null;
  slot: number | null;
  solscanUrl: string | null;
  inputAmountResult: string | null;
  outputAmountResult: string | null;
  error: string | null;
}

type QuoteResult =
  | { key: string; kind: 'ok'; quote: SwapOrderQuote; fetchedAt: number }
  | { key: string; kind: 'error'; message: string; code: string | null; fetchedAt: number };

interface SwapReceipt {
  asset: AssetSymbol;
  side: SwapSide;
  amountUsd: number;
  quote: SwapOrderQuote;
  execution: SwapExecuteResponse;
  completedAt: number;
}

function formatPriceImpact(pct: number | null): { text: string; tone: string } {
  if (pct === null || !Number.isFinite(pct)) return { text: EM_DASH, tone: 'text-ink-3' };
  const abs = Math.abs(pct);
  const formatted = `${pct > 0 ? '+' : ''}${pct.toFixed(abs < 0.1 ? 3 : 2)}%`;
  if (abs >= 1) return { text: formatted, tone: 'text-neg' };
  if (abs >= 0.35) return { text: formatted, tone: 'text-amber-300' };
  return { text: formatted, tone: 'text-ink-2' };
}

function describeExecutionError(err: unknown): string {
  if (err instanceof Error) {
    const msg = err.message.trim();
    if (/reject|denied|cancel/i.test(msg)) {
      return 'Transaction signature cancelled in wallet. Nothing was broadcast.';
    }
    return msg || 'Failed to sign or execute swap transaction.';
  }
  return 'Failed to sign or execute swap transaction.';
}

/**
 * Safety-First Mainnet Jupiter V2 Spot Swap modal.
 * - Mainnet only for the spot leg; perp leg stays paper-traded (zero exchange keys/custody).
 * - Safe $25 USDC default, mandatory high-notional confirmation at >= $500.
 * - Live quote review before non-custodial wallet signing (base64 -> Uint8Array -> VersionedTransaction).
 * - Post-swap Solscan receipt + 1-click Paper Blotter short perp pairing.
 */
export function SpotSwapModal() {
  const titleId = useId();
  const { swapModalOpen, closeSwap, swapRequest, swapSession } = useBasisWallet();
  const [busy, setBusy] = useState(false);

  return (
    <ModalDialog
      open={swapModalOpen}
      onClose={closeSwap}
      labelledBy={titleId}
      maxWidth="580px"
      busy={busy}
    >
      {swapSession > 0 ? (
        <SpotSwapBody
          key={swapSession}
          open={swapModalOpen}
          titleId={titleId}
          initialRequest={swapRequest}
          onClose={closeSwap}
          onBusyChange={setBusy}
        />
      ) : null}
    </ModalDialog>
  );
}

function SpotSwapBody({
  open,
  titleId,
  initialRequest,
  onClose,
  onBusyChange,
}: {
  open: boolean;
  titleId: string;
  initialRequest: SwapRequest;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const amountInputId = useId();
  const confirmGuardId = useId();
  const { address, balances, refreshBalances } = useBasisWallet();
  const { signTransaction } = useWallet();
  const { refreshLedgerCount } = useFeedStatus();
  const now = useNow(1000);

  const [asset, setAsset] = useState<AssetSymbol>(initialRequest.asset);
  const [side, setSide] = useState<SwapSide>(initialRequest.side);
  const [amountInput, setAmountInput] = useState<string>(String(initialRequest.amountUsd));
  const [highNotionalConfirmed, setHighNotionalConfirmed] = useState(false);

  const [quoteTick, setQuoteTick] = useState(0);
  const [quoteResult, setQuoteResult] = useState<QuoteResult | null>(null);
  const immediateQuoteRef = useRef(true);

  const [execPhase, setExecPhase] = useState<'idle' | 'signing' | 'executing'>('idle');
  const [execError, setExecError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<SwapReceipt | null>(null);
  const [sigCopied, setSigCopied] = useState(false);

  const parsedAmount = Number(amountInput);
  const amountValid =
    amountInput.trim() !== '' &&
    Number.isFinite(parsedAmount) &&
    parsedAmount >= MIN_SWAP_USD &&
    parsedAmount <= MAX_SWAP_USD;

  const requiresHighNotionalCheck = amountValid && parsedAmount >= HIGH_NOTIONAL_GUARD_USD;

  const updateOrderParam = useCallback((fn: () => void, immediate = false) => {
    immediateQuoteRef.current = immediate;
    fn();
    setHighNotionalConfirmed(false);
    setExecError(null);
  }, []);

  const quoteKey =
    open && !receipt && address && amountValid
      ? `${address}:${asset}:${side}:${parsedAmount}:${quoteTick}`
      : '';

  const quoteLoading = Boolean(quoteKey) && quoteResult?.key !== quoteKey;
  const activeQuote = quoteResult && quoteResult.key === quoteKey ? quoteResult : null;

  useEffect(() => {
    if (!quoteKey || !address || !amountValid) return;

    const controller = new AbortController();
    const delayMs = immediateQuoteRef.current ? 0 : QUOTE_DEBOUNCE_MS;
    immediateQuoteRef.current = false;

    const timer = window.setTimeout(() => {
      fetch('/api/swap/order', {
        method: 'POST',
        cache: 'no-store',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          asset,
          side,
          amountUsd: parsedAmount,
          taker: address,
        }),
      })
        .then(async (res) => {
          const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          if (!res.ok || !body) {
            const message =
              (body && typeof body.error === 'string' && body.error) ||
              `Quote request failed (HTTP ${res.status}).`;
            const code = body && typeof body.code === 'string' ? body.code : null;
            setQuoteResult({ key: quoteKey, kind: 'error', message, code, fetchedAt: Date.now() });
            refreshLedgerCount();
            return;
          }
          setQuoteResult({
            key: quoteKey,
            kind: 'ok',
            quote: body as unknown as SwapOrderQuote,
            fetchedAt: Date.now(),
          });
          refreshLedgerCount();
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          setQuoteResult({
            key: quoteKey,
            kind: 'error',
            message:
              err instanceof Error ? err.message : 'Could not reach BasisDesk swap quote proxy.',
            code: 'NETWORK',
            fetchedAt: Date.now(),
          });
        });
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [quoteKey, address, asset, side, parsedAmount, amountValid, refreshLedgerCount]);

  useEffect(() => {
    if (!sigCopied) return;
    const id = window.setTimeout(() => setSigCopied(false), 1600);
    return () => window.clearTimeout(id);
  }, [sigCopied]);

  const handleRefreshQuote = useCallback(() => {
    immediateQuoteRef.current = true;
    setExecError(null);
    setQuoteTick((n) => n + 1);
  }, []);

  const liveQuote = activeQuote?.kind === 'ok' ? activeQuote.quote : null;
  const quoteAgeSeconds =
    activeQuote && now > 0 ? Math.max(0, Math.floor((now - activeQuote.fetchedAt) / 1000)) : null;
  const quoteStale = quoteAgeSeconds !== null && quoteAgeSeconds >= QUOTE_STALE_WARN_SEC;

  const effectiveExecPrice = useMemo(() => {
    if (!liveQuote || liveQuote.inAmountDecimal <= 0 || liveQuote.outAmountDecimal <= 0) {
      return null;
    }
    return liveQuote.side === 'buy'
      ? liveQuote.inAmountDecimal / liveQuote.outAmountDecimal
      : liveQuote.outAmountDecimal / liveQuote.inAmountDecimal;
  }, [liveQuote]);

  const inputTokenLabel = side === 'buy' ? 'USDC' : asset;
  const outputTokenLabel = side === 'buy' ? asset : 'USDC';

  const walletUsdc = balances?.usdcBalance ?? null;
  const walletSol = balances?.solBalance ?? null;
  const walletAssetToken = balances?.tokens[asset] ?? null;

  const hasSignableTx = Boolean(liveQuote?.transaction && !liveQuote.errorMessage);
  const canSign =
    Boolean(signTransaction) &&
    Boolean(address) &&
    amountValid &&
    !quoteLoading &&
    hasSignableTx &&
    (!requiresHighNotionalCheck || highNotionalConfirmed) &&
    execPhase === 'idle';

  const handleSignAndExecute = async () => {
    if (!canSign || !liveQuote?.transaction || !signTransaction) return;

    setExecError(null);
    setExecPhase('signing');
    onBusyChange(true);

    try {
      const txBytes = base64ToBytes(liveQuote.transaction);
      const versionedTx = VersionedTransaction.deserialize(txBytes);
      const signedTx = await signTransaction(versionedTx);
      const signedTransaction = bytesToBase64(signedTx.serialize());

      setExecPhase('executing');
      const res = await fetch('/api/swap/execute', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          signedTransaction,
          requestId: liveQuote.requestId,
        }),
      });

      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      refreshLedgerCount();

      if (!res.ok || !body) {
        const message =
          (body && typeof body.error === 'string' && body.error) ||
          `Swap execution failed (HTTP ${res.status}).`;
        setExecError(message);
        return;
      }

      const execution = body as unknown as SwapExecuteResponse;
      const isFailed =
        execution.status.toLowerCase() === 'failed' ||
        (Boolean(execution.error) && !execution.signature);

      if (isFailed && !execution.signature) {
        setExecError(execution.error ?? `Jupiter reported status: ${execution.status}.`);
        return;
      }

      setReceipt({
        asset,
        side,
        amountUsd: parsedAmount,
        quote: liveQuote,
        execution,
        completedAt: Date.now(),
      });
      // Immediately bypass the 15s RPC cache so TopNav & Matrix balances reflect the swap.
      refreshBalances(true);
    } catch (err: unknown) {
      setExecError(describeExecutionError(err));
    } finally {
      setExecPhase('idle');
      onBusyChange(false);
    }
  };

  const handleCopySignature = async (sig: string) => {
    try {
      await navigator.clipboard.writeText(sig);
      setSigCopied(true);
    } catch {
      setSigCopied(false);
    }
  };

  const handleResetToNewSwap = () => {
    setReceipt(null);
    setExecError(null);
    setHighNotionalConfirmed(false);
    immediateQuoteRef.current = true;
    setQuoteTick((n) => n + 1);
  };

  const cfg = ASSET_REGISTRY[asset];
  const isBusy = execPhase !== 'idle';

  /* ------------------------------------------------ Post-swap receipt view */
  if (receipt) {
    const exec = receipt.execution;
    const isSuccess = exec.status.toLowerCase() !== 'failed' && !exec.error;
    const inSym: AssetSymbol | 'USDC' = receipt.side === 'buy' ? 'USDC' : receipt.asset;
    const outSym: AssetSymbol | 'USDC' = receipt.side === 'buy' ? receipt.asset : 'USDC';

    const executedInUi =
      atomicToUi(exec.inputAmountResult, tokenDecimals(inSym)) ?? receipt.quote.inAmountDecimal;
    const executedOutUi =
      atomicToUi(exec.outputAmountResult, tokenDecimals(outSym)) ?? receipt.quote.outAmountDecimal;

    const blotterSizeUsd = Math.min(
      1_000_000,
      Math.max(100, Math.round(receipt.amountUsd * 100) / 100),
    );
    const blotterPairHref = `/blotter?asset=${receipt.asset}&size=${blotterSizeUsd}&leverage=2`;

    return (
      <>
        <header className="flex items-start justify-between gap-4 border-b border-white/[0.07] px-5 pb-4 pt-5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="bd-eyebrow">Solana Mainnet Receipt</span>
              <span className={`bd-pill ${isSuccess ? 'tone-viable' : 'tone-squeeze'}`}>
                <span className="bd-dot" aria-hidden="true" />
                {exec.status}
              </span>
            </div>
            <h1 id={titleId} className="mt-2 text-[17px] font-semibold tracking-tight text-ink">
              {isSuccess ? 'Spot Swap Executed on Mainnet' : 'Spot Swap Reported Error'}
            </h1>
          </div>
          <button
            type="button"
            className="bd-btn bd-btn-icon shrink-0"
            onClick={onClose}
            aria-label="Close swap receipt"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-5">
          {/* Status summary box */}
          <div
            className={`rounded-[12px] border px-4 py-4 ${
              isSuccess
                ? 'border-[rgba(16,185,129,0.28)] bg-[rgba(16,185,129,0.06)]'
                : 'border-[rgba(244,63,94,0.3)] bg-[rgba(244,63,94,0.07)]'
            }`}
          >
            <div className="flex items-start gap-3">
              {isSuccess ? (
                <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-emerald-400" aria-hidden="true" />
              ) : (
                <AlertCircle size={18} className="mt-0.5 shrink-0 text-rose-400" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-2 font-mono text-[15px] font-semibold tabular-nums text-ink">
                  <span>
                    {formatTokenAmount(executedInUi, inSym)} {inSym}
                  </span>
                  <ArrowRight size={14} className="text-ink-3" aria-hidden="true" />
                  <span className={isSuccess ? 'text-pos' : 'text-ink'}>
                    {formatTokenAmount(executedOutUi, outSym)} {outSym}
                  </span>
                </div>
                <p className="mt-1 font-mono text-[11.5px] tabular-nums text-ink-3">
                  Router {receipt.quote.router ?? 'Jupiter V2'}
                  {exec.slot !== null ? ` · Slot #${exec.slot.toLocaleString('en-US')}` : ''}
                  {receipt.quote.costBps !== null ? ` · ${formatBps(receipt.quote.costBps)}` : ''}
                </p>
                {exec.error ? (
                  <p className="mt-2 text-[12px] text-rose-200">{exec.error}</p>
                ) : null}
              </div>
            </div>
          </div>

          {/* Signature + Solscan */}
          {exec.signature ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-white/[0.08] bg-[#090c12] px-3.5 py-2.5">
              <div className="min-w-0">
                <div className="text-[10px] font-medium uppercase tracking-[0.07em] text-ink-3">
                  Transaction Signature
                </div>
                <div className="mt-0.5 truncate font-mono text-[12px] text-ink" title={exec.signature}>
                  {shortAddress(exec.signature, 10, 10)}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="bd-btn h-7 px-2.5 text-[11.5px]"
                  onClick={() => void handleCopySignature(exec.signature!)}
                >
                  {sigCopied ? (
                    <Check size={12} className="text-pos" aria-hidden="true" />
                  ) : (
                    <Copy size={12} aria-hidden="true" />
                  )}
                  <span aria-live="polite">{sigCopied ? 'Copied' : 'Copy'}</span>
                </button>
                {exec.solscanUrl ? (
                  <a
                    href={exec.solscanUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="bd-btn h-7 border-[rgba(56,189,248,0.32)] bg-[rgba(56,189,248,0.08)] px-2.5 text-[11.5px] text-[#e8f7ff] hover:border-[rgba(56,189,248,0.52)]"
                  >
                    <span>View on Solscan</span>
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* 1-Click Paper Perp Pairing Callout */}
          <div className="rounded-[12px] border border-[rgba(56,189,248,0.24)] bg-[rgba(56,189,248,0.05)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="bd-eyebrow text-accent">Complete Delta-Neutral Carry</span>
              <span className="bd-pill tone-accent">Perp Leg: Paper Traded</span>
            </div>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-2">
              Pair your Solana {receipt.asset} spot leg with a paper short perp in the BasisDesk
              Blotter (2x isolated leverage, zero exchange keys).
              {receipt.amountUsd < 100
                ? ' Paper Blotter opens at its $100 minimum notional.'
                : ''}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Link
                href={blotterPairHref}
                onClick={onClose}
                className="bd-btn bd-btn-primary"
              >
                <span>Pair with Short Perp in Paper Blotter →</span>
              </Link>
            </div>
          </div>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] px-5 py-3.5">
          <span className="text-[11.5px] text-ink-3">
            Wallet balances refreshed automatically via server RPC proxy.
          </span>
          <div className="flex items-center gap-2">
            <button type="button" className="bd-btn" onClick={handleResetToNewSwap}>
              New Swap
            </button>
            <button type="button" className="bd-btn bd-btn-primary" onClick={onClose}>
              Done
            </button>
          </div>
        </footer>
      </>
    );
  }

  /* ----------------------------------------------- Quote & Sign form view */
  const impact = formatPriceImpact(liveQuote?.priceImpactPct ?? null);

  return (
    <>
      <header className="flex items-start justify-between gap-4 border-b border-white/[0.07] px-5 pb-4 pt-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="bd-eyebrow">Jupiter Swap V2</span>
            <span className="bd-pill tone-friction">
              <span className="bd-dot" aria-hidden="true" />
              Mainnet Spot Leg
            </span>
            <span className="bd-pill tone-accent">Perp Leg: Paper</span>
          </div>
          <h1 id={titleId} className="mt-2 text-[17px] font-semibold tracking-tight text-ink">
            Non-Custodial Solana Spot Swap
          </h1>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-3">
            Mainnet only for the spot leg, small $25 default size, live quote before signing, never
            holds a key. Perp leg stays on paper — no exchange keys and no custody.
          </p>
        </div>
        <button
          type="button"
          className="bd-btn bd-btn-icon shrink-0"
          onClick={onClose}
          disabled={isBusy}
          aria-label="Close spot swap modal"
        >
          <X size={15} aria-hidden="true" />
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-5">
        {/* Side toggle */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="bd-seg" role="group" aria-label="Swap direction">
            <button
              type="button"
              aria-pressed={side === 'buy'}
              disabled={isBusy}
              onClick={() => updateOrderParam(() => setSide('buy'), true)}
            >
              Buy Spot (USDC → {asset})
            </button>
            <button
              type="button"
              aria-pressed={side === 'sell'}
              disabled={isBusy}
              onClick={() => updateOrderParam(() => setSide('sell'), true)}
            >
              Sell Spot ({asset} → USDC)
            </button>
          </div>

          {address ? (
            <span className="font-mono text-[11px] text-ink-3" title={address}>
              Taker {shortAddress(address)}
            </span>
          ) : null}
        </div>

        {/* Asset picker */}
        <div>
          <div className="bd-eyebrow mb-2">Asset</div>
          <div className="grid grid-cols-4 gap-2" role="group" aria-label="Select spot asset">
            {ASSETS.map((sym) => {
              const selected = sym === asset;
              const held = balances?.tokens[sym]?.amount ?? null;
              return (
                <button
                  key={sym}
                  type="button"
                  aria-pressed={selected}
                  disabled={isBusy}
                  onClick={() => updateOrderParam(() => setAsset(sym), true)}
                  className={`rounded-[10px] border px-3 py-2 text-left transition-colors duration-150 ${
                    selected
                      ? 'border-[rgba(56,189,248,0.44)] bg-[rgba(56,189,248,0.09)] text-ink'
                      : 'border-white/[0.07] bg-white/[0.02] text-ink-2 hover:border-white/[0.14] hover:bg-white/[0.04]'
                  }`}
                >
                  <div className="font-mono text-[13px] font-semibold text-ink">{sym}</div>
                  <div className="mt-0.5 truncate font-mono text-[10.5px] tabular-nums text-ink-3">
                    {held !== null ? `${formatTokenAmount(held, sym)}` : ASSET_REGISTRY[sym].name}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Amount presets + custom USD input */}
        <div>
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <label htmlFor={amountInputId} className="bd-eyebrow">
              Order Size (USD)
            </label>
            <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-ink-3">
              {side === 'buy' ? (
                <span>
                  Wallet USDC:{' '}
                  <strong className="font-medium text-ink-2">
                    {walletUsdc !== null ? formatTokenAmount(walletUsdc, 'USDC') : EM_DASH}
                  </strong>
                </span>
              ) : (
                <>
                  <span>
                    Wallet {asset}:{' '}
                    <strong className="font-medium text-ink-2">
                      {walletAssetToken?.amount !== null && walletAssetToken?.amount !== undefined
                        ? formatTokenAmount(walletAssetToken.amount, asset)
                        : EM_DASH}
                    </strong>
                    {walletAssetToken?.usdValue !== null && walletAssetToken?.usdValue !== undefined
                      ? ` (${formatUsd(walletAssetToken.usdValue)})`
                      : ''}
                  </span>
                  {walletAssetToken?.usdValue !== null &&
                  walletAssetToken?.usdValue !== undefined &&
                  walletAssetToken.usdValue >= MIN_SWAP_USD ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        const half = Math.min(
                          MAX_SWAP_USD,
                          Math.max(MIN_SWAP_USD, Math.floor(walletAssetToken.usdValue! * 50) / 100),
                        );
                        updateOrderParam(() => setAmountInput(String(half)), true);
                      }}
                      className="rounded border border-white/[0.09] bg-white/[0.03] px-1.5 py-px text-[10px] text-accent hover:border-[rgba(56,189,248,0.4)]"
                    >
                      50%
                    </button>
                  ) : null}
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="bd-seg" role="group" aria-label="USD size presets">
              {SIZE_PRESETS_USD.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  disabled={isBusy}
                  aria-pressed={amountValid && parsedAmount === preset}
                  onClick={() => updateOrderParam(() => setAmountInput(String(preset)), true)}
                  className="font-mono tabular-nums"
                >
                  ${preset.toLocaleString('en-US')}
                </button>
              ))}
            </div>

            <div className="relative min-w-[124px] flex-1">
              <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 font-mono text-xs text-ink-3">
                $
              </span>
              <input
                id={amountInputId}
                type="number"
                inputMode="decimal"
                min={MIN_SWAP_USD}
                max={MAX_SWAP_USD}
                step="any"
                disabled={isBusy}
                value={amountInput}
                onChange={(e) => updateOrderParam(() => setAmountInput(e.target.value), false)}
                aria-invalid={!amountValid || undefined}
                placeholder="25"
                className="bd-input w-full pl-6 font-mono tabular-nums"
              />
            </div>
          </div>

          {!amountValid ? (
            <p className="mt-1.5 text-[11.5px] text-neg">
              Enter an order size between ${MIN_SWAP_USD} and ${MAX_SWAP_USD.toLocaleString('en-US')}.
            </p>
          ) : null}
        </div>

        {/* Live Quote Review Box */}
        <section
          aria-label="Live Jupiter Swap V2 quote review"
          className="overflow-hidden rounded-[12px] border border-white/[0.08] bg-[#090c12]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] px-4 py-2.5">
            <span className="bd-eyebrow">
              Live Quote Before Signing · {inputTokenLabel} → {outputTokenLabel}
            </span>
            <div className="flex items-center gap-2">
              {quoteAgeSeconds !== null && !quoteLoading ? (
                <span
                  className={`font-mono text-[10.5px] tabular-nums ${
                    quoteStale ? 'text-amber-300' : 'text-ink-3'
                  }`}
                >
                  {formatAgeSeconds(quoteAgeSeconds)} ago
                </span>
              ) : null}
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded border border-white/[0.08] bg-white/[0.025] px-2 py-0.5 text-[11px] font-medium text-ink-2 transition-colors hover:border-white/[0.16] hover:text-ink disabled:opacity-50"
                onClick={handleRefreshQuote}
                disabled={quoteLoading || !amountValid || isBusy}
              >
                <RefreshCw size={11} className={quoteLoading ? 'bd-spin' : ''} aria-hidden="true" />
                Refresh
              </button>
            </div>
          </div>

          {quoteLoading ? (
            <div className="space-y-3 p-4" aria-busy="true">
              <div className="bd-skeleton h-12 w-full" />
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="bd-skeleton h-11" />
                <div className="bd-skeleton h-11" />
                <div className="bd-skeleton h-11" />
                <div className="bd-skeleton h-11" />
              </div>
              <span className="sr-only">Fetching live Jupiter Swap V2 quote…</span>
            </div>
          ) : activeQuote?.kind === 'error' ? (
            <div className="flex items-start gap-2.5 p-4 text-[12.5px] text-rose-200" role="alert">
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-rose-400" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">Could not fetch live Jupiter quote</p>
                <p className="mt-0.5 text-[12px] text-ink-2">{activeQuote.message}</p>
                <button
                  type="button"
                  className="bd-btn mt-2.5 h-7 px-2.5 text-[11.5px]"
                  onClick={handleRefreshQuote}
                >
                  Retry Quote
                </button>
              </div>
            </div>
          ) : liveQuote ? (
            <>
              {/* Input -> Output Hero Row */}
              <div className="flex flex-col gap-2 border-b border-white/[0.06] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="text-[10px] font-medium uppercase tracking-[0.07em] text-ink-3">
                    You Pay ({inputTokenLabel})
                  </div>
                  <div className="mt-0.5 font-mono text-[16px] font-semibold tabular-nums text-ink">
                    {formatTokenAmount(liveQuote.inAmountDecimal, inputTokenLabel)} {inputTokenLabel}
                  </div>
                </div>

                <span
                  aria-hidden="true"
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-white/[0.08] bg-white/[0.03] text-ink-3"
                >
                  <ArrowRight size={12} className="hidden sm:block" />
                  <ArrowDown size={12} className="sm:hidden" />
                </span>

                <div className="min-w-0 sm:text-right">
                  <div className="text-[10px] font-medium uppercase tracking-[0.07em] text-ink-3">
                    Estimated Output ({outputTokenLabel})
                  </div>
                  <div className="mt-0.5 font-mono text-[16px] font-semibold tabular-nums text-pos">
                    {formatTokenAmount(liveQuote.outAmountDecimal, outputTokenLabel)} {outputTokenLabel}
                  </div>
                </div>
              </div>

              {/* Execution Telemetry Grid */}
              <dl className="grid grid-cols-2 gap-px bg-white/[0.06] sm:grid-cols-4">
                <QuoteCell
                  label="CoinGecko Mid"
                  value={formatPrice(liveQuote.midPrice)}
                  sub={`Solana ${cfg.symbol} mid`}
                />
                <QuoteCell
                  label="Effective Exec"
                  value={formatPrice(effectiveExecPrice)}
                  sub={
                    liveQuote.costBps !== null
                      ? `Cost ${formatBps(liveQuote.costBps, { signed: true })}`
                      : 'vs live mid'
                  }
                  tone={
                    liveQuote.costBps !== null && liveQuote.costBps > 25
                      ? 'text-amber-300'
                      : 'text-ink'
                  }
                />
                <QuoteCell
                  label="Platform Fee"
                  value={liveQuote.feeBps !== null ? `${liveQuote.feeBps} bps` : '0 bps'}
                  sub="included inside quote"
                />
                <QuoteCell
                  label="Impact · Router"
                  value={impact.text}
                  tone={impact.tone}
                  sub={liveQuote.router ?? 'Jupiter V2'}
                />
              </dl>

              {/* Honest insufficient-balance / missing transaction warning */}
              {liveQuote.errorMessage || !liveQuote.transaction ? (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 border-t border-[rgba(245,158,11,0.3)] bg-[rgba(245,158,11,0.08)] px-4 py-3 text-[12px] text-amber-200"
                >
                  <ShieldAlert size={15} className="mt-0.5 shrink-0 text-amber-400" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="font-medium">
                      Transaction not executable for connected wallet
                      {liveQuote.errorCode !== null ? ` (code ${liveQuote.errorCode})` : ''}
                    </p>
                    <p className="mt-0.5 text-amber-100/85">
                      {liveQuote.errorMessage ??
                        'Jupiter V2 returned a quote without an unsigned transaction — check that your wallet holds sufficient input tokens and SOL for fees.'}
                    </p>
                  </div>
                </div>
              ) : null}

              {!signTransaction ? (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 border-t border-[rgba(245,158,11,0.3)] bg-[rgba(245,158,11,0.08)] px-4 py-2.5 text-[12px] text-amber-200"
                >
                  <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-400" aria-hidden="true" />
                  <span>Connected wallet adapter does not expose transaction signing.</span>
                </div>
              ) : null}

              {walletSol !== null && walletSol < 0.002 && hasSignableTx ? (
                <div className="flex items-start gap-2 border-t border-white/[0.06] px-4 py-2 text-[11px] text-amber-300/90">
                  <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span>
                    Low native SOL ({formatTokenAmount(walletSol, 'SOL')} SOL) — Solana mainnet
                    network fees require a small SOL balance.
                  </span>
                </div>
              ) : null}
            </>
          ) : (
            <div className="p-4 text-[12.5px] text-ink-3">
              Enter a valid USD amount to request a live Jupiter Swap V2 mainnet quote.
            </div>
          )}
        </section>

        {/* High-Notional Mainnet Confirmation Guard (>= $500) */}
        {requiresHighNotionalCheck ? (
          <label
            htmlFor={confirmGuardId}
            className="flex cursor-pointer items-start gap-3 rounded-[10px] border border-[rgba(245,158,11,0.34)] bg-[rgba(245,158,11,0.08)] px-3.5 py-3 text-[12.5px] text-amber-100"
          >
            <input
              id={confirmGuardId}
              type="checkbox"
              checked={highNotionalConfirmed}
              disabled={isBusy}
              onChange={(e) => setHighNotionalConfirmed(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-amber-400"
            />
            <span className="leading-snug">
              <strong className="font-semibold text-amber-200">
                High-notional mainnet confirmation ({formatUsd(parsedAmount)}):
              </strong>{' '}
              I understand this executes a real Solana Mainnet spot swap signed by my wallet and
              that the short perp leg remains paper-traded in BasisDesk.
            </span>
          </label>
        ) : null}

        {/* Execution error banner */}
        {execError ? (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-[10px] border border-[rgba(244,63,94,0.3)] bg-[rgba(244,63,94,0.08)] px-3.5 py-3 text-[12.5px] text-rose-200"
          >
            <AlertCircle size={15} className="mt-0.5 shrink-0 text-rose-400" aria-hidden="true" />
            <span>{execError}</span>
          </div>
        ) : null}
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] px-5 py-3.5">
        <span className="inline-flex items-center gap-1.5 text-[11px] text-ink-3">
          <ShieldCheck size={13} className="text-emerald-400" aria-hidden="true" />
          Signed locally in your wallet · zero key custody
        </span>
        <div className="flex items-center gap-2">
          <button type="button" className="bd-btn" onClick={onClose} disabled={isBusy}>
            Cancel
          </button>
          <button
            type="button"
            className="bd-btn bd-btn-primary"
            onClick={() => void handleSignAndExecute()}
            disabled={!canSign}
          >
            {execPhase === 'signing' ? (
              <>
                <Loader2 size={14} className="bd-spin" aria-hidden="true" />
                Approve in Wallet…
              </>
            ) : execPhase === 'executing' ? (
              <>
                <Loader2 size={14} className="bd-spin" aria-hidden="true" />
                Submitting to Mainnet…
              </>
            ) : (
              `Sign & Execute ${side === 'buy' ? `Buy ${asset}` : `Sell ${asset}`}`
            )}
          </button>
        </div>
      </footer>
    </>
  );
}

function QuoteCell({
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
    <div className="bg-[#090c12] px-3.5 py-2.5">
      <dt className="text-[10px] font-medium uppercase tracking-[0.07em] text-ink-3">{label}</dt>
      <dd className={`mt-1 truncate font-mono text-[13px] font-semibold tabular-nums ${tone ?? 'text-ink'}`}>
        {value}
      </dd>
      {sub ? <div className="mt-0.5 truncate text-[10px] text-ink-3">{sub}</div> : null}
    </div>
  );
}
