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
      <header className="flex items-start justify-between gap-4 border-b border-line px-6 pb-4 pt-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-[12px] font-semibold uppercase tracking-[0.06em] text-accent">
              {mode === 'close' ? 'Position closed & reconciled' : 'Hyperliquid funding sync'}
            </span>
            {report && (
              <span
                className={`inline-flex items-center rounded-full px-3 py-0.5 text-[12px] font-semibold tabular-nums ${
                  isVerified
                    ? 'bg-good-bg text-good'
                    : 'bg-warn-bg text-warn-ink'
                }`}
              >
                {isVerified ? 'Discrepancy $0.0000 verified' : 'Discrepancy detected'}
              </span>
            )}
          </div>
          <h1 id={titleId} className="mt-2 text-[20px] font-bold tracking-[-0.01em] text-ink">
            Hyperliquid funding reconciliation receipt
          </h1>
          {report && (
            <p className="mt-1 text-[13px] font-medium tabular-nums text-ink-2">
              {report.asset} · Position {report.positionId.slice(0, 8)} ·{' '}
              {fmtUtcMinute(report.windowStart)} → {fmtUtcMinute(report.windowEnd)}
            </p>
          )}
        </div>
        <button
          type="button"
          className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-[10px] border border-line-strong bg-transparent text-ink transition-colors hover:border-accent hover:bg-raised/50"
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
          <p className="text-[15px] text-ink-2">No reconciliation report loaded.</p>
        ) : (
          <>
            {/* Closed position summary banner if opened from Close & Reconcile */}
            {mode === 'close' && position && (
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-[10px] border border-line bg-canvas px-4 py-3.5">
                <div className="flex items-center gap-3">
                  <CheckCircle2 size={18} className="shrink-0 text-good" aria-hidden="true" />
                  <div>
                    <div className="text-[15px] font-semibold text-ink">
                      Closed {position.asset} {fmtUsd(position.sizeUsd, 0)} ({position.leverage}x)
                    </div>
                    <div className="text-[13px] tabular-nums text-ink-2">
                      Settled at {fmtUtcDateTime(position.closedAt)} · Exit cost{' '}
                      {fmtUsd(position.exitCostUsd)}
                    </div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[13px] font-medium text-ink-2">Final profit</div>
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
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-line bg-canvas px-4 py-3 text-[13px]">
              <span className="inline-flex items-center gap-1.5 font-medium text-ink-2">
                <Clock size={14} aria-hidden="true" />
                Settlement window
              </span>
              <span className="font-medium tabular-nums text-ink">
                {fmtUtcDateTime(report.windowStart)} → {fmtUtcDateTime(report.windowEnd)}
              </span>
            </div>

            {/* KPI comparison grid */}
            <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-[10px] border border-line bg-line sm:grid-cols-3">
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
                    ? 'text-warn'
                    : 'text-ink'
                }
                sub="Exchange − pre-sync"
              />
              <SummaryBox
                label="Discrepancy after"
                value={fmtUsd(report.discrepancyAfterSyncUsd, 4)}
                tone={isVerified ? 'text-good' : 'text-warn'}
                sub={isVerified ? 'Exact match verified' : 'Check exchange feed'}
              />
              <SummaryBox
                label="Total settled prints"
                value={`${report.totalSettledPrints}`}
                sub="1h Hyperliquid cadence"
              />
            </dl>

            {/* Print-by-print proof table */}
            <div className="overflow-hidden rounded-[10px] border border-line bg-canvas">
              <div className="flex items-center justify-between border-b border-line px-4 py-3">
                <span className="text-[13px] font-semibold text-ink">
                  Print-by-print Hyperliquid proof
                </span>
                <span className="text-[13px] font-medium tabular-nums text-ink-2">
                  {report.prints.length} {report.prints.length === 1 ? 'print' : 'prints'}
                </span>
              </div>

              {report.prints.length === 0 ? (
                <div className="px-5 py-8 text-center">
                  <p className="text-[15px] font-semibold text-ink">
                    No hourly Hyperliquid prints settled in this window
                  </p>
                  <p className="mx-auto mt-1.5 max-w-md text-[13px] leading-relaxed text-ink-2">
                    Hyperliquid settles funding once per UTC hour on the hour. Because no hourly
                    boundary passed between open and sync, settled funding is{' '}
                    <span className="font-semibold tabular-nums text-ink">$0.0000</span> —
                    nothing is prorated or invented.
                  </p>
                </div>
              ) : (
                <div className="max-h-[280px] overflow-auto">
                  <table className="w-full min-w-[540px] border-collapse text-left text-[13px]">
                    <thead className="sticky top-0 z-10 bg-surface">
                      <tr className="border-b border-line text-[12px] font-medium text-ink-2">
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
                    <tbody className="divide-y divide-line tabular-nums">
                      {report.prints.map((p) => {
                        const isSynced = p.source === 'synced_from_hyperliquid';
                        return (
                          <tr
                            key={p.ts}
                            className="transition-colors hover:bg-surface"
                          >
                            <td className="px-4 py-3 text-ink-2">{fmtUtcMinute(p.ts)}</td>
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
                                    ? 'bg-good-bg text-good'
                                    : 'bg-raised text-ink-2'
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
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-6 py-4">
        <span className="inline-flex items-center gap-2 text-[13px] font-medium text-ink-2">
          <CheckCircle2 size={14} className="text-good" aria-hidden="true" />
          Idempotently saved to Turso funding history
        </span>
        <button
          type="button"
          className="inline-flex min-h-[44px] items-center justify-center rounded-[10px] border border-accent bg-accent px-5 text-[15px] font-semibold text-accent-ink transition-opacity hover:opacity-90"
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
    <div className="bg-surface px-4 py-3.5">
      <dt className="text-[12px] font-medium text-ink-2">{label}</dt>
      <dd className={`mt-1 text-[16px] font-bold tabular-nums ${tone ?? 'text-ink'}`}>
        {value}
      </dd>
      {sub && <div className="mt-0.5 text-[12px] text-ink-2">{sub}</div>}
    </div>
  );
}
