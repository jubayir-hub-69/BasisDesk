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
import type { AssetDetailPayload } from '@/lib/server/matrix-service';
import {
  ASSETS,
  STANDARD_LEVERAGES,
  STANDARD_SIZES_USD,
  type AssetSymbol,
  type LeverageTier,
  type MatrixSnapshotPayload,
  type PerpSlippageSource,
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
): { matchedSizeUsd: StandardSizeUsd; quote: QuoteSnapshotRow; buyLegCostBps: number } | null {
  const assetQuotes = matrix.quotes[asset];
  if (!assetQuotes) return null;
  let best: {
    matchedSizeUsd: StandardSizeUsd;
    quote: QuoteSnapshotRow;
    buyLegCostBps: number;
    distance: number;
  } | null = null;
  for (const candidate of STANDARD_SIZES_USD) {
    const pair = assetQuotes[candidate];
    const quote = pair?.buy ?? null;
    if (!quote || !isNum(quote.costBps)) continue;
    const implied =
      typeof pair?.buyLegCostBps === 'number' && Number.isFinite(pair.buyLegCostBps) && pair.buyLegCostBps >= 0
        ? pair.buyLegCostBps
        : quote.costBps < 0 && typeof pair?.roundTripCostBps === 'number' && Number.isFinite(pair.roundTripCostBps)
          ? Math.max(0, pair.roundTripCostBps) / 2
          : Math.max(0, quote.costBps);
    const distance = Math.abs(candidate - sizeUsd);
    if (
      best === null ||
      distance < best.distance ||
      (distance === best.distance && candidate > best.matchedSizeUsd)
    ) {
      best = { matchedSizeUsd: candidate, quote, buyLegCostBps: implied, distance };
    }
  }
  return best
    ? { matchedSizeUsd: best.matchedSizeUsd, quote: best.quote, buyLegCostBps: best.buyLegCostBps }
    : null;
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
  const [tier1Detail, setTier1Detail] = useState<AssetDetailPayload | null>(null);
  const [tier1Loading, setTier1Loading] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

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

  const closestSizeForFetch: StandardSizeUsd = useMemo(() => {
    const target = sizeValid ? parsedSize : 10000;
    let best: StandardSizeUsd = STANDARD_SIZES_USD[0];
    for (const s of STANDARD_SIZES_USD) {
      if (Math.abs(s - target) < Math.abs(best - target)) {
        best = s;
      }
    }
    return best;
  }, [sizeValid, parsedSize]);

  // Hydrate Tier-1 on-demand assets (not in the 10-asset Tier-2 matrix) via `/api/assets/[symbol]`
  useEffect(() => {
    if (!open || !matrix || matrix.assets[asset]) {
      setTier1Detail(null);
      setTier1Loading(false);
      return;
    }
    const controller = new AbortController();
    setTier1Loading(true);
    fetch(`/api/assets/${encodeURIComponent(asset)}?size=${closestSizeForFetch}`, {
      cache: 'no-store',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as AssetDetailPayload;
      })
      .then((detail) => {
        if (detail && detail.symbol === asset) {
          setTier1Detail(detail);
        }
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      })
      .finally(() => {
        if (!controller.signal.aborted) setTier1Loading(false);
      });
    return () => controller.abort();
  }, [open, matrix, asset, closestSizeForFetch]);

  const effectiveMatrix = useMemo<MatrixSnapshotPayload | null>(() => {
    if (!matrix) return null;
    if (matrix.assets[asset] || !tier1Detail || tier1Detail.symbol !== asset || !tier1Detail.asset) {
      return matrix;
    }
    return {
      ...matrix,
      assets: { ...matrix.assets, [asset]: tier1Detail.asset },
      quotes: { ...matrix.quotes, [asset]: tier1Detail.quotes },
      venues: { ...matrix.venues, [asset]: tier1Detail.venues },
      verdicts: { ...matrix.verdicts, [asset]: tier1Detail.verdicts },
    };
  }, [matrix, tier1Detail, asset]);

  const preview = useMemo(() => {
    if (!effectiveMatrix) return null;
    const snap = effectiveMatrix.assets[asset] ?? null;
    if (!snap) return null;

    const effectiveSize = sizeValid ? parsedSize : 10000;
    const effectiveLev = leverageValid ? leverage : 2;
    const selectedBuy = selectClosestBuyQuote(effectiveMatrix, asset, effectiveSize);

    let spotBuyCostUsd: number | null = null;
    let perpEntryFeeUsd: number | null = null;
    let perpEntrySlipUsd: number | null = null;
    let entryFrictionUsd: number | null = null;
    let perpSlipSource: PerpSlippageSource = 'assumption_2bps';
    let matchedQuoteSize: StandardSizeUsd | null = null;

    if (selectedBuy) {
      matchedQuoteSize = selectedBuy.matchedSizeUsd;
      spotBuyCostUsd = (selectedBuy.buyLegCostBps / BPS_PER_UNIT) * effectiveSize;
      const slipBps = snap.perpSlippageBpsBySize?.[selectedBuy.matchedSizeUsd];
      const slipRate =
        isNum(slipBps) && slipBps >= 0 ? slipBps / BPS_PER_UNIT : DEFAULT_PERP_SLIPPAGE;
      const verdictForSize =
        effectiveMatrix.verdicts[asset]?.[selectedBuy.matchedSizeUsd]?.[2] ??
        effectiveMatrix.verdicts[asset]?.[selectedBuy.matchedSizeUsd]?.[3] ??
        effectiveMatrix.verdicts[asset]?.[selectedBuy.matchedSizeUsd]?.[5];
      const perSizeSlipSource =
        snap.perpSlippageSourceBySize?.[selectedBuy.matchedSizeUsd] ??
        verdictForSize?.perpSlippageSource;
      perpSlipSource =
        perSizeSlipSource ??
        (isNum(slipBps) &&
        slipBps >= 0 &&
        (snap.perpSlippageSource === 'orderbook' ||
          Math.abs(slipBps - DEFAULT_PERP_SLIPPAGE * BPS_PER_UNIT) > 1e-9)
          ? 'orderbook'
          : 'assumption_2bps');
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
        ? (effectiveMatrix.verdicts[asset]?.[matchedQuoteSize]?.[closestLeveragePreset(effectiveLev)] ?? null)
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
      spotBuyCostBps: selectedBuy?.buyLegCostBps ?? null,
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
      stale: effectiveMatrix.stale,
      updatedAt: effectiveMatrix.updatedAt,
    };
  }, [effectiveMatrix, asset, sizeValid, parsedSize, leverageValid, leverage]);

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
    <ModalDialog open={open} onClose={onClose} labelledBy={titleId} maxWidth="620px" busy={submitting}>
      <header className="flex items-start justify-between gap-4 border-b border-line px-6 pb-4 pt-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-[12px] font-semibold uppercase tracking-[0.06em] text-accent">
              New paper trade
            </span>
            <span className="inline-flex items-center rounded-full bg-raised px-2.5 py-0.5 text-[12px] font-medium text-ink">
              Perp leg: paper traded
            </span>
          </div>
          <h1 id={titleId} className="mt-2 text-[20px] font-bold tracking-[-0.01em] text-ink">
            Open paper carry position
          </h1>
          <p className="mt-1 text-[13px] leading-relaxed text-ink-2">
            Locks today’s real spot, perp and swap costs. Funding accrues hour by hour from
            settled Hyperliquid prints.
          </p>
        </div>
        <button
          type="button"
          className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-[10px] border border-line-strong bg-transparent text-ink transition-colors hover:border-accent hover:bg-raised/50 disabled:opacity-50"
          onClick={onClose}
          disabled={submitting}
          aria-label="Close open position modal"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {/* Asset selector */}
          <div>
            <div className="mb-2 text-[13px] font-medium text-ink-2">Asset</div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4" role="group" aria-label="Select asset">
              {([...(!(ASSETS as readonly string[]).includes(asset) ? [asset] : []), ...ASSETS] as AssetSymbol[]).map((sym) => {
                const selected = sym === asset;
                const spot =
                  effectiveMatrix?.assets[sym]?.spotMidPrice ??
                  matrix?.longTailScanner?.find((r) => r.symbol === sym)?.spotMidPrice ??
                  null;
                const symCfg = ASSET_REGISTRY[sym];
                const isTier1 = !(ASSETS as readonly string[]).includes(sym);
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
                    className={`min-h-[44px] rounded-[10px] border px-3.5 py-2.5 text-left transition-colors ${
                      selected
                        ? 'border-accent bg-raised text-ink'
                        : 'border-line bg-canvas text-ink-2 hover:border-line-strong hover:text-ink'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[15px] font-semibold text-ink">{sym}</span>
                      {symCfg.hyperliquidPriceScale > 1 ? (
                        <span className="rounded bg-warn-bg px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-warn-ink">
                          1000x
                        </span>
                      ) : isTier1 ? (
                        <span className="rounded bg-canvas px-1.5 py-0.5 text-[10px] font-semibold text-accent ring-1 ring-accent/40">
                          Tier-1
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-0.5 truncate text-[13px] tabular-nums text-ink-2">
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
              <label htmlFor={customSizeId} className="text-[13px] font-medium text-ink-2">
                How much to invest (USD)
              </label>
              <div className="flex flex-wrap items-center gap-2.5">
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
                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-[7px] border border-line-strong bg-canvas px-2.5 text-[12px] font-medium tabular-nums text-accent transition-colors hover:border-accent disabled:cursor-not-allowed disabled:border-line disabled:text-ink-2"
                  >
                    <Wallet size={12} aria-hidden="true" />
                    <span>
                      {canPrefillWalletUsdc && walletUsdc !== null
                        ? `Use wallet USDC ($${formatTokenAmount(walletUsdc, 'USDC')})`
                        : walletUsdc !== null
                          ? `Wallet USDC: $${formatTokenAmount(walletUsdc, 'USDC')} (< $${MIN_SIZE_USD})`
                          : 'Loading wallet USDC…'}
                    </span>
                  </button>
                ) : null}
                <span className="text-[13px] tabular-nums text-ink-2">
                  $100 – $1,000,000
                </span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <div
                className="flex flex-wrap gap-1 rounded-[10px] border border-line bg-canvas p-1"
                role="group"
                aria-label="Size presets"
              >
                {STANDARD_SIZES_USD.map((preset) => {
                  const active = sizeValid && parsedSize === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setSizeInput(String(preset));
                        setSubmitError(null);
                      }}
                      className={`min-h-[44px] rounded-[7px] px-3.5 text-[14px] font-semibold tabular-nums transition-colors ${
                        active
                          ? 'bg-raised text-ink shadow-[inset_0_0_0_1px_var(--accent)]'
                          : 'bg-transparent text-ink-2 hover:text-ink'
                      }`}
                    >
                      ${preset.toLocaleString('en-US')}
                    </button>
                  );
                })}
              </div>

              <div className="relative min-w-[150px] flex-1">
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[14px] text-ink-2">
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
                  className="min-h-[54px] w-full rounded-[10px] border border-line bg-canvas pl-7 pr-3.5 text-[15px] font-medium tabular-nums text-ink focus-visible:border-accent focus-visible:outline-none"
                  placeholder="Custom USD"
                />
              </div>
            </div>
            {!sizeValid && (
              <p className="mt-1.5 text-[13px] text-warn">
                Enter an investment size between $100 and $1,000,000.
              </p>
            )}
          </div>

          {/* Leverage selector */}
          <div>
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <span className="text-[13px] font-medium text-ink-2">Leverage on the short</span>
              <span className="text-[13px] text-ink-2">
                Short margin = size ÷ leverage
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <div
                className="inline-flex flex-wrap gap-1 rounded-[10px] border border-line bg-canvas p-1"
                role="group"
                aria-label="Leverage"
              >
                {STANDARD_LEVERAGES.map((tier) => {
                  const active = leverage === tier;
                  return (
                    <button
                      key={tier}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setLeverage(tier);
                        setSubmitError(null);
                      }}
                      className={`min-h-[44px] min-w-[64px] rounded-[7px] px-4 text-[14px] font-semibold tabular-nums transition-colors ${
                        active
                          ? 'bg-raised text-ink shadow-[inset_0_0_0_1px_var(--accent)]'
                          : 'bg-transparent text-ink-2 hover:text-ink'
                      }`}
                    >
                      {tier}x
                    </button>
                  );
                })}
              </div>
              {!STANDARD_LEVERAGES.includes(leverage as LeverageTier) && leverageValid && (
                <span className="text-[13px] font-medium tabular-nums text-ink-2">
                  Custom: {leverage}x
                </span>
              )}
            </div>
          </div>

          {/* Live execution preview box */}
          <div className="overflow-hidden rounded-[14px] border border-line bg-canvas">
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line px-4 py-3">
              <span className="pt-0.5 text-[13px] font-semibold text-ink">
                Live preview · {asset} / {cfg.hyperliquidCoin}-PERP
              </span>
              {preview?.verdict ? (
                <VerdictBadge
                  label={preview.verdict.label}
                  ruleFired={preview.verdict.ruleFired}
                  showRule
                  className="items-end text-right"
                />
              ) : null}
            </div>

            {matrixLoading || tier1Loading ? (
              <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3" aria-busy="true">
                {Array.from({ length: 6 }, (_, i) => (
                  <div key={i} className="bd-skeleton h-12" />
                ))}
              </div>
            ) : matrixError ? (
              <div className="flex items-start gap-2.5 p-4 text-[13px] text-warn-ink">
                <ShieldAlert size={16} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
                <div>
                  <p className="font-semibold">Live market snapshot unavailable</p>
                  <p className="mt-0.5 text-ink-2">{matrixError}</p>
                  <button
                    type="button"
                    className="mt-3 inline-flex min-h-[44px] items-center justify-center rounded-[10px] border border-line-strong px-4 text-[14px] font-semibold text-ink hover:border-accent"
                    onClick={() => void fetchMatrix()}
                  >
                    Retry live preview
                  </button>
                </div>
              </div>
            ) : !preview ? (
              <div className="p-4 text-[13px] text-ink-2">
                No snapshot found for {asset} in the latest carry matrix.
              </div>
            ) : (
              <>
                <dl className="grid grid-cols-2 gap-px bg-line sm:grid-cols-3">
                  <PreviewCell
                    label="Entry spot"
                    value={fmtPrice(preview.spotMidPrice)}
                    sub="CoinGecko on-chain"
                  />
                  <PreviewCell
                    label="Entry perp"
                    value={fmtPrice(preview.perpMarkPrice)}
                    sub={`HL ${cfg.hyperliquidCoin} mark`}
                  />
                  <PreviewCell
                    label="Est. entry cost"
                    value={fmtUsd(preview.entryFrictionUsd)}
                    sub={
                      preview.spotBuyCostBps !== null
                        ? `Jup ${fmtBps(preview.spotBuyCostBps, 1)} + HL`
                        : 'Buy quote missing'
                    }
                  />
                  <PreviewCell
                    label="Capital needed"
                    value={fmtUsd(preview.capitalRequiredUsd, 0)}
                    sub={`Spot + ${leverage}x margin`}
                  />
                  <PreviewCell
                    label="Liquidated if rises"
                    value={
                      preview.liquidationRisePct !== null
                        ? `+${fmtPct(preview.liquidationRisePct, 1)}`
                        : DASH
                    }
                    tone="text-warn"
                    sub={
                      preview.maintenanceMarginRate !== null
                        ? `${fmtPctFromFraction(preview.maintenanceMarginRate, 1)} MM tier`
                        : 'Margin tier unavailable'
                    }
                  />
                  <PreviewCell
                    label="Liquidation price"
                    value={fmtPrice(preview.liquidationPrice)}
                    sub="Isolated perp short"
                  />
                </dl>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5 text-[12px] text-ink-2">
                  <span>
                    {preview.matchedQuoteSize !== null
                      ? `Buy quote matched to $${preview.matchedQuoteSize.toLocaleString('en-US')} (${preview.spotBuyRouter ?? 'Jupiter'} · fee inside quote) · HL ${
                          preview.perpSlipSource === 'orderbook'
                          ? 'L2 book'
                          : preview.perpSlipSource === 'insufficient_depth'
                            ? 'L2 depth low'
                            : '2 bps est.'
                        }`
                      : 'Missing Jupiter buy quote — wait for next refresh.'}
                  </span>
                  <span className="tabular-nums">
                    {preview.stale ? 'Saved · ' : ''}
                    {fmtUtcMinute(preview.updatedAt)}
                  </span>
                </div>
              </>
            )}
          </div>

          {submitError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-[10px] bg-warn-bg px-4 py-3 text-[14px] text-warn-ink"
            >
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
              <span>{submitError}</span>
            </div>
          )}
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-6 py-4">
          <span className="inline-flex items-center gap-2 text-[13px] font-medium text-ink-2">
            {walletConnected && walletAddress ? (
              <>
                <Wallet size={14} className="text-good" aria-hidden="true" />
                <span>
                  Saved for wallet{' '}
                  <span className="tabular-nums text-ink">{shortAddress(walletAddress)}</span>
                </span>
              </>
            ) : (
              'Saved privately to this browser session.'
            )}
          </span>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              className="inline-flex min-h-[44px] items-center justify-center rounded-[10px] border border-line-strong bg-transparent px-5 text-[15px] font-semibold text-ink transition-colors hover:border-accent hover:bg-raised/50 disabled:opacity-50"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[10px] border border-accent bg-accent px-5 text-[15px] font-semibold text-accent-ink transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={submitting || !sizeValid || !leverageValid || !preview?.readyToOpen}
            >
              {submitting ? (
                <>
                  <Loader2 size={15} className="bd-spin" aria-hidden="true" />
                  Opening…
                </>
              ) : (
                `Open ${asset} paper trade`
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
    <div className="bg-canvas px-4 py-3">
      <dt className="text-[12px] font-medium text-ink-2">{label}</dt>
      <dd className={`mt-1 text-[15px] font-bold tabular-nums ${tone ?? 'text-ink'}`}>
        {value}
      </dd>
      {sub && <div className="mt-0.5 truncate text-[12px] text-ink-2">{sub}</div>}
    </div>
  );
}
