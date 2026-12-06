'use client';

import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Wallet,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { shortAddress, useBasisWallet } from '@/components/wallet';
import type {
  EnrichedPaperPosition,
  FundingReconciliationReport,
} from '@/lib/server/blotter-service';
import {
  DASH,
  fmtPct,
  fmtPctFromFraction,
  fmtPrice,
  fmtSignedPct,
  fmtSignedUsd,
  fmtUsd,
  fmtUtcMinute,
  isNum,
  signTone,
} from '@/components/asset/format';

export interface PositionCardProps {
  position: EnrichedPaperPosition;
  onUpdated: (
    position: EnrichedPaperPosition,
    reconciliation: FundingReconciliationReport,
    mode: 'reconcile' | 'close',
  ) => void;
}

export function PositionCard({ position, onUpdated }: PositionCardProps) {
  const { ownerHeaders } = useBasisWallet();
  const [confirmingClose, setConfirmingClose] = useState(false);
  const [busyAction, setBusyAction] = useState<'reconcile' | 'close' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const isOpen = position.status === 'open';
  const walletOwnerPubkey = position.ownerId.startsWith('wallet:')
    ? position.ownerId.slice('wallet:'.length)
    : null;
  const exitCost = isOpen ? position.estimatedExitCostUsd : position.exitCostUsd;
  const totalFriction =
    exitCost !== null ? position.entryCostUsd + exitCost : position.entryCostUsd;

  const handleAction = async (mode: 'reconcile' | 'close') => {
    if (busyAction) return;
    setBusyAction(mode);
    setActionError(null);
    try {
      const res = await fetch(`/api/blotter/positions/${encodeURIComponent(position.id)}/${mode}`, {
        method: 'POST',
        cache: 'no-store',
        headers: { Accept: 'application/json', ...ownerHeaders },
      });
      const body = (await res.json().catch(() => ({}))) as {
        position?: EnrichedPaperPosition;
        reconciliation?: FundingReconciliationReport;
        error?: string;
      };
      if (!res.ok || !body.position || !body.reconciliation) {
        setActionError(
          body.error ??
            (mode === 'close'
              ? `Failed to close position (HTTP ${res.status}).`
              : `Failed to sync Hyperliquid funding (HTTP ${res.status}).`),
        );
        return;
      }
      setConfirmingClose(false);
      onUpdated(body.position, body.reconciliation, mode);
    } catch {
      setActionError(
        mode === 'close'
          ? 'Network error while closing and reconciling position.'
          : 'Network error while syncing Hyperliquid funding prints.',
      );
    } finally {
      setBusyAction(null);
    }
  };

  // Distance to liquidation bar math (open positions only).
  const liqRisePct = position.liquidationRisePct;
  const distToLiqPct = position.distanceToLiqPct;
  const headroomRatio =
    isNum(liqRisePct) && liqRisePct > 0 && isNum(distToLiqPct)
      ? Math.min(1, Math.max(0, distToLiqPct / liqRisePct))
      : null;

  const liqDanger = isNum(distToLiqPct) && distToLiqPct <= 7;
  const liqWarn = isNum(distToLiqPct) && !liqDanger && distToLiqPct <= 15;
  const liqBarTone = liqDanger
    ? 'bg-rose-400'
    : liqWarn
      ? 'bg-amber-400'
      : 'bg-emerald-400/80';
  const liqTextTone = liqDanger
    ? 'text-neg'
    : liqWarn
      ? 'text-amber-300'
      : 'text-pos';

  return (
    <article className="bd-card overflow-hidden">
      {/* Top identity & primary Net PnL strip */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/[0.07] px-5 py-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/asset/${position.asset}`}
              className="group inline-flex items-center gap-1 font-mono text-[17px] font-semibold tracking-tight text-ink transition-colors duration-150 hover:text-accent"
            >
              {position.asset}
              <ArrowUpRight
                size={14}
                className="text-ink-3 transition-transform duration-150 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-accent"
                aria-hidden="true"
              />
            </Link>
            <span className="font-mono text-[14px] font-medium tabular-nums text-ink-2">
              {fmtUsd(position.sizeUsd, 0)}
            </span>
            <span className="rounded border border-white/[0.09] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-ink-2">
              {position.leverage}x
            </span>
            <span className={`bd-pill ${isOpen ? 'tone-viable' : 'tone-neutral'}`}>
              <span className={`bd-dot ${isOpen ? 'bd-dot-live' : ''}`} aria-hidden="true" />
              {isOpen ? 'Open' : 'Closed & Reconciled'}
            </span>
            <span className="bd-pill tone-accent hidden sm:inline-flex">
              Perp Leg: Paper Traded
            </span>
            {walletOwnerPubkey ? (
              <span
                className="bd-pill tone-viable font-mono"
                title={`Bound to Solana wallet ${walletOwnerPubkey}`}
              >
                <Wallet size={10.5} aria-hidden="true" />
                {shortAddress(walletOwnerPubkey)}
              </span>
            ) : null}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] tabular-nums text-ink-3">
            <span>Opened {fmtUtcMinute(position.openedAt)}</span>
            {position.closedAt !== null && (
              <span>· Closed {fmtUtcMinute(position.closedAt)}</span>
            )}
            <span className="text-ink-3/70">· ID {position.id.slice(0, 8)}</span>
          </div>
        </div>

        <div className="shrink-0 text-right">
          <div className="bd-eyebrow">{isOpen ? 'Est. Net PnL' : 'Realized Net PnL'}</div>
          <div
            className={`mt-1 font-mono text-[22px] font-semibold leading-none tabular-nums ${signTone(
              position.netPnlUsd,
            )}`}
          >
            {fmtSignedUsd(position.netPnlUsd, 2)}
          </div>
          <div className={`mt-1 font-mono text-[12px] tabular-nums ${signTone(position.returnPct)}`}>
            {fmtSignedPct(position.returnPct, 2)}{' '}
            <span className="text-ink-3">on {fmtUsd(position.capitalRequiredUsd, 0)} K</span>
          </div>
        </div>
      </div>

      {/* Structured metrics grid */}
      <dl className="grid grid-cols-2 gap-px bg-white/[0.06] sm:grid-cols-3 lg:grid-cols-6">
        <Cell
          label="Spot Leg"
          primary={fmtPrice(position.markSpot)}
          sub={`Entry ${fmtPrice(position.entrySpot)}`}
          delta={fmtSignedUsd(position.spotPnlUsd, 2)}
          deltaTone={signTone(position.spotPnlUsd)}
        />
        <Cell
          label="Perp Short Leg"
          primary={fmtPrice(position.markPerp)}
          sub={`Entry ${fmtPrice(position.entryPerp)}`}
          delta={fmtSignedUsd(position.perpPnlUsd, 2)}
          deltaTone={signTone(position.perpPnlUsd)}
        />
        <Cell
          label="Basis PnL"
          primary={fmtSignedUsd(position.basisPnlUsd, 2)}
          primaryTone={signTone(position.basisPnlUsd)}
          sub="Spot + short perp"
        />
        <Cell
          label="Accrued Funding"
          primary={fmtSignedUsd(position.accruedFundingUsd, 4)}
          primaryTone={signTone(position.accruedFundingUsd)}
          sub={`${position.fundingPrintCount} ${position.fundingPrintCount === 1 ? 'print' : 'prints'} settled`}
        />
        <Cell
          label="Entry / Exit Friction"
          primary={fmtUsd(totalFriction, 2)}
          sub={`In ${fmtUsd(position.entryCostUsd, 2)} · ${isOpen ? 'Est out' : 'Out'} ${fmtUsd(exitCost, 2)}`}
        />
        <Cell
          label="Capital & Margin"
          primary={fmtUsd(position.capitalRequiredUsd, 0)}
          sub={
            position.maintenanceMarginRate !== null
              ? `m = ${fmtPctFromFraction(position.maintenanceMarginRate, 1)} live tier`
              : `Margin ${fmtUsd(position.sizeUsd / position.leverage, 0)}`
          }
        />
      </dl>

      {/* Distance to liquidation bar (open positions) */}
      {isOpen && (
        <div className="border-t border-white/[0.07] bg-white/[0.012] px-5 py-3.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-[11.5px]">
            <span className="inline-flex items-center gap-1.5 text-ink-2">
              {liqDanger && <ShieldAlert size={13} className="text-rose-400" aria-hidden="true" />}
              Distance to Short Liquidation
              <span className="font-mono text-ink-3">
                (Liq {fmtPrice(position.liquidationPrice)} · max rise{' '}
                {isNum(liqRisePct) ? `+${fmtPct(liqRisePct, 2)}` : DASH})
              </span>
            </span>
            <span className={`font-mono font-semibold tabular-nums ${liqTextTone}`}>
              {isNum(distToLiqPct)
                ? distToLiqPct <= 0
                  ? 'AT / PAST LIQUIDATION'
                  : `+${fmtPct(distToLiqPct, 2)} headroom`
                : DASH}
            </span>
          </div>

          <div
            className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]"
            role="meter"
            aria-label="Distance to liquidation headroom"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={headroomRatio !== null ? Math.round(headroomRatio * 100) : undefined}
          >
            {headroomRatio !== null && (
              <div
                className={`h-full rounded-full transition-[width] duration-200 ease-out ${liqBarTone}`}
                style={{ width: `${Math.round(headroomRatio * 100)}%` }}
              />
            )}
          </div>
        </div>
      )}

      {/* Action error banner */}
      {actionError && (
        <div
          role="alert"
          className="flex items-start gap-2 border-t border-[rgba(244,63,94,0.25)] bg-[rgba(244,63,94,0.07)] px-5 py-2.5 text-[12px] text-rose-200"
        >
          <AlertCircle size={14} className="mt-0.5 shrink-0 text-rose-400" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      {/* Footer actions */}
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] px-5 py-3">
        {isOpen ? (
          <>
            <span className="text-[11.5px] text-ink-3">
              {confirmingClose
                ? 'Closing locks live spot/perp exit prices, Jupiter sell friction, and reconciles settled HL funding.'
                : 'Reconcile checks live Hyperliquid hourly prints against your Turso ledger.'}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {confirmingClose ? (
                <>
                  <button
                    type="button"
                    className="bd-btn border-[rgba(244,63,94,0.38)] bg-[rgba(244,63,94,0.14)] text-rose-200 hover:border-[rgba(244,63,94,0.55)] hover:bg-[rgba(244,63,94,0.22)]"
                    onClick={() => void handleAction('close')}
                    disabled={busyAction !== null}
                  >
                    {busyAction === 'close' ? (
                      <>
                        <Loader2 size={13} className="bd-spin" aria-hidden="true" />
                        Closing &amp; Reconciling…
                      </>
                    ) : (
                      <>
                        <XCircle size={13} aria-hidden="true" />
                        Confirm Close &amp; Reconcile
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    className="bd-btn"
                    onClick={() => {
                      setConfirmingClose(false);
                      setActionError(null);
                    }}
                    disabled={busyAction !== null}
                  >
                    Keep Open
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="bd-btn"
                    onClick={() => void handleAction('reconcile')}
                    disabled={busyAction !== null}
                  >
                    <RefreshCw
                      size={13}
                      className={busyAction === 'reconcile' ? 'bd-spin' : ''}
                      aria-hidden="true"
                    />
                    {busyAction === 'reconcile' ? 'Syncing HL Funding…' : 'Sync HL Funding'}
                  </button>
                  <button
                    type="button"
                    className="bd-btn border-white/[0.12] hover:border-[rgba(244,63,94,0.4)] hover:text-rose-200"
                    onClick={() => {
                      setConfirmingClose(true);
                      setActionError(null);
                    }}
                    disabled={busyAction !== null}
                  >
                    Close &amp; Reconcile
                  </button>
                </>
              )}
            </div>
          </>
        ) : (
          <div className="flex w-full flex-wrap items-center justify-between gap-2 text-[11.5px] text-ink-3">
            <span className="inline-flex items-center gap-1.5 text-ink-2">
              <CheckCircle2 size={13} className="text-emerald-400" aria-hidden="true" />
              Finalized &amp; reconciled against Hyperliquid settled funding prints
            </span>
            <span className="font-mono tabular-nums">
              Entry {fmtPrice(position.entrySpot)} / {fmtPrice(position.entryPerp)} → Exit{' '}
              {fmtPrice(position.exitSpot)} / {fmtPrice(position.exitPerp)}
            </span>
          </div>
        )}
      </footer>
    </article>
  );
}

function Cell({
  label,
  primary,
  primaryTone,
  sub,
  delta,
  deltaTone,
}: {
  label: string;
  primary: string;
  primaryTone?: string;
  sub?: string;
  delta?: string;
  deltaTone?: string;
}) {
  return (
    <div className="bg-[#0E1118] px-4 py-3">
      <dt className="text-[10px] font-medium uppercase tracking-[0.07em] text-ink-3">{label}</dt>
      <dd className={`mt-1.5 font-mono text-[14px] font-semibold tabular-nums ${primaryTone ?? 'text-ink'}`}>
        {primary}
      </dd>
      {delta && (
        <div className={`mt-0.5 font-mono text-[11px] font-medium tabular-nums ${deltaTone ?? 'text-ink-2'}`}>
          {delta}
        </div>
      )}
      {sub && <div className="mt-0.5 truncate font-mono text-[10.5px] tabular-nums text-ink-3">{sub}</div>}
    </div>
  );
}
