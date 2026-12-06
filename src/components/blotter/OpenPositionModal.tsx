'use client';

import { AlertCircle, Loader2, ShieldAlert, Wallet, X } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { VerdictBadge } from '@/components/shell';
import { formatTokenAmount, shortAddress, useBasisWallet } from '@/components/wallet';
import { ASSET_REGISTRY } from '@/lib/assets';
import {
  BPS_PER_UNIT,
  computeCapitalRequiredUsd,
  computeShortLiquidationPriceRiseFraction,
  DEFAULT_PERP_SLIPPAGE,
  HYPERLIQUID_TAKER_FEE,
  resolveMaintenanceMarginRate,
} from '@/lib/math';
import type { EnrichedPaperPosition } from '@/lib/server/blotter-service';
import {
  ASSETS,
  STANDARD_LEVERAGES,
  STANDARD_SIZES_USD,
  type AssetSymbol,
  type LeverageTier,
  type MatrixSnapshotPayload,
  type QuoteSnapshotRow,
  type StandardSizeUsd,
} from '@/lib/types';
import {
  DASH,
  fmtBps,
  fmtPct,
  fmtPctFromFraction,
  fmtPrice,
  fmtUsd,
  fmtUtcMinute,
  isNum,
} from '@/components/asset/format';
import { ModalDialog } from './ModalDialog';

export interface OpenPositionModalProps {
  open: boolean;
  onClose: () => void;
  initialAsset?: AssetSymbol;
  initialSizeUsd?: number;
  initialLeverage?: number;
  onOpened: (position: EnrichedPaperPosition) => void;
}

const MIN_SIZE_USD = 100;
const MAX_SIZE_USD = 1_000_000;

function selectClosestBuyQuote(
  matrix: MatrixSnapshotPayload,
  asset: AssetSymbol,
  sizeUsd: number,
): { matchedSizeUsd: StandardSizeUsd; quote: QuoteSnapshotRow } | null {
  const assetQuotes = matrix.quotes[asset];
  if (!assetQuotes) return null;
  let best: { matchedSizeUsd: StandardSizeUsd; quote: QuoteSnapshotRow; distance: number } | null = null;
  for (const candidate of STANDARD_SIZES_USD) {
    const quote = assetQuotes[candidate]?.buy ?? null;
    if (!quote || !isNum(quote.costBps)) continue;
    const distance = Math.abs(candidate - sizeUsd);
    if (
      best === null ||
      distance < best.distance ||
      (distance === best.distance && candidate > best.matchedSizeUsd)
    ) {
      best = { matchedSizeUsd: candidate, quote, distance };
    }
  }
  return best ? { matchedSizeUsd: best.matchedSizeUsd, quote: best.quote } : null;
}

function closestLeveragePreset(leverage: number): LeverageTier {
  let best: LeverageTier = STANDARD_LEVERAGES[0];
  for (const tier of STANDARD_LEVERAGES) {
    if (Math.abs(tier - leverage) < Math.abs(best - leverage)) {
      best = tier;
    }
  }
  return best;
}

export function OpenPositionModal({
  open,
  onClose,
  initialAsset = 'SOL',
  initialSizeUsd = 10000,
  initialLeverage = 2,
  onOpened,
}: OpenPositionModalProps) {
  const titleId = useId();
  const customSizeId = useId();
  const {
    connected: walletConnected,
    address: walletAddress,
    balances: walletBalances,
    ownerHeaders,
  } = useBasisWallet();

  const [asset, setAsset] = useState<AssetSymbol>(initialAsset);
  const [sizeInput, setSizeInput] = useState<string>(String(initialSizeUsd));
  const [leverage, setLeverage] = useState<number>(initialLeverage);

  const [matrix, setMatrix] = useState<MatrixSnapshotPayload | null>(null);
  const [matrixLoading, setMatrixLoading] = useState(false);
  const [matrixError, setMatrixError] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Sync defaults cleanly whenever the modal opens.
  useEffect(() => {
    if (!open) return;
    setAsset(initialAsset);
    setSizeInput(String(initialSizeUsd));
    setLeverage(initialLeverage);
    setSubmitError(null);
  }, [open, initialAsset, initialSizeUsd, initialLeverage]);

  const fetchMatrix = useCallback(async (signal?: AbortSignal) => {
    setMatrixLoading(true);
    setMatrixError(null);
    try {
      const res = await fetch('/api/matrix', {
        cache: 'no-store',
        signal,
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        let msg = `Carry matrix unavailable (HTTP ${res.status})`;
        try {
          const body = (await res.json()) as { error?: string; code?: string };
          if (body.code === 'MATRIX_COLD') {
            msg = 'Carry matrix is warming up — collector has not populated live prices yet.';
          } else if (body.error) {
            msg = body.error;
          }
        } catch {
          // non-JSON response
        }
        setMatrix(null);
        setMatrixError(msg);
        return;
      }
      const payload = (await res.json()) as MatrixSnapshotPayload;
      setMatrix(payload);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setMatrix(null);
      setMatrixError('Could not fetch live matrix preview.');
    } finally {
      setMatrixLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void fetchMatrix(controller.signal);
    return () => controller.abort();
  }, [open, fetchMatrix]);

  const parsedSize = Number(sizeInput);
  const sizeValid =
    sizeInput.trim() !== '' &&
    Number.isFinite(parsedSize) &&
    parsedSize >= MIN_SIZE_USD &&
    parsedSize <= MAX_SIZE_USD;

  const leverageValid = Number.isFinite(leverage) && leverage >= 1 && leverage <= 5;

  const preview = useMemo(() => {
    if (!matrix) return null;
    const snap = matrix.assets[asset] ?? null;
    if (!snap) return null;

    const effectiveSize = sizeValid ? parsedSize : 10000;
    const effectiveLev = leverageValid ? leverage : 2;
    const selectedBuy = selectClosestBuyQuote(matrix, asset, effectiveSize);

    let spotBuyCostUsd: number | null = null;
    let perpEntryFeeUsd: number | null = null;
    let perpEntrySlipUsd: number | null = null;
    let entryFrictionUsd: number | null = null;
    let perpSlipSource: 'orderbook' | 'assumption_2bps' = 'assumption_2bps';
    let matchedQuoteSize: StandardSizeUsd | null = null;

    if (selectedBuy) {
      matchedQuoteSize = selectedBuy.matchedSizeUsd;
      spotBuyCostUsd = (selectedBuy.quote.costBps / BPS_PER_UNIT) * effectiveSize;
      const slipBps = snap.perpSlippageBpsBySize?.[selectedBuy.matchedSizeUsd];
      const slipRate =
        isNum(slipBps) && slipBps >= 0 ? slipBps / BPS_PER_UNIT : DEFAULT_PERP_SLIPPAGE;
      perpSlipSource =
        isNum(slipBps) && slipBps >= 0
          ? (snap.perpSlippageSource ?? 'orderbook')
          : 'assumption_2bps';
      perpEntryFeeUsd = effectiveSize * HYPERLIQUID_TAKER_FEE;
      perpEntrySlipUsd = effectiveSize * slipRate;
      entryFrictionUsd = spotBuyCostUsd + perpEntryFeeUsd + perpEntrySlipUsd;
    }

    let maintenanceMarginRate: number | null = null;
    let liquidationRisePct: number | null = null;
    let liquidationPrice: number | null = null;

    if (snap.marginTiers.length > 0) {
      try {
        maintenanceMarginRate = resolveMaintenanceMarginRate(effectiveSize, snap.marginTiers);
        const xLiq = computeShortLiquidationPriceRiseFraction(effectiveLev, maintenanceMarginRate);
        liquidationRisePct = xLiq * 100;
        if (isNum(snap.perpMarkPrice)) {
          liquidationPrice = snap.perpMarkPrice * (1 + xLiq);
        }
      } catch {
        // Leave null if notional outside venue tiers.
      }
    }

    const capitalRequiredUsd = computeCapitalRequiredUsd(effectiveSize, effectiveLev);
    const verdict =
      matchedQuoteSize !== null
        ? (matrix.verdicts[asset]?.[matchedQuoteSize]?.[closestLeveragePreset(effectiveLev)] ?? null)
        : null;

    const readyToOpen =
      isNum(snap.spotMidPrice) &&
      snap.spotMidPrice > 0 &&
      isNum(snap.perpMarkPrice) &&
      snap.perpMarkPrice > 0 &&
      entryFrictionUsd !== null;

    return {
      snap,
      spotMidPrice: snap.spotMidPrice,
      perpMarkPrice: snap.perpMarkPrice,
      spotBuyCostUsd,
      spotBuyCostBps: selectedBuy?.quote.costBps ?? null,
      spotBuyRouter: selectedBuy?.quote.router ?? null,
      perpEntryFeeUsd,
      perpEntrySlipUsd,
      perpSlipSource,
      entryFrictionUsd,
      matchedQuoteSize,
      capitalRequiredUsd,
      maintenanceMarginRate,
      liquidationRisePct,
      liquidationPrice,
      verdict,
      readyToOpen,
      stale: matrix.stale,
      updatedAt: matrix.updatedAt,
    };
  }, [matrix, asset, sizeValid, parsedSize, leverageValid, leverage]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!sizeValid || !leverageValid || submitting) return;

    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await fetch('/api/blotter/positions', {
        method: 'POST',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...ownerHeaders,
        },
        body: JSON.stringify({
          asset,
          sizeUsd: parsedSize,
          leverage,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        position?: EnrichedPaperPosition;
        error?: string;
        code?: string;
      };
      if (!res.ok || !body.position) {
        setSubmitError(
          body.error ?? `Failed to open paper position (HTTP ${res.status}).`,
        );
        return;
      }
      onOpened(body.position);
      onClose();
    } catch {
      setSubmitError('Network error while opening paper position.');
    } finally {
      setSubmitting(false);
    }
  };

  const cfg = ASSET_REGISTRY[asset];
  const walletUsdc = walletBalances?.usdcBalance ?? null;
  const canPrefillWalletUsdc =
    walletConnected && walletUsdc !== null && Number.isFinite(walletUsdc) && walletUsdc >= MIN_SIZE_USD;
  const handlePrefillWalletUsdc = () => {
    if (!canPrefillWalletUsdc || walletUsdc === null) return;
    const clamped = Math.min(MAX_SIZE_USD, Math.floor(walletUsdc * 100) / 100);
    setSizeInput(String(clamped));
    setSubmitError(null);
  };

  return (
    <ModalDialog open={open} onClose={onClose} labelledBy={titleId} maxWidth="600px" busy={submitting}>
      <header className="flex items-start justify-between gap-4 border-b border-white/[0.07] px-5 pb-4 pt-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="bd-eyebrow">New paper trade</span>
            <span className="bd-pill tone-accent">Perp Leg: Paper Traded</span>
          </div>
          <h1 id={titleId} className="mt-2 text-[17px] font-semibold tracking-tight text-ink">
            Open Paper Carry Position
          </h1>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-3">
            Locks live CoinGecko spot mid, Hyperliquid perp mark, and real Jupiter buy friction.
            Funding accrues from settled Hyperliquid hourly prints.
          </p>
        </div>
        <button
          type="button"
          className="bd-btn bd-btn-icon shrink-0"
          onClick={onClose}
          disabled={submitting}
          aria-label="Close open position modal"
        >
          <X size={15} aria-hidden="true" />
        </button>
      </header>

      <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {/* Asset selector */}
          <div>
            <div className="bd-eyebrow mb-2">Asset</div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-label="Select asset">
              {ASSETS.map((sym) => {
                const selected = sym === asset;
                const spot = matrix?.assets[sym]?.spotMidPrice ?? null;
                const symCfg = ASSET_REGISTRY[sym];
                return (
                  <button
                    key={sym}
                    type="button"
                    aria-pressed={selected}
                    autoFocus={sym === initialAsset}
                    onClick={() => {
                      setAsset(sym);
                      setSubmitError(null);
                    }}
                    className={`rounded-[10px] border px-3 py-2.5 text-left transition-colors duration-150 ${
                      selected
                        ? 'border-[rgba(56,189,248,0.42)] bg-[rgba(56,189,248,0.09)] text-ink'
                        : 'border-white/[0.07] bg-white/[0.02] text-ink-2 hover:border-white/[0.14] hover:bg-white/[0.04]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono text-[13.5px] font-semibold text-ink">{sym}</span>
                      {symCfg.hyperliquidPriceScale > 1 && (
                        <span className="rounded bg-amber-400/15 px-1 py-px font-mono text-[9.5px] text-amber-300">
                          1000x
                        </span>
                      )}
                    </div>
                    <div className="mt-1 truncate font-mono text-[11px] tabular-nums text-ink-3">
                      {fmtPrice(spot)}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Size presets + custom USD input */}
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <label htmlFor={customSizeId} className="bd-eyebrow">
                Position Size (USD Notional)
              </label>
              <div className="flex flex-wrap items-center gap-2">
                {walletConnected ? (
                  <button
                    type="button"
                    onClick={handlePrefillWalletUsdc}
                    disabled={!canPrefillWalletUsdc}
                    title={
                      canPrefillWalletUsdc && walletUsdc !== null
                        ? `Prefill notional size from connected wallet USDC (${formatTokenAmount(walletUsdc, 'USDC')} USDC)`
                        : walletUsdc !== null
                          ? `Wallet holds ${formatTokenAmount(walletUsdc, 'USDC')} USDC (minimum paper position is $${MIN_SIZE_USD})`
                          : 'Loading connected wallet USDC balance'
                    }
                    className="inline-flex items-center gap-1 rounded border border-[rgba(56,189,248,0.3)] bg-[rgba(56,189,248,0.08)] px-2 py-0.5 font-mono text-[10.5px] font-medium text-accent transition-colors hover:border-[rgba(56,189,248,0.5)] hover:text-[#e8f7ff] disabled:cursor-not-allowed disabled:border-white/[0.08] disabled:bg-white/[0.02] disabled:text-ink-3"
                  >
                    <Wallet size={10.5} aria-hidden="true" />
                    <span>
                      {canPrefillWalletUsdc && walletUsdc !== null
                        ? `Prefill from Wallet USDC ($${formatTokenAmount(walletUsdc, 'USDC')})`
                        : walletUsdc !== null
                          ? `Wallet USDC: $${formatTokenAmount(walletUsdc, 'USDC')} (< $${MIN_SIZE_USD})`
                          : 'Loading Wallet USDC…'}
                    </span>
                  </button>
                ) : null}
                <span className="font-mono text-[11px] tabular-nums text-ink-3">
                  $100 – $1,000,000
                </span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="bd-seg" role="group" aria-label="Size presets">
                {STANDARD_SIZES_USD.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    aria-pressed={sizeValid && parsedSize === preset}
                    onClick={() => {
                      setSizeInput(String(preset));
                      setSubmitError(null);
                    }}
                    className="font-mono tabular-nums"
                  >
                    ${preset.toLocaleString('en-US')}
                  </button>
                ))}
              </div>

              <div className="relative flex-1 min-w-[150px]">
                <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 font-mono text-xs text-ink-3">
                  $
                </span>
                <input
                  id={customSizeId}
                  type="number"
                  inputMode="decimal"
                  min={MIN_SIZE_USD}
                  max={MAX_SIZE_USD}
                  step="any"
                  value={sizeInput}
                  onChange={(e) => {
                    setSizeInput(e.target.value);
                    setSubmitError(null);
                  }}
                  aria-invalid={!sizeValid || undefined}
                  className="bd-input w-full pl-6 font-mono tabular-nums"
                  placeholder="Custom USD"
                />
              </div>
            </div>
            {!sizeValid && (
              <p className="mt-1.5 text-[11.5px] text-neg">
                Enter a notional size between $100 and $1,000,000.
              </p>
            )}
          </div>

          {/* Leverage selector */}
          <div>
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <span className="bd-eyebrow">Isolated Perp Leverage</span>
              <span className="text-[11px] text-ink-3">
                Perp short margin = N / L
              </span>
            </div>
            <div className="bd-seg" role="group" aria-label="Leverage">
              {STANDARD_LEVERAGES.map((tier) => (
                <button
                  key={tier}
                  type="button"
                  aria-pressed={leverage === tier}
                  onClick={() => {
                    setLeverage(tier);
                    setSubmitError(null);
                  }}
                  className="font-mono tabular-nums"
                >
                  {tier}x
                </button>
              ))}
            </div>
            {!STANDARD_LEVERAGES.includes(leverage as LeverageTier) && leverageValid && (
              <span className="ml-2.5 font-mono text-[11.5px] tabular-nums text-ink-2">
                Custom: {leverage}x
              </span>
            )}
          </div>

          {/* Live execution preview box */}
          <div className="overflow-hidden rounded-[12px] border border-white/[0.08] bg-[#090c12]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] px-4 py-2.5">
              <span className="bd-eyebrow">
                Live execution preview · {asset} / {cfg.hyperliquidCoin}-PERP
              </span>
              {preview?.verdict && (
                <VerdictBadge label={preview.verdict.label} ruleFired={preview.verdict.ruleFired} />
              )}
            </div>

            {matrixLoading ? (
              <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3" aria-busy="true">
                {Array.from({ length: 6 }, (_, i) => (
                  <div key={i} className="bd-skeleton h-11" />
                ))}
              </div>
            ) : matrixError ? (
              <div className="flex items-start gap-2.5 p-4 text-[12.5px] text-amber-300">
                <ShieldAlert size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                <div>
                  <p className="font-medium">Live market snapshot unavailable</p>
                  <p className="mt-0.5 text-[12px] text-ink-2">{matrixError}</p>
                  <button
                    type="button"
                    className="bd-btn mt-2.5"
                    onClick={() => void fetchMatrix()}
                  >
                    Retry live preview
                  </button>
                </div>
              </div>
            ) : !preview ? (
              <div className="p-4 text-[12.5px] text-ink-3">
                No snapshot found for {asset} in the latest carry matrix.
              </div>
            ) : (
              <>
                <dl className="grid grid-cols-2 gap-px bg-white/[0.06] sm:grid-cols-3">
                  <PreviewCell
                    label="Entry Spot"
                    value={fmtPrice(preview.spotMidPrice)}
                    sub="CoinGecko on-chain"
                  />
                  <PreviewCell
                    label="Entry Perp"
                    value={fmtPrice(preview.perpMarkPrice)}
                    sub={`HL ${cfg.hyperliquidCoin} mark`}
                  />
                  <PreviewCell
                    label="Est. Entry Friction"
                    value={fmtUsd(preview.entryFrictionUsd)}
                    sub={
                      preview.spotBuyCostBps !== null
                        ? `Jup ${fmtBps(preview.spotBuyCostBps, 1)} + HL`
                        : 'Buy quote missing'
                    }
                  />
                  <PreviewCell
                    label="Capital Required K"
                    value={fmtUsd(preview.capitalRequiredUsd)}
                    sub={`Spot + ${leverage}x margin`}
                  />
                  <PreviewCell
                    label="Liquidation Rise"
                    value={
                      preview.liquidationRisePct !== null
                        ? `+${fmtPct(preview.liquidationRisePct, 2)}`
                        : DASH
                    }
                    tone="text-amber-300"
                    sub={
                      preview.maintenanceMarginRate !== null
                        ? `m = ${fmtPctFromFraction(preview.maintenanceMarginRate, 1)} live tier`
                        : 'Margin tier unavailable'
                    }
                  />
                  <PreviewCell
                    label="Liquidation Price"
                    value={fmtPrice(preview.liquidationPrice)}
                    sub="Isolated perp short"
                  />
                </dl>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] px-4 py-2 text-[11px] text-ink-3">
                  <span>
                    {preview.matchedQuoteSize !== null
                      ? `Buy quote matched to $${preview.matchedQuoteSize.toLocaleString('en-US')} (${preview.spotBuyRouter ?? 'Jupiter'} · feeBps inside quote) · HL ${
                          preview.perpSlipSource === 'orderbook' ? 'L2 depth' : '2 bps assumption'
                        }`
                      : 'Missing Jupiter buy quote — cannot open until collector refreshes.'}
                  </span>
                  <span className="font-mono tabular-nums">
                    {preview.stale ? 'Stale · ' : ''}
                    {fmtUtcMinute(preview.updatedAt)}
                  </span>
                </div>
              </>
            )}
          </div>

          {submitError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-[10px] border border-[rgba(244,63,94,0.3)] bg-[rgba(244,63,94,0.08)] px-3.5 py-3 text-[12.5px] text-rose-200"
            >
              <AlertCircle size={15} className="mt-0.5 shrink-0 text-rose-400" aria-hidden="true" />
              <span>{submitError}</span>
            </div>
          )}
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] px-5 py-3.5">
          <span className="inline-flex items-center gap-1.5 text-[11.5px] text-ink-3">
            {walletConnected && walletAddress ? (
              <>
                <Wallet size={12} className="text-emerald-400" aria-hidden="true" />
                <span>
                  Bound to wallet{' '}
                  <span className="font-mono text-ink-2">{shortAddress(walletAddress)}</span> in
                  Turso.
                </span>
              </>
            ) : (
              'Saved privately to your session blotter in Turso.'
            )}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="bd-btn"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="bd-btn bd-btn-primary"
              disabled={submitting || !sizeValid || !leverageValid || !preview?.readyToOpen}
            >
              {submitting ? (
                <>
                  <Loader2 size={14} className="bd-spin" aria-hidden="true" />
                  Opening…
                </>
              ) : (
                `Open ${asset} Paper Position`
              )}
            </button>
          </div>
        </footer>
      </form>
    </ModalDialog>
  );
}

function PreviewCell({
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
      <dd className={`mt-1 font-mono text-[14px] font-semibold tabular-nums ${tone ?? 'text-ink'}`}>
        {value}
      </dd>
      {sub && <div className="mt-0.5 truncate text-[10px] text-ink-3">{sub}</div>}
    </div>
  );
}
