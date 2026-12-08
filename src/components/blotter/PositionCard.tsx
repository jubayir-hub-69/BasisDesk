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
  const liqBarTone = liqWarn ? 'bg-[#fbbf24]' : 'bg-[#34d399]';
  const liqTextTone = liqWarn ? 'text-[#fbbf24]' : 'text-[#34d399]';

  return (
    <article className="overflow-hidden rounded-[14px] border border-[#1f2733] bg-[#121821]">
      {/* Top identity & primary profit strip */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#1f2733] px-6 py-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <Link
              href={`/asset/${position.asset}`}
              className="group inline-flex items-center gap-1 text-[18px] font-bold tracking-[-0.01em] text-[#e8edf3] transition-colors hover:text-[#3ea6ff]"
            >
              {position.asset}
              <ArrowUpRight
                size={15}
                className="text-[#9aa7b6] transition-colors group-hover:text-[#3ea6ff]"
                aria-hidden="true"
              />
            </Link>
            <span className="text-[16px] font-semibold tabular-nums text-[#e8edf3]">
              {fmtUsd(position.sizeUsd, 0)}
            </span>
            <span className="rounded-[7px] border border-[#1f2733] bg-[#0b0f14] px-2 py-0.5 text-[13px] font-semibold tabular-nums text-[#9aa7b6]">
              {position.leverage}x
            </span>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-0.5 text-[12px] font-semibold ${
                isOpen
                  ? 'bg-[#0f2a22] text-[#34d399]'
                  : 'bg-[#1b2a3d] text-[#9aa7b6]'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${isOpen ? 'bg-[#34d399]' : 'bg-[#9aa7b6]'}`}
                aria-hidden="true"
              />
              {isOpen ? 'Open' : 'Closed & reconciled'}
            </span>
            <span className="hidden rounded-full bg-[#1b2a3d] px-3 py-0.5 text-[12px] font-medium text-[#e8edf3] sm:inline-flex">
              Perp leg: paper traded
            </span>
            {walletOwnerPubkey ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full bg-[#0f2a22] px-3 py-0.5 text-[12px] font-medium tabular-nums text-[#34d399]"
                title={`Bound to Solana wallet ${walletOwnerPubkey}`}
              >
                <Wallet size={12} aria-hidden="true" />
                {shortAddress(walletOwnerPubkey)}
              </span>
            ) : null}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[13px] tabular-nums text-[#9aa7b6]">
            <span>Opened {fmtUtcMinute(position.openedAt)}</span>
            {position.closedAt !== null && (
              <span>· Closed {fmtUtcMinute(position.closedAt)}</span>
            )}
            <span>· ID {position.id.slice(0, 8)}</span>
          </div>
        </div>

        <div className="shrink-0 text-right">
          <div className="text-[13px] font-medium text-[#9aa7b6]">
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
            <span className="text-[#9aa7b6]">on {fmtUsd(position.capitalRequiredUsd, 0)} capital</span>
          </div>
        </div>
      </div>

      {/* Structured metrics grid */}
      <dl className="grid grid-cols-2 gap-px bg-[#1f2733] sm:grid-cols-3 lg:grid-cols-6">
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
        <div className="border-t border-[#1f2733] bg-[#0b0f14] px-6 py-3.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-[13px]">
            <span className="inline-flex items-center gap-1.5 font-medium text-[#e8edf3]">
              {liqWarn && <ShieldAlert size={14} className="text-[#fbbf24]" aria-hidden="true" />}
              Distance to short liquidation
              <span className="tabular-nums text-[#9aa7b6]">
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
            className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#1f2733]"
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
          className="flex items-start gap-2.5 border-t border-[#1f2733] bg-[#241d0c] px-6 py-3 text-[13px] text-[#fcd679]"
        >
          <AlertCircle size={15} className="mt-0.5 shrink-0 text-[#fbbf24]" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      {/* Footer actions */}
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[#1f2733] px-6 py-4">
        {isOpen ? (
          <>
            <span className="text-[13px] text-[#9aa7b6]">
              {confirmingClose
                ? 'Closing locks live exit prices, swap costs, and reconciles settled Hyperliquid funding.'
                : 'Sync checks settled Hyperliquid hourly prints against your saved ledger.'}
            </span>
            <div className="flex flex-wrap items-center gap-2.5">
              {confirmingClose ? (
                <>
                  <button
                    type="button"
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[10px] border border-[#fbbf24] bg-[#241d0c] px-5 text-[14px] font-semibold text-[#fcd679] transition-opacity hover:opacity-90 disabled:opacity-50"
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
                    className="inline-flex min-h-[44px] items-center justify-center rounded-[10px] border border-[#2a3647] bg-transparent px-5 text-[14px] font-semibold text-[#e8edf3] transition-colors hover:border-[#3ea6ff] hover:bg-[#1b2a3d]/50 disabled:opacity-50"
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
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[10px] border border-[#2a3647] bg-transparent px-5 text-[14px] font-semibold text-[#e8edf3] transition-colors hover:border-[#3ea6ff] hover:bg-[#1b2a3d]/50 disabled:opacity-50"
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
                    className="inline-flex min-h-[44px] items-center justify-center rounded-[10px] border border-[#2a3647] bg-transparent px-5 text-[14px] font-semibold text-[#e8edf3] transition-colors hover:border-[#fbbf24] hover:text-[#fcd679] disabled:opacity-50"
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
          <div className="flex w-full flex-wrap items-center justify-between gap-2 text-[13px] text-[#9aa7b6]">
            <span className="inline-flex items-center gap-1.5 font-medium text-[#e8edf3]">
              <CheckCircle2 size={14} className="text-[#34d399]" aria-hidden="true" />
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
    <div className="bg-[#121821] px-4 py-3.5">
      <dt className="text-[12px] font-medium text-[#9aa7b6]">{label}</dt>
      <dd className={`mt-1 text-[15px] font-semibold tabular-nums ${primaryTone ?? 'text-[#e8edf3]'}`}>
        {primary}
      </dd>
      {delta && (
        <div className={`mt-0.5 text-[12px] font-medium tabular-nums ${deltaTone ?? 'text-[#9aa7b6]'}`}>
          {delta}
        </div>
      )}
      {sub && <div className="mt-0.5 break-words text-[12px] leading-snug tabular-nums text-[#9aa7b6]">{sub}</div>}
    </div>
  );
}
