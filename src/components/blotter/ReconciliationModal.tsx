'use client';

import { CheckCircle2, Clock, X } from 'lucide-react';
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
    <ModalDialog open={open} onClose={onClose} labelledBy={titleId} maxWidth="760px">
      {/* Header */}
      <header className="flex items-start justify-between gap-4 border-b border-[#1f2733] px-6 pb-4 pt-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[#3ea6ff]">
              {mode === 'close' ? 'Position closed & reconciled' : 'Hyperliquid funding sync'}
            </span>
            {report && (
              <span
                className={`inline-flex items-center rounded-full px-3 py-0.5 text-[12px] font-semibold tabular-nums ${
                  isVerified
                    ? 'bg-[#0f2a22] text-[#34d399]'
                    : 'bg-[#241d0c] text-[#fcd679]'
                }`}
              >
                {isVerified ? 'Discrepancy $0.0000 verified' : 'Discrepancy detected'}
              </span>
            )}
          </div>
          <h1 id={titleId} className="mt-2 text-[20px] font-bold tracking-[-0.01em] text-[#e8edf3]">
            Hyperliquid funding reconciliation receipt
          </h1>
          {report && (
            <p className="mt-1 text-[13px] font-medium tabular-nums text-[#9aa7b6]">
              {report.asset} · Position {report.positionId.slice(0, 8)} ·{' '}
              {fmtUtcMinute(report.windowStart)} → {fmtUtcMinute(report.windowEnd)}
            </p>
          )}
        </div>
        <button
          type="button"
          className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-[10px] border border-[#2a3647] bg-transparent text-[#e8edf3] transition-colors hover:border-[#3ea6ff] hover:bg-[#1b2a3d]/50"
          onClick={onClose}
          aria-label="Close reconciliation receipt"
          autoFocus
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      {/* Body */}
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
        {!report ? (
          <p className="text-[15px] text-[#9aa7b6]">No reconciliation report loaded.</p>
        ) : (
          <>
            {/* Closed position summary banner if opened from Close & Reconcile */}
            {mode === 'close' && position && (
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-[10px] border border-[#1f2733] bg-[#0b0f14] px-4 py-3.5">
                <div className="flex items-center gap-3">
                  <CheckCircle2 size={18} className="shrink-0 text-[#34d399]" aria-hidden="true" />
                  <div>
                    <div className="text-[15px] font-semibold text-[#e8edf3]">
                      Closed {position.asset} {fmtUsd(position.sizeUsd, 0)} ({position.leverage}x)
                    </div>
                    <div className="text-[13px] tabular-nums text-[#9aa7b6]">
                      Settled at {fmtUtcDateTime(position.closedAt)} · Exit cost{' '}
                      {fmtUsd(position.exitCostUsd)}
                    </div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[13px] font-medium text-[#9aa7b6]">Final profit</div>
                  <div
                    className={`mt-0.5 text-[18px] font-bold tabular-nums ${signTone(
                      position.netPnlUsd,
                    )}`}
                  >
                    {fmtSignedUsd(position.netPnlUsd, 2)}{' '}
                    <span className="text-[14px] font-medium">
                      ({fmtSignedPct(position.returnPct, 2)})
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Reconciliation window bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#1f2733] bg-[#0b0f14] px-4 py-3 text-[13px]">
              <span className="inline-flex items-center gap-1.5 font-medium text-[#9aa7b6]">
                <Clock size={14} aria-hidden="true" />
                Settlement window
              </span>
              <span className="font-medium tabular-nums text-[#e8edf3]">
                {fmtUtcDateTime(report.windowStart)} → {fmtUtcDateTime(report.windowEnd)}
              </span>
            </div>

            {/* KPI comparison grid */}
            <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-[10px] border border-[#1f2733] bg-[#1f2733] sm:grid-cols-3">
              <SummaryBox
                label="Pre-sync accrued"
                value={fmtSignedUsd(report.preReconcileTotalUsd, 4)}
                tone={signTone(report.preReconcileTotalUsd)}
                sub="Saved ledger before sync"
              />
              <SummaryBox
                label="Exchange settled"
                value={fmtSignedUsd(report.exchangeSettledTotalUsd, 4)}
                tone={signTone(report.exchangeSettledTotalUsd)}
                sub="Hyperliquid fundingHistory"
              />
              <SummaryBox
                label="Newly synced prints"
                value={`${report.newlySyncedCount}`}
                sub={`${report.totalSettledPrints} total settled`}
              />
              <SummaryBox
                label="Discrepancy before"
                value={fmtSignedUsd(report.discrepancyBeforeSyncUsd, 4)}
                tone={
                  Math.abs(report.discrepancyBeforeSyncUsd) > 1e-6
                    ? 'text-[#fbbf24]'
                    : 'text-[#e8edf3]'
                }
                sub="Exchange − pre-sync"
              />
              <SummaryBox
                label="Discrepancy after"
                value={fmtUsd(report.discrepancyAfterSyncUsd, 4)}
                tone={isVerified ? 'text-[#34d399]' : 'text-[#fbbf24]'}
                sub={isVerified ? 'Exact match verified' : 'Check exchange feed'}
              />
              <SummaryBox
                label="Total settled prints"
                value={`${report.totalSettledPrints}`}
                sub="1h Hyperliquid cadence"
              />
            </dl>

            {/* Print-by-print proof table */}
            <div className="overflow-hidden rounded-[10px] border border-[#1f2733] bg-[#0b0f14]">
              <div className="flex items-center justify-between border-b border-[#1f2733] px-4 py-3">
                <span className="text-[13px] font-semibold text-[#e8edf3]">
                  Print-by-print Hyperliquid proof
                </span>
                <span className="text-[13px] font-medium tabular-nums text-[#9aa7b6]">
                  {report.prints.length} {report.prints.length === 1 ? 'print' : 'prints'}
                </span>
              </div>

              {report.prints.length === 0 ? (
                <div className="px-5 py-8 text-center">
                  <p className="text-[15px] font-semibold text-[#e8edf3]">
                    No hourly Hyperliquid prints settled in this window
                  </p>
                  <p className="mx-auto mt-1.5 max-w-md text-[13px] leading-relaxed text-[#9aa7b6]">
                    Hyperliquid settles funding once per UTC hour on the hour. Because no hourly
                    boundary passed between open and sync, settled funding is{' '}
                    <span className="font-semibold tabular-nums text-[#e8edf3]">$0.0000</span> —
                    nothing is prorated or invented.
                  </p>
                </div>
              ) : (
                <div className="max-h-[280px] overflow-auto">
                  <table className="w-full min-w-[540px] border-collapse text-left text-[13px]">
                    <thead className="sticky top-0 z-10 bg-[#121821]">
                      <tr className="border-b border-[#1f2733] text-[12px] font-medium text-[#9aa7b6]">
                        <th scope="col" className="px-4 py-3 font-medium">
                          UTC hour
                        </th>
                        <th scope="col" className="px-3 py-3 text-right font-medium">
                          Hourly rate
                        </th>
                        <th scope="col" className="px-3 py-3 text-right font-medium">
                          Funding earned
                        </th>
                        <th scope="col" className="px-4 py-3 text-right font-medium">
                          Status
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1f2733] tabular-nums">
                      {report.prints.map((p) => {
                        const isSynced = p.source === 'synced_from_hyperliquid';
                        return (
                          <tr
                            key={p.ts}
                            className="transition-colors hover:bg-[#121821]"
                          >
                            <td className="px-4 py-3 text-[#9aa7b6]">{fmtUtcMinute(p.ts)}</td>
                            <td className={`px-3 py-3 text-right font-medium ${signTone(p.hourlyRate)}`}>
                              {fmtHourlyRate(p.hourlyRate)}
                            </td>
                            <td className={`px-3 py-3 text-right font-semibold ${signTone(p.amountUsd)}`}>
                              {fmtSignedUsd(p.amountUsd, 4)}
                            </td>
                            <td className="px-4 py-3 text-right">
                              <span
                                className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${
                                  isSynced
                                    ? 'bg-[#0f2a22] text-[#34d399]'
                                    : 'bg-[#1b2a3d] text-[#9aa7b6]'
                                }`}
                              >
                                {isSynced ? 'Synced from Hyperliquid' : 'Already recorded'}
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
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[#1f2733] px-6 py-4">
        <span className="inline-flex items-center gap-2 text-[13px] font-medium text-[#9aa7b6]">
          <CheckCircle2 size={14} className="text-[#34d399]" aria-hidden="true" />
          Idempotently saved to Turso funding history
        </span>
        <button
          type="button"
          className="inline-flex min-h-[44px] items-center justify-center rounded-[10px] border border-[#3ea6ff] bg-[#3ea6ff] px-5 text-[15px] font-semibold text-[#06121f] transition-opacity hover:opacity-90"
          onClick={onClose}
        >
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
    <div className="bg-[#121821] px-4 py-3.5">
      <dt className="text-[12px] font-medium text-[#9aa7b6]">{label}</dt>
      <dd className={`mt-1 text-[16px] font-bold tabular-nums ${tone ?? 'text-[#e8edf3]'}`}>
        {value}
      </dd>
      {sub && <div className="mt-0.5 text-[12px] text-[#9aa7b6]">{sub}</div>}
    </div>
  );
}
