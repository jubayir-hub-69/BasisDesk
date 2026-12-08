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
  if (pct === null || !Number.isFinite(pct)) return { text: EM_DASH, tone: 'text-[#9aa7b6]' };
  const abs = Math.abs(pct);
  const formatted = `${pct > 0 ? '+' : ''}${pct.toFixed(abs < 0.1 ? 3 : 2)}%`;
  if (abs >= 0.35) return { text: formatted, tone: 'text-[#fbbf24]' };
  return { text: formatted, tone: 'text-[#e8edf3]' };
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
 * - Post-swap Solscan receipt + 1-click Paper Trading short perp pairing.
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
      maxWidth="600px"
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
  const walletAssetToken =
    balances && asset in balances.tokens
      ? balances.tokens[asset as keyof typeof balances.tokens]
      : null;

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
        <header className="flex items-start justify-between gap-4 border-b border-[#1f2733] px-6 pb-4 pt-5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12px] font-semibold tracking-[0.08em] uppercase text-[#3ea6ff]">
                Solana mainnet receipt
              </span>
              <span
                className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${
                  isSuccess
                    ? 'bg-[#0f2a22] text-[#34d399]'
                    : 'bg-[#241d0c] text-[#fcd679]'
                }`}
              >
                {exec.status}
              </span>
            </div>
            <h1 id={titleId} className="mt-2 text-[20px] font-bold tracking-[-0.015em] text-[#e8edf3]">
              {isSuccess ? 'Spot swap executed on mainnet' : 'Spot swap reported error'}
            </h1>
          </div>
          <button
            type="button"
            className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-[10px] border border-[#2a3647] bg-transparent text-[#9aa7b6] transition-colors duration-150 hover:border-[#3ea6ff] hover:text-[#e8edf3] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff]"
            onClick={onClose}
            aria-label="Close swap receipt"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {/* Status summary box */}
          <div
            className={`rounded-[14px] border px-4 py-4 ${
              isSuccess
                ? 'border-[#1f2733] bg-[#0f2a22]'
                : 'border-[#1f2733] bg-[#241d0c]'
            }`}
          >
            <div className="flex items-start gap-3">
              {isSuccess ? (
                <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-[#34d399]" aria-hidden="true" />
              ) : (
                <AlertCircle size={18} className="mt-0.5 shrink-0 text-[#fbbf24]" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-2 text-[16px] font-bold tabular-nums text-[#e8edf3]">
                  <span>
                    {formatTokenAmount(executedInUi, inSym)} {inSym}
                  </span>
                  <ArrowRight size={14} className="text-[#9aa7b6]" aria-hidden="true" />
                  <span className={isSuccess ? 'text-[#34d399]' : 'text-[#fcd679]'}>
                    {formatTokenAmount(executedOutUi, outSym)} {outSym}
                  </span>
                </div>
                <p className="mt-1 text-[13px] tabular-nums text-[#9aa7b6]">
                  Router {receipt.quote.router ?? 'Jupiter V2'}
                  {exec.slot !== null ? ` · Slot #${exec.slot.toLocaleString('en-US')}` : ''}
                  {receipt.quote.costBps !== null ? ` · ${formatBps(receipt.quote.costBps)}` : ''}
                </p>
                {exec.error ? (
                  <p className="mt-2 text-[13px] text-[#fcd679]">{exec.error}</p>
                ) : null}
              </div>
            </div>
          </div>

          {/* Signature + Solscan */}
          {exec.signature ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[#1f2733] bg-[#0b0f14] px-4 py-3.5">
              <div className="min-w-0">
                <div className="text-[12px] font-medium text-[#9aa7b6]">Transaction signature</div>
                <div className="mt-0.5 truncate text-[14px] font-semibold tabular-nums text-[#e8edf3]" title={exec.signature}>
                  {shortAddress(exec.signature, 10, 10)}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-[10px] border border-[#2a3647] bg-transparent px-3.5 text-[14px] font-semibold text-[#e8edf3] transition-colors duration-150 hover:border-[#3ea6ff] hover:bg-[#1b2a3d] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff]"
                  onClick={() => void handleCopySignature(exec.signature!)}
                >
                  {sigCopied ? (
                    <Check size={14} className="text-[#34d399]" aria-hidden="true" />
                  ) : (
                    <Copy size={14} className="text-[#9aa7b6]" aria-hidden="true" />
                  )}
                  <span aria-live="polite">{sigCopied ? 'Copied' : 'Copy'}</span>
                </button>
                {exec.solscanUrl ? (
                  <a
                    href={exec.solscanUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-[10px] border border-[#3ea6ff] bg-[#1b2a3d] px-4 text-[14px] font-semibold text-[#e8edf3] transition-colors duration-150 hover:bg-[#3ea6ff] hover:text-[#06121f] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff]"
                  >
                    <span>View on Solscan</span>
                    <ExternalLink size={14} aria-hidden="true" />
                  </a>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* 1-Click Paper Perp Pairing Callout */}
          <div className="rounded-[14px] border border-[#1f2733] bg-[#0b0f14] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12px] font-semibold tracking-[0.08em] uppercase text-[#3ea6ff]">
                Complete delta-neutral carry
              </span>
              <span className="inline-flex items-center rounded-full bg-[#1b2a3d] px-2.5 py-0.5 text-[12px] font-semibold text-[#3ea6ff]">
                Perp leg: paper traded
              </span>
            </div>
            <p className="mt-2 text-[14px] leading-relaxed text-[#9aa7b6]">
              Pair your Solana {receipt.asset} spot leg with a paper short perp in Paper Trading
              (2x isolated leverage, zero exchange keys).
              {receipt.amountUsd < 100
                ? ' Paper Trading opens at its $100 minimum notional.'
                : ''}
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2.5">
              <Link
                href={blotterPairHref}
                onClick={onClose}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[10px] border border-[#3ea6ff] bg-[#3ea6ff] px-5 text-[15px] font-semibold text-[#06121f] transition-opacity duration-150 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff]"
              >
                <span>Pair with short perp in Paper Trading</span>
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
            </div>
          </div>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[#1f2733] px-6 py-4">
          <span className="text-[13px] text-[#9aa7b6]">
            Wallet balances refreshed via server RPC proxy.
          </span>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-center rounded-[10px] border border-[#2a3647] bg-transparent px-4 text-[15px] font-semibold text-[#e8edf3] transition-colors duration-150 hover:border-[#3ea6ff] hover:bg-[#1b2a3d] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff]"
              onClick={handleResetToNewSwap}
            >
              New swap
            </button>
            <button
              type="button"
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-center rounded-[10px] border border-[#3ea6ff] bg-[#3ea6ff] px-5 text-[15px] font-semibold text-[#06121f] transition-opacity duration-150 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff]"
              onClick={onClose}
            >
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
      <header className="flex items-start justify-between gap-4 border-b border-[#1f2733] px-6 pb-4 pt-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] font-semibold tracking-[0.08em] uppercase text-[#3ea6ff]">
              Jupiter Swap V2
            </span>
            <span className="inline-flex items-center rounded-full bg-[#241d0c] px-2.5 py-0.5 text-[12px] font-semibold text-[#fcd679]">
              Mainnet spot leg
            </span>
            <span className="inline-flex items-center rounded-full bg-[#1b2a3d] px-2.5 py-0.5 text-[12px] font-semibold text-[#3ea6ff]">
              Perp leg: paper
            </span>
          </div>
          <h1 id={titleId} className="mt-2 text-[20px] font-bold tracking-[-0.015em] text-[#e8edf3]">
            Non-custodial Solana spot swap
          </h1>
          <p className="mt-1 text-[13px] leading-relaxed text-[#9aa7b6]">
            Mainnet only for the spot leg, small $25 default size, live quote before signing, never
            holds a key. Perp leg stays on paper — no exchange keys and no custody.
          </p>
        </div>
        <button
          type="button"
          className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-[10px] border border-[#2a3647] bg-transparent text-[#9aa7b6] transition-colors duration-150 hover:border-[#3ea6ff] hover:text-[#e8edf3] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff] disabled:cursor-not-allowed disabled:opacity-50"
          onClick={onClose}
          disabled={isBusy}
          aria-label="Close spot swap modal"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
        {/* Side toggle */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            className="flex flex-wrap gap-1 rounded-[10px] border border-[#1f2733] bg-[#0b0f14] p-1"
            role="group"
            aria-label="Swap direction"
          >
            <button
              type="button"
              aria-pressed={side === 'buy'}
              disabled={isBusy}
              onClick={() => updateOrderParam(() => setSide('buy'), true)}
              className={`min-h-[44px] cursor-pointer rounded-[7px] px-3.5 text-[14px] font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff] disabled:cursor-not-allowed disabled:opacity-50 ${
                side === 'buy'
                  ? 'bg-[#1b2a3d] text-white shadow-[inset_0_0_0_1px_#3ea6ff]'
                  : 'bg-transparent text-[#9aa7b6] hover:text-[#e8edf3]'
              }`}
            >
              Buy spot (USDC → {asset})
            </button>
            <button
              type="button"
              aria-pressed={side === 'sell'}
              disabled={isBusy}
              onClick={() => updateOrderParam(() => setSide('sell'), true)}
              className={`min-h-[44px] cursor-pointer rounded-[7px] px-3.5 text-[14px] font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff] disabled:cursor-not-allowed disabled:opacity-50 ${
                side === 'sell'
                  ? 'bg-[#1b2a3d] text-white shadow-[inset_0_0_0_1px_#3ea6ff]'
                  : 'bg-transparent text-[#9aa7b6] hover:text-[#e8edf3]'
              }`}
            >
              Sell spot ({asset} → USDC)
            </button>
          </div>

          {address ? (
            <span className="text-[13px] tabular-nums text-[#9aa7b6]" title={address}>
              Wallet {shortAddress(address)}
            </span>
          ) : null}
        </div>

        {/* Asset picker */}
        <div>
          <div className="mb-2 text-[13px] font-medium text-[#9aa7b6]">Asset</div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-label="Select spot asset">
            {ASSETS.map((sym) => {
              const selected = sym === asset;
              const held =
                balances && sym in balances.tokens
                  ? (balances.tokens[sym as keyof typeof balances.tokens]?.amount ?? null)
                  : null;
              return (
                <button
                  key={sym}
                  type="button"
                  aria-pressed={selected}
                  disabled={isBusy}
                  onClick={() => updateOrderParam(() => setAsset(sym), true)}
                  className={`min-h-[56px] cursor-pointer rounded-[10px] border px-3.5 py-2 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff] disabled:cursor-not-allowed disabled:opacity-50 ${
                    selected
                      ? 'border-[#3ea6ff] bg-[#1b2a3d] text-white'
                      : 'border-[#1f2733] bg-[#0b0f14] text-[#9aa7b6] hover:border-[#2a3647] hover:text-[#e8edf3]'
                  }`}
                >
                  <div className="text-[15px] font-bold text-[#e8edf3]">{sym}</div>
                  <div className="mt-0.5 truncate text-[12px] tabular-nums text-[#9aa7b6]">
                    {held !== null ? formatTokenAmount(held, sym) : ASSET_REGISTRY[sym].name}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Amount presets + custom USD input */}
        <div>
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <label htmlFor={amountInputId} className="text-[13px] font-medium text-[#9aa7b6]">
              Order size (USD)
            </label>
            <div className="flex items-center gap-2 text-[13px] tabular-nums text-[#9aa7b6]">
              {side === 'buy' ? (
                <span>
                  Wallet USDC:{' '}
                  <strong className="font-semibold text-[#e8edf3]">
                    {walletUsdc !== null ? formatTokenAmount(walletUsdc, 'USDC') : EM_DASH}
                  </strong>
                </span>
              ) : (
                <>
                  <span>
                    Wallet {asset}:{' '}
                    <strong className="font-semibold text-[#e8edf3]">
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
                      className="inline-flex min-h-[44px] cursor-pointer items-center rounded-[10px] border border-[#2a3647] bg-[#0b0f14] px-3 text-[13px] font-semibold text-[#3ea6ff] hover:border-[#3ea6ff] hover:bg-[#1b2a3d] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff]"
                    >
                      50%
                    </button>
                  ) : null}
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div
              className="flex flex-wrap gap-1 rounded-[10px] border border-[#1f2733] bg-[#0b0f14] p-1"
              role="group"
              aria-label="USD size presets"
            >
              {SIZE_PRESETS_USD.map((preset) => {
                const active = amountValid && parsedAmount === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    disabled={isBusy}
                    aria-pressed={active}
                    onClick={() => updateOrderParam(() => setAmountInput(String(preset)), true)}
                    className={`min-h-[44px] cursor-pointer rounded-[7px] px-3 text-[14px] font-semibold tabular-nums transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff] disabled:cursor-not-allowed disabled:opacity-50 ${
                      active
                        ? 'bg-[#1b2a3d] text-white shadow-[inset_0_0_0_1px_#3ea6ff]'
                        : 'bg-transparent text-[#9aa7b6] hover:text-[#e8edf3]'
                    }`}
                  >
                    ${preset.toLocaleString('en-US')}
                  </button>
                );
              })}
              {initialRequest.matrixSizeUsd &&
              !SIZE_PRESETS_USD.includes(initialRequest.matrixSizeUsd) ? (
                <button
                  type="button"
                  disabled={isBusy}
                  aria-pressed={amountValid && parsedAmount === initialRequest.matrixSizeUsd}
                  onClick={() =>
                    updateOrderParam(
                      () => setAmountInput(String(initialRequest.matrixSizeUsd)),
                      true,
                    )
                  }
                  className={`min-h-[44px] cursor-pointer rounded-[7px] px-3 text-[13px] font-semibold tabular-nums transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff] disabled:cursor-not-allowed disabled:opacity-50 ${
                    amountValid && parsedAmount === initialRequest.matrixSizeUsd
                      ? 'bg-[#1b2a3d] text-white shadow-[inset_0_0_0_1px_#3ea6ff]'
                      : 'bg-transparent text-[#3ea6ff] hover:bg-[#1b2a3d]/50'
                  }`}
                  title="Fill selected Carry Matrix notional size (triggers >= $500 confirmation guard)"
                >
                  Sync matrix (${initialRequest.matrixSizeUsd.toLocaleString('en-US')})
                </button>
              ) : null}
            </div>

            <div className="relative min-w-[130px] flex-1">
              <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[14px] text-[#9aa7b6]">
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
                className={`min-h-[44px] w-full rounded-[10px] border bg-[#0b0f14] pl-7 pr-3.5 text-[15px] font-medium tabular-nums text-[#e8edf3] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff] ${
                  amountValid ? 'border-[#1f2733] hover:border-[#2a3647]' : 'border-[#fbbf24]'
                }`}
              />
            </div>
          </div>

          {!amountValid ? (
            <p className="mt-2 text-[13px] text-[#fcd679]">
              Enter an order size between ${MIN_SWAP_USD} and ${MAX_SWAP_USD.toLocaleString('en-US')}.
            </p>
          ) : null}
        </div>

        {/* Live Quote Review Box */}
        <section
          aria-label="Live Jupiter Swap V2 quote review"
          className="overflow-hidden rounded-[14px] border border-[#1f2733] bg-[#0b0f14]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1f2733] px-4 py-2.5">
            <span className="text-[13px] font-semibold text-[#9aa7b6]">
              Live quote before signing · {inputTokenLabel} → {outputTokenLabel}
            </span>
            <div className="flex items-center gap-2.5">
              {quoteAgeSeconds !== null && !quoteLoading ? (
                <span
                  className={`text-[12px] tabular-nums ${
                    quoteStale ? 'text-[#fbbf24]' : 'text-[#9aa7b6]'
                  }`}
                >
                  {formatAgeSeconds(quoteAgeSeconds)} ago
                </span>
              ) : null}
              <button
                type="button"
                className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-[10px] border border-[#2a3647] bg-transparent px-3 text-[13px] font-semibold text-[#e8edf3] transition-colors duration-150 hover:border-[#3ea6ff] hover:bg-[#1b2a3d] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff] disabled:cursor-not-allowed disabled:opacity-50"
                onClick={handleRefreshQuote}
                disabled={quoteLoading || !amountValid || isBusy}
              >
                <RefreshCw
                  size={13}
                  className={quoteLoading ? 'bd-spin text-[#3ea6ff]' : 'text-[#9aa7b6]'}
                  aria-hidden="true"
                />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          {quoteLoading ? (
            <div className="space-y-3 p-4" aria-busy="true">
              <div className="h-12 w-full rounded-[10px] bg-[#121821]" />
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="h-12 rounded-[10px] bg-[#121821]" />
                <div className="h-12 rounded-[10px] bg-[#121821]" />
                <div className="h-12 rounded-[10px] bg-[#121821]" />
                <div className="h-12 rounded-[10px] bg-[#121821]" />
              </div>
              <span className="sr-only">Fetching live Jupiter Swap V2 quote…</span>
            </div>
          ) : activeQuote?.kind === 'error' ? (
            <div className="flex items-start gap-3 bg-[#241d0c] p-4 text-[14px] text-[#fcd679]" role="alert">
              <AlertCircle size={17} className="mt-0.5 shrink-0 text-[#fbbf24]" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">Could not fetch live Jupiter quote</p>
                <p className="mt-1 text-[13px] text-[#fcd679]">{activeQuote.message}</p>
                <button
                  type="button"
                  className="mt-3 inline-flex min-h-[44px] cursor-pointer items-center justify-center rounded-[10px] border border-[#2a3647] bg-[#121821] px-4 text-[14px] font-semibold text-[#e8edf3] hover:border-[#3ea6ff] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff]"
                  onClick={handleRefreshQuote}
                >
                  Retry quote
                </button>
              </div>
            </div>
          ) : liveQuote ? (
            <>
              {/* Input -> Output Hero Row */}
              <div className="flex flex-col gap-2.5 border-b border-[#1f2733] px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="text-[12px] font-medium text-[#9aa7b6]">
                    You pay ({inputTokenLabel})
                  </div>
                  <div className="mt-0.5 text-[18px] font-bold tabular-nums text-[#e8edf3]">
                    {formatTokenAmount(liveQuote.inAmountDecimal, inputTokenLabel)} {inputTokenLabel}
                  </div>
                </div>

                <span
                  aria-hidden="true"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#1b2a3d] text-[#3ea6ff]"
                >
                  <ArrowRight size={14} className="hidden sm:block" />
                  <ArrowDown size={14} className="sm:hidden" />
                </span>

                <div className="min-w-0 sm:text-right">
                  <div className="text-[12px] font-medium text-[#9aa7b6]">
                    Estimated output ({outputTokenLabel})
                  </div>
                  <div className="mt-0.5 text-[18px] font-bold tabular-nums text-[#34d399]">
                    {formatTokenAmount(liveQuote.outAmountDecimal, outputTokenLabel)} {outputTokenLabel}
                  </div>
                </div>
              </div>

              {/* Execution Telemetry Grid */}
              <dl className="grid grid-cols-2 gap-px bg-[#1f2733] sm:grid-cols-4">
                <QuoteCell
                  label="CoinGecko mid"
                  value={formatPrice(liveQuote.midPrice)}
                  sub={`Solana ${cfg.symbol} mid`}
                />
                <QuoteCell
                  label="Effective exec"
                  value={formatPrice(effectiveExecPrice)}
                  sub={
                    liveQuote.costBps !== null
                      ? `Cost ${formatBps(liveQuote.costBps, { signed: true })}`
                      : 'vs live mid'
                  }
                  tone={
                    liveQuote.costBps !== null && liveQuote.costBps > 25
                      ? 'text-[#fbbf24]'
                      : 'text-[#e8edf3]'
                  }
                />
                <QuoteCell
                  label="Platform fee"
                  value={liveQuote.feeBps !== null ? `${liveQuote.feeBps} bps` : '0 bps'}
                  sub="included inside quote"
                />
                <QuoteCell
                  label="Impact · router"
                  value={impact.text}
                  tone={impact.tone}
                  sub={liveQuote.router ?? 'Jupiter V2'}
                />
              </dl>

              {/* Honest insufficient-balance / missing transaction warning */}
              {liveQuote.errorMessage || !liveQuote.transaction ? (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 border-t border-[#1f2733] bg-[#241d0c] px-4 py-3.5 text-[13px] text-[#fcd679]"
                >
                  <ShieldAlert size={16} className="mt-0.5 shrink-0 text-[#fbbf24]" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="font-semibold">
                      Transaction not executable for connected wallet
                      {liveQuote.errorCode !== null ? ` (code ${liveQuote.errorCode})` : ''}
                    </p>
                    <p className="mt-0.5 text-[#fcd679]">
                      {liveQuote.errorMessage ??
                        'Jupiter V2 returned a quote without an unsigned transaction — check that your wallet holds sufficient input tokens and SOL for fees.'}
                    </p>
                  </div>
                </div>
              ) : null}

              {!signTransaction ? (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 border-t border-[#1f2733] bg-[#241d0c] px-4 py-3 text-[13px] text-[#fcd679]"
                >
                  <AlertTriangle size={15} className="mt-0.5 shrink-0 text-[#fbbf24]" aria-hidden="true" />
                  <span>Connected wallet adapter does not expose transaction signing.</span>
                </div>
              ) : null}

              {walletSol !== null && walletSol < 0.002 && hasSignableTx ? (
                <div className="flex items-start gap-2 border-t border-[#1f2733] bg-[#241d0c] px-4 py-2.5 text-[13px] text-[#fcd679]">
                  <AlertTriangle size={14} className="mt-0.5 shrink-0 text-[#fbbf24]" aria-hidden="true" />
                  <span>
                    Low native SOL ({formatTokenAmount(walletSol, 'SOL')} SOL) — Solana mainnet
                    network fees require a small SOL balance.
                  </span>
                </div>
              ) : null}
            </>
          ) : (
            <div className="p-4 text-[14px] text-[#9aa7b6]">
              Enter a valid USD amount to request a live Jupiter Swap V2 mainnet quote.
            </div>
          )}
        </section>

        {/* High-Notional Mainnet Confirmation Guard (>= $500) */}
        {requiresHighNotionalCheck ? (
          <label
            htmlFor={confirmGuardId}
            className="flex cursor-pointer items-start gap-3 rounded-[10px] bg-[#241d0c] px-4 py-3.5 text-[14px] text-[#fcd679]"
          >
            <input
              id={confirmGuardId}
              type="checkbox"
              checked={highNotionalConfirmed}
              disabled={isBusy}
              onChange={(e) => setHighNotionalConfirmed(e.target.checked)}
              className="mt-1 h-4 w-4 shrink-0 accent-[#fbbf24]"
            />
            <span className="leading-snug">
              <strong className="font-semibold text-[#fbbf24]">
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
            className="flex items-start gap-2.5 rounded-[10px] bg-[#241d0c] px-4 py-3.5 text-[14px] text-[#fcd679]"
          >
            <AlertCircle size={16} className="mt-0.5 shrink-0 text-[#fbbf24]" aria-hidden="true" />
            <span>{execError}</span>
          </div>
        ) : null}
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[#1f2733] px-6 py-4">
        <span className="inline-flex items-center gap-1.5 text-[13px] text-[#9aa7b6]">
          <ShieldCheck size={15} className="shrink-0 text-[#34d399]" aria-hidden="true" />
          Signed locally in your wallet · zero key custody
        </span>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            className="inline-flex min-h-[44px] cursor-pointer items-center justify-center rounded-[10px] border border-[#2a3647] bg-transparent px-4 text-[15px] font-semibold text-[#e8edf3] transition-colors duration-150 hover:border-[#3ea6ff] hover:bg-[#1b2a3d] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff] disabled:cursor-not-allowed disabled:opacity-50"
            onClick={onClose}
            disabled={isBusy}
          >
            Cancel
          </button>
          <button
            type="button"
            className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-[#3ea6ff] bg-[#3ea6ff] px-5 text-[15px] font-semibold text-[#06121f] transition-opacity duration-150 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3ea6ff] disabled:cursor-not-allowed disabled:opacity-50"
            onClick={() => void handleSignAndExecute()}
            disabled={!canSign}
          >
            {execPhase === 'signing' ? (
              <>
                <Loader2 size={15} className="bd-spin" aria-hidden="true" />
                <span>Approve in wallet…</span>
              </>
            ) : execPhase === 'executing' ? (
              <>
                <Loader2 size={15} className="bd-spin" aria-hidden="true" />
                <span>Submitting to mainnet…</span>
              </>
            ) : (
              `Sign & execute ${side === 'buy' ? `buy ${asset}` : `sell ${asset}`}`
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
    <div className="bg-[#0b0f14] px-3.5 py-3">
      <dt className="text-[12px] font-medium text-[#9aa7b6]">{label}</dt>
      <dd className={`mt-1 truncate text-[14px] font-semibold tabular-nums ${tone ?? 'text-[#e8edf3]'}`}>
        {value}
      </dd>
      {sub ? <div className="mt-0.5 truncate text-[12px] text-[#9aa7b6]">{sub}</div> : null}
    </div>
  );
}
