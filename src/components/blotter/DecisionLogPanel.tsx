'use client';

import { Download, FileSpreadsheet, FileText, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { VerdictBadge, formatApr, formatBps, formatUsd } from '@/components/shell';
import { useBasisWallet } from '@/components/wallet';
import type { DecisionLogRow } from '@/lib/db';
import type { VerdictLabel } from '@/lib/types';
import { DASH, fmtPct, fmtUtcMinute } from '@/components/asset/format';

const KNOWN_VERDICTS = new Set<VerdictLabel>([
  'VIABLE CARRY',
  'CAUTION · FLIPPING',
  'LOW LIQUIDITY',
  'HIGH FRICTION',
  'SQUEEZE DANGER',
  'SPOT RISK GATE',
  'NO CARRY',
]);

function actionLabel(action: DecisionLogRow['action']): string {
  switch (action) {
    case 'open_paper':
      return 'Open paper';
    case 'close_paper':
      return 'Close paper';
    default:
      return 'Manual log';
  }
}

export function DecisionLogPanel() {
  const { ownerHeaders, address } = useBasisWallet();
  const [tick, setTick] = useState(0);
  const requestKey = `${address ?? 'session'}:${tick}`;
  const [result, setResult] = useState<{
    key: string;
    rows: DecisionLogRow[];
    error: string | null;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    fetch('/api/blotter/decisions?format=json&limit=200', {
      cache: 'no-store',
      signal: controller.signal,
      headers: { Accept: 'application/json', ...ownerHeaders },
    })
      .then(async (res) => {
        if (!res.ok) {
          setResult({
            key: requestKey,
            rows: [],
            error: `Could not load decision log (HTTP ${res.status}).`,
          });
          return;
        }
        const body = (await res.json()) as { decisions?: DecisionLogRow[] };
        setResult({ key: requestKey, rows: body.decisions ?? [], error: null });
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setResult({
          key: requestKey,
          rows: [],
          error: 'Could not reach the BasisDesk Decision Log API.',
        });
      });

    return () => controller.abort();
  }, [ownerHeaders, requestKey]);

  const loading = result === null;
  const rows = result?.rows ?? [];
  const error = result?.error ?? null;

  const handleDownload = async (format: 'csv' | 'jsonl') => {
    try {
      const res = await fetch(`/api/blotter/decisions?format=${format}&limit=500`, {
        cache: 'no-store',
        headers: { ...ownerHeaders },
      });
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `basisdesk-decisions.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      // ignore download errors
    }
  };

  return (
    <div className="overflow-hidden rounded-[14px] border border-[#1f2733] bg-[#121821]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1f2733] px-6 py-4">
        <div>
          <h2 className="m-0 text-[18px] font-bold text-[#e8edf3]">Auditable Decision Log</h2>
          <p className="mt-0.5 text-[13px] text-[#9aa7b6]">
            Deterministic verdict snapshots logged on every paper trade open/close or manual save ·
            Computed by BasisDesk · not CoinGecko.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleDownload('csv')}
            disabled={rows.length === 0}
            className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-[9px] border border-[#2a3647] bg-[#0b0f14] px-3.5 text-[13px] font-semibold text-[#e8edf3] transition-colors hover:border-[#3ea6ff] hover:bg-[#1b2a3d] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <FileSpreadsheet size={14} className="text-[#34d399]" aria-hidden="true" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => void handleDownload('jsonl')}
            disabled={rows.length === 0}
            className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-[9px] border border-[#2a3647] bg-[#0b0f14] px-3.5 text-[13px] font-semibold text-[#e8edf3] transition-colors hover:border-[#3ea6ff] hover:bg-[#1b2a3d] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <FileText size={14} className="text-[#3ea6ff]" aria-hidden="true" />
            Export JSONL
          </button>
          <button
            type="button"
            onClick={() => setTick((t) => t + 1)}
            className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-[9px] border border-[#2a3647] px-3 text-[13px] font-medium text-[#9aa7b6] hover:border-[#3ea6ff] hover:text-[#e8edf3]"
            aria-label="Refresh decision log"
          >
            <RefreshCw size={13} aria-hidden="true" />
          </button>
        </div>
      </header>

      {loading ? (
        <div className="space-y-2.5 p-6" aria-busy="true">
          <div className="bd-skeleton h-10 w-full" />
          <div className="bd-skeleton h-10 w-full" />
          <div className="bd-skeleton h-10 w-full" />
        </div>
      ) : error ? (
        <div className="p-6 text-[14px] text-[#fcd679]">{error}</div>
      ) : rows.length === 0 ? (
        <div className="px-6 py-12 text-center">
          <Download size={22} className="mx-auto text-[#9aa7b6]" aria-hidden="true" />
          <p className="mt-3 text-[16px] font-semibold text-[#e8edf3]">No decisions logged yet</p>
          <p className="mx-auto mt-1 max-w-md text-[13.5px] text-[#9aa7b6]">
            Open or close a paper position, or click &ldquo;Log decision&rdquo; from the Carry
            Matrix or any Asset Breakdown page to record a timestamped, exportable audit snapshot.
          </p>
        </div>
      ) : (
        <div className="bd-table-wrap px-4 py-2">
          <table className="bd-table">
            <thead>
              <tr>
                <th scope="col">Time (UTC)</th>
                <th scope="col">Action</th>
                <th scope="col">Trade</th>
                <th scope="col">Verdict &amp; Rule</th>
                <th scope="col">7d / Live APR</th>
                <th scope="col">Friction</th>
                <th scope="col">Safety / Liq.</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="bd-num whitespace-nowrap text-[12.5px] text-[#9aa7b6]">
                    {fmtUtcMinute(row.ts)}
                  </td>
                  <td className="whitespace-nowrap">
                    <span className="rounded-full bg-[#0b0f14] px-2.5 py-0.5 text-[11.5px] font-medium text-[#e8edf3] ring-1 ring-[#1f2733]">
                      {actionLabel(row.action)}
                    </span>
                  </td>
                  <td className="bd-num whitespace-nowrap">
                    <div className="font-semibold text-[#e8edf3]">
                      {row.asset} · {formatUsd(row.sizeUsd, { digits: 0 })}
                    </div>
                    <div className="text-[11.5px] text-[#9aa7b6]">
                      {row.leverage}x · {row.horizonDays}d hold
                    </div>
                  </td>
                  <td className="max-w-[260px]">
                    {KNOWN_VERDICTS.has(row.verdict as VerdictLabel) ? (
                      <VerdictBadge
                        label={row.verdict as VerdictLabel}
                        ruleFired={row.ruleFired}
                        showRule
                        showComputedInline={false}
                      />
                    ) : (
                      <div>
                        <span className="bd-pill tone-neutral !text-[11.5px]">{row.verdict}</span>
                        <div className="mt-1 text-[12px] text-[#9aa7b6]">{row.ruleFired}</div>
                      </div>
                    )}
                  </td>
                  <td className="bd-num whitespace-nowrap">
                    <div className="font-medium text-[#e8edf3]">
                      {row.apr7d !== null ? formatApr(row.apr7d) : DASH}
                    </div>
                    <div className="text-[11.5px] text-[#9aa7b6]">
                      live {row.aprLive !== null ? formatApr(row.aprLive) : DASH}
                    </div>
                  </td>
                  <td className="bd-num whitespace-nowrap text-[#e8edf3]">
                    {row.frictionBps !== null ? formatBps(row.frictionBps) : DASH}
                  </td>
                  <td className="bd-num whitespace-nowrap text-[12px] text-[#9aa7b6]">
                    <div>GT {row.gtScore !== null ? row.gtScore.toFixed(0) : DASH}</div>
                    <div>
                      Liq{' '}
                      {row.liquidationRisePct !== null
                        ? `+${fmtPct(row.liquidationRisePct, 1)}`
                        : DASH}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
