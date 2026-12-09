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

  const liqWarn = isNum(distToLiqPct) && distToLiqPct <= 15;
  const liqBarTone = liqWarn ? 'bg-warn' : 'bg-good';
  const liqTextTone = liqWarn ? 'text-warn' : 'text-good';

  return (
    <article className="overflow-hidden rounded-[14px] border border-line bg-surface">
      {/* Top identity & primary profit strip */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line px-4 py-4 sm:px-6 sm:py-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <Link
              href={`/asset/${position.asset}`}
              className="group inline-flex items-center gap-1 text-[18px] font-bold tracking-[-0.01em] text-ink transition-colors hover:text-accent"
            >
              {position.asset}
              <ArrowUpRight
                size={15}
                className="text-ink-2 transition-colors group-hover:text-accent"
                aria-hidden="true"
              />
            </Link>
            <span className="text-[16px] font-semibold tabular-nums text-ink">
              {fmtUsd(position.sizeUsd, 0)}
            </span>
            <span className="rounded-[7px] border border-line bg-canvas px-2 py-0.5 text-[13px] font-semibold tabular-nums text-ink-2">
              {position.leverage}x
            </span>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-0.5 text-[12px] font-semibold ${
                isOpen
                  ? 'bg-good-bg text-good'
                  : 'bg-raised text-ink-2'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${isOpen ? 'bg-good' : 'bg-ink-2'}`}
                aria-hidden="true"
              />
              {isOpen ? 'Open' : 'Closed & reconciled'}
            </span>
            <span className="hidden rounded-full bg-raised px-3 py-0.5 text-[12px] font-medium text-ink sm:inline-flex">
              Perp leg: paper traded
            </span>
            {walletOwnerPubkey ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full bg-good-bg px-3 py-0.5 text-[12px] font-medium tabular-nums text-good"
                title={`Bound to Solana wallet ${walletOwnerPubkey}`}
              >
                <Wallet size={12} aria-hidden="true" />
                {shortAddress(walletOwnerPubkey)}
              </span>
            ) : null}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[13px] tabular-nums text-ink-2">
            <span>Opened {fmtUtcMinute(position.openedAt)}</span>
            {position.closedAt !== null && (
              <span>· Closed {fmtUtcMinute(position.closedAt)}</span>
            )}
            <span>· ID {position.id.slice(0, 8)}</span>
          </div>
        </div>

        <div className="shrink-0 text-left sm:text-right">
          <div className="text-[13px] font-medium text-ink-2">
            {isOpen ? 'Est. total profit' : 'Realized profit'}
          </div>
          <div
            className={`mt-0.5 text-[26px] font-bold leading-tight tabular-nums ${signTone(
              position.netPnlUsd,
            )}`}
          >
            {fmtSignedUsd(position.netPnlUsd, 2)}
          </div>
          <div className={`mt-0.5 text-[13px] font-medium tabular-nums ${signTone(position.returnPct)}`}>
            {fmtSignedPct(position.returnPct, 2)}{' '}
            <span className="text-ink-2">on {fmtUsd(position.capitalRequiredUsd, 0)} capital</span>
          </div>
        </div>
      </div>

      {/* Structured metrics grid */}
      <dl className="grid grid-cols-2 gap-px bg-line sm:grid-cols-3 lg:grid-cols-6">
        <Cell
          label="Spot leg"
          primary={fmtPrice(position.markSpot)}
          sub={`Entry ${fmtPrice(position.entrySpot)}`}
          delta={fmtSignedUsd(position.spotPnlUsd, 2)}
          deltaTone={signTone(position.spotPnlUsd)}
        />
        <Cell
          label="Short perp leg"
          primary={fmtPrice(position.markPerp)}
          sub={`Entry ${fmtPrice(position.entryPerp)}`}
          delta={fmtSignedUsd(position.perpPnlUsd, 2)}
          deltaTone={signTone(position.perpPnlUsd)}
        />
        <Cell
          label="Basis profit"
          primary={fmtSignedUsd(position.basisPnlUsd, 2)}
          primaryTone={signTone(position.basisPnlUsd)}
          sub="Spot + short perp"
        />
        <Cell
          label="Funding earned"
          primary={fmtSignedUsd(position.accruedFundingUsd, 4)}
          primaryTone={signTone(position.accruedFundingUsd)}
          sub={`${position.fundingPrintCount} ${position.fundingPrintCount === 1 ? 'print' : 'prints'} settled`}
        />
        <Cell
          label="Trading costs"
          primary={fmtUsd(totalFriction, 2)}
          sub={`In ${fmtUsd(position.entryCostUsd, 2)} · ${isOpen ? 'Est out' : 'Out'} ${fmtUsd(exitCost, 2)}`}
        />
        <Cell
          label="Capital & margin"
          primary={fmtUsd(position.capitalRequiredUsd, 0)}
          sub={
            position.maintenanceMarginRate !== null
              ? `${fmtPctFromFraction(position.maintenanceMarginRate, 1)} MM tier`
              : `Margin ${fmtUsd(position.sizeUsd / position.leverage, 0)}`
          }
        />
      </dl>

      {/* Distance to liquidation bar (open positions) */}
      {isOpen && (
        <div className="border-t border-line bg-canvas px-4 py-3.5 sm:px-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-[13px]">
            <span className="inline-flex items-center gap-1.5 font-medium text-ink">
              {liqWarn && <ShieldAlert size={14} className="text-warn" aria-hidden="true" />}
              Distance to short liquidation
              <span className="tabular-nums text-ink-2">
                (liq {fmtPrice(position.liquidationPrice)} · max rise{' '}
                {isNum(liqRisePct) ? `+${fmtPct(liqRisePct, 1)}` : DASH})
              </span>
            </span>
            <span className={`font-semibold tabular-nums ${liqTextTone}`}>
              {isNum(distToLiqPct)
                ? distToLiqPct <= 0
                  ? 'At or past liquidation'
                  : `+${fmtPct(distToLiqPct, 2)} headroom`
                : DASH}
            </span>
          </div>

          <div
            className="mt-2 h-2 w-full overflow-hidden rounded-full bg-line"
            role="meter"
            aria-label="Distance to liquidation headroom"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={headroomRatio !== null ? Math.round(headroomRatio * 100) : undefined}
          >
            {headroomRatio !== null && (
              <div
                className={`h-full rounded-full transition-[width] duration-200 ${liqBarTone}`}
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
          className="flex items-start gap-2.5 border-t border-line bg-warn-bg px-6 py-3 text-[13px] text-warn-ink"
        >
          <AlertCircle size={15} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      {/* Footer actions */}
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-4 sm:px-6">
        {isOpen ? (
          <>
            <span className="text-[13px] text-ink-2">
              {confirmingClose
                ? 'Closing locks live exit prices, swap costs, and reconciles settled Hyperliquid funding.'
                : 'Sync checks settled Hyperliquid hourly prints against your saved ledger.'}
            </span>
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:gap-2.5">
              {confirmingClose ? (
                <>
                  <button
                    type="button"
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[10px] border border-warn bg-warn-bg px-5 text-[14px] font-semibold text-warn-ink transition-opacity hover:opacity-90 disabled:opacity-50"
                    onClick={() => void handleAction('close')}
                    disabled={busyAction !== null}
                  >
                    {busyAction === 'close' ? (
                      <>
                        <Loader2 size={14} className="bd-spin" aria-hidden="true" />
                        Closing &amp; reconciling…
                      </>
                    ) : (
                      <>
                        <XCircle size={14} aria-hidden="true" />
                        Confirm close &amp; reconcile
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    className="inline-flex min-h-[44px] items-center justify-center rounded-[10px] border border-line-strong bg-transparent px-5 text-[14px] font-semibold text-ink transition-colors hover:border-accent hover:bg-raised/50 disabled:opacity-50"
                    onClick={() => {
                      setConfirmingClose(false);
                      setActionError(null);
                    }}
                    disabled={busyAction !== null}
                  >
                    Keep open
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[10px] border border-line-strong bg-transparent px-5 text-[14px] font-semibold text-ink transition-colors hover:border-accent hover:bg-raised/50 disabled:opacity-50"
                    onClick={() => void handleAction('reconcile')}
                    disabled={busyAction !== null}
                  >
                    <RefreshCw
                      size={14}
                      className={busyAction === 'reconcile' ? 'bd-spin' : ''}
                      aria-hidden="true"
                    />
                    {busyAction === 'reconcile' ? 'Syncing HL funding…' : 'Sync HL Funding'}
                  </button>
                  <button
                    type="button"
                    className="inline-flex min-h-[44px] items-center justify-center rounded-[10px] border border-line-strong bg-transparent px-5 text-[14px] font-semibold text-ink transition-colors hover:border-warn hover:text-warn-ink disabled:opacity-50"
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
          <div className="flex w-full flex-wrap items-center justify-between gap-2 text-[13px] text-ink-2">
            <span className="inline-flex items-center gap-1.5 font-medium text-ink">
              <CheckCircle2 size={14} className="text-good" aria-hidden="true" />
              Finalized &amp; reconciled against Hyperliquid funding prints
            </span>
            <span className="tabular-nums">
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
    <div className="bg-surface px-4 py-3.5">
      <dt className="text-[12px] font-medium text-ink-2">{label}</dt>
      <dd className={`mt-1 text-[15px] font-semibold tabular-nums ${primaryTone ?? 'text-ink'}`}>
        {primary}
      </dd>
      {delta && (
        <div className={`mt-0.5 text-[12px] font-medium tabular-nums ${deltaTone ?? 'text-ink-2'}`}>
          {delta}
        </div>
      )}
      {sub && <div className="mt-0.5 break-words text-[12px] leading-snug tabular-nums text-ink-2">{sub}</div>}
    </div>
  );
}
