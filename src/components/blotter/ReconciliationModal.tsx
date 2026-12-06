'use client';

import { CheckCircle2, Clock, ShieldCheck, X } from 'lucide-react';
import { useId } from 'react';
import type {
  EnrichedPaperPosition,
  FundingReconciliationReport,
} from '@/lib/server/blotter-service';
import {
  fmtHourlyRate,
  fmtSignedPct,
  fmtSignedUsd,
  fmtUsd,
  fmtUtcDateTime,
  fmtUtcMinute,
  signTone,
} from '@/components/asset/format';
import { ModalDialog } from './ModalDialog';

export interface ReconciliationModalProps {
  open: boolean;
  onClose: () => void;
  report: FundingReconciliationReport | null;
  position?: EnrichedPaperPosition | null;
  mode?: 'reconcile' | 'close';
}

export function ReconciliationModal({
  open,
  onClose,
  report,
  position = null,
  mode = 'reconcile',
}: ReconciliationModalProps) {
  const titleId = useId();
  const isVerified = report ? Math.abs(report.discrepancyAfterSyncUsd) < 1e-6 : false;

  return (
    <ModalDialog open={open} onClose={onClose} labelledBy={titleId} maxWidth="780px">
      {/* Header */}
      <header className="flex items-start justify-between gap-4 border-b border-white/[0.07] px-5 pb-4 pt-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="bd-eyebrow">
              {mode === 'close' ? 'Position closed & reconciled' : 'Hyperliquid funding sync'}
            </span>
            {report && (
              <span
                className={`bd-pill ${isVerified ? 'tone-viable' : 'tone-friction'}`}
              >
                <span className="bd-dot" aria-hidden="true" />
                {isVerified ? 'Discrepancy $0.0000 verified' : 'Discrepancy detected'}
              </span>
            )}
          </div>
          <h1 id={titleId} className="mt-2 text-[17px] font-semibold tracking-tight text-ink">
            Hyperliquid Funding Reconciliation Receipt
          </h1>
          {report && (
            <p className="mt-1 font-mono text-[11.5px] tabular-nums text-ink-3">
              {report.asset} · Position {report.positionId.slice(0, 8)} ·{' '}
              {fmtUtcMinute(report.windowStart)} → {fmtUtcMinute(report.windowEnd)}
            </p>
          )}
        </div>
        <button
          type="button"
          className="bd-btn bd-btn-icon shrink-0"
          onClick={onClose}
          aria-label="Close reconciliation receipt"
          autoFocus
        >
          <X size={15} aria-hidden="true" />
        </button>
      </header>

      {/* Body */}
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
        {!report ? (
          <p className="text-sm text-ink-2">No reconciliation report loaded.</p>
        ) : (
          <>
            {/* Closed position summary banner if opened from Close & Reconcile */}
            {mode === 'close' && position && (
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-[10px] border border-white/[0.08] bg-white/[0.02] px-4 py-3">
                <div className="flex items-center gap-2.5">
                  <ShieldCheck size={16} className="shrink-0 text-emerald-400" aria-hidden="true" />
                  <div>
                    <div className="text-[12.5px] font-medium text-ink">
                      Closed {position.asset} {fmtUsd(position.sizeUsd, 0)} ({position.leverage}x)
                    </div>
                    <div className="font-mono text-[11px] tabular-nums text-ink-3">
                      Settled at {fmtUtcDateTime(position.closedAt)} · Exit friction{' '}
                      {fmtUsd(position.exitCostUsd)}
                    </div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="bd-eyebrow">Final Net PnL</div>
                  <div className={`mt-1 font-mono text-[16px] font-semibold tabular-nums ${signTone(position.netPnlUsd)}`}>
                    {fmtSignedUsd(position.netPnlUsd, 2)}{' '}
                    <span className="text-[12px] font-normal">
                      ({fmtSignedPct(position.returnPct, 2)})
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Reconciliation window bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-white/[0.015] px-3.5 py-2.5 text-[12px]">
              <span className="inline-flex items-center gap-1.5 text-ink-3">
                <Clock size={13} aria-hidden="true" />
                Settlement window
              </span>
              <span className="font-mono tabular-nums text-ink">
                {fmtUtcDateTime(report.windowStart)} → {fmtUtcDateTime(report.windowEnd)}
              </span>
            </div>

            {/* KPI comparison grid */}
            <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-[10px] border border-white/[0.07] bg-white/[0.07] sm:grid-cols-3">
              <SummaryBox
                label="Pre-Reconcile Accrued"
                value={fmtSignedUsd(report.preReconcileTotalUsd, 4)}
                tone={signTone(report.preReconcileTotalUsd)}
                sub="Turso ledger before sync"
              />
              <SummaryBox
                label="Exchange Settled"
                value={fmtSignedUsd(report.exchangeSettledTotalUsd, 4)}
                tone={signTone(report.exchangeSettledTotalUsd)}
                sub="Hyperliquid fundingHistory"
              />
              <SummaryBox
                label="Newly Synced Prints"
                value={`${report.newlySyncedCount}`}
                sub={`${report.totalSettledPrints} total settled prints`}
              />
              <SummaryBox
                label="Discrepancy Before"
                value={fmtSignedUsd(report.discrepancyBeforeSyncUsd, 4)}
                tone={
                  Math.abs(report.discrepancyBeforeSyncUsd) > 1e-6
                    ? 'text-amber-300'
                    : 'text-ink-2'
                }
                sub="Exchange − pre-sync"
              />
              <SummaryBox
                label="Discrepancy After"
                value={fmtUsd(report.discrepancyAfterSyncUsd, 4)}
                tone={isVerified ? 'text-pos' : 'text-neg'}
                sub={isVerified ? 'Exact match verified' : 'Check exchange feed'}
              />
              <SummaryBox
                label="Total Settled Prints"
                value={`${report.totalSettledPrints}`}
                sub="1h Hyperliquid cadence"
              />
            </dl>

            {/* Print-by-print proof table */}
            <div className="overflow-hidden rounded-[10px] border border-white/[0.07] bg-[#090c12]">
              <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-2.5">
                <span className="bd-eyebrow">Print-by-print Hyperliquid proof</span>
                <span className="font-mono text-[11px] tabular-nums text-ink-3">
                  {report.prints.length} {report.prints.length === 1 ? 'print' : 'prints'}
                </span>
              </div>

              {report.prints.length === 0 ? (
                <div className="px-4 py-8 text-center">
                  <p className="text-[13px] font-medium text-ink">
                    No hourly Hyperliquid prints settled in this window
                  </p>
                  <p className="mx-auto mt-1 max-w-md text-[12px] leading-relaxed text-ink-3">
                    Hyperliquid settles funding once per UTC hour on the hour. Because no hourly
                    boundary passed between open and sync, settled funding is{' '}
                    <span className="font-mono text-ink-2">$0.0000</span> — nothing is prorated or
                    invented.
                  </p>
                </div>
              ) : (
                <div className="max-h-[280px] overflow-auto">
                  <table className="w-full min-w-[560px] border-collapse text-left text-[12px]">
                    <thead className="sticky top-0 z-10 bg-[#0b0e14]">
                      <tr className="border-b border-white/[0.07] text-[10.5px] uppercase tracking-[0.07em] text-ink-3">
                        <th scope="col" className="px-4 py-2.5 font-medium">
                          UTC Hour
                        </th>
                        <th scope="col" className="px-3 py-2.5 text-right font-medium">
                          Hourly Rate
                        </th>
                        <th scope="col" className="px-3 py-2.5 text-right font-medium">
                          Accrued USD
                        </th>
                        <th scope="col" className="px-4 py-2.5 text-right font-medium">
                          Status
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05] font-mono tabular-nums">
                      {report.prints.map((p) => {
                        const isSynced = p.source === 'synced_from_hyperliquid';
                        return (
                          <tr
                            key={p.ts}
                            className="transition-colors duration-150 hover:bg-white/[0.025]"
                          >
                            <td className="px-4 py-2.5 text-ink-2">{fmtUtcMinute(p.ts)}</td>
                            <td className={`px-3 py-2.5 text-right ${signTone(p.hourlyRate)}`}>
                              {fmtHourlyRate(p.hourlyRate)}
                            </td>
                            <td className={`px-3 py-2.5 text-right font-medium ${signTone(p.amountUsd)}`}>
                              {fmtSignedUsd(p.amountUsd, 4)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-sans">
                              <span
                                className={`bd-pill ${isSynced ? 'tone-viable' : 'tone-neutral'}`}
                              >
                                <span className="bd-dot" aria-hidden="true" />
                                {isSynced ? 'Synced from Hyperliquid' : 'Already Accrued'}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Footer */}
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] px-5 py-3.5">
        <span className="inline-flex items-center gap-1.5 text-[11.5px] text-ink-3">
          <CheckCircle2 size={13} className="text-emerald-400" aria-hidden="true" />
          Idempotently persisted to Turso <code className="font-mono text-ink-2">paper_funding</code>
        </span>
        <button type="button" className="bd-btn bd-btn-primary" onClick={onClose}>
          Done
        </button>
      </footer>
    </ModalDialog>
  );
}

function SummaryBox({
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
    <div className="bg-[#0E1118] px-3.5 py-3">
      <dt className="bd-eyebrow">{label}</dt>
      <dd className={`mt-1.5 font-mono text-[15px] font-semibold tabular-nums ${tone ?? 'text-ink'}`}>
        {value}
      </dd>
      {sub && <div className="mt-0.5 text-[10.5px] text-ink-3">{sub}</div>}
    </div>
  );
}
