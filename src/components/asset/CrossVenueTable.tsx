import { fmtHourlyRate, fmtPct, fmtRawRate, fmtUtcMinute, DASH, isNum, signTone } from './format';
import type { MatrixVenueSnapshot, VenueId } from '@/lib/types';

interface CrossVenueTableProps {
  symbol: string;
  venues: Partial<Record<VenueId, MatrixVenueSnapshot>>;
}

const VENUE_ORDER: readonly { id: VenueId; label: string }[] = [
  { id: 'hyperliquid', label: 'Hyperliquid' },
  { id: 'binance', label: 'Binance' },
  { id: 'bybit', label: 'Bybit' },
];

function IntervalBadge({ hours }: { hours: number | null }) {
  if (hours === null) {
    return <span className="font-mono text-slate-600">{DASH}</span>;
  }
  const isHourly = hours === 1;
  return (
    <span
      className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[11px] tabular-nums ${
        isHourly
          ? 'border-white/[0.09] bg-white/[0.03] text-slate-300'
          : 'border-amber-400/30 bg-amber-400/10 text-amber-300'
      }`}
      title={isHourly ? 'Settles every hour' : `Settles every ${hours}h — rate must be divided by ${hours} to compare hourly`}
    >
      {hours}h
    </span>
  );
}

export function CrossVenueTable({ symbol, venues }: CrossVenueTableProps) {
  const rows = VENUE_ORDER.map(({ id, label }) => {
    const snap = venues[id];
    const cur = snap?.current ?? null;
    return { id, label, snap, cur };
  });

  const anyNonHourly = rows.some((r) => r.cur !== null && r.cur.intervalHours !== 1);

  return (
    <section
      aria-labelledby="cross-venue-title"
      className="rounded-xl border border-white/[0.07] bg-[#0E1118]"
    >
      <header className="border-b border-white/[0.07] px-5 py-4">
        <h2 id="cross-venue-title" className="text-sm font-semibold tracking-wide text-slate-100">
          Cross-Venue Normalized Funding
        </h2>
        <p className="mt-0.5 text-xs text-slate-500">
          {symbol} funding on each venue, converted to a common hourly basis: hourly = raw period rate ÷ interval hours.
        </p>
      </header>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead>
            <tr className="border-b border-white/[0.07] text-[11px] uppercase tracking-wider text-slate-500">
              <th scope="col" className="px-5 py-3 font-medium">Venue</th>
              <th scope="col" className="px-3 py-3 text-right font-medium">Raw Period Rate</th>
              <th scope="col" className="px-3 py-3 text-center font-medium">Interval</th>
              <th scope="col" className="px-3 py-3 text-right font-medium">Normalized Hourly</th>
              <th scope="col" className="px-3 py-3 text-right font-medium">Current APR</th>
              <th scope="col" className="px-5 py-3 text-right font-medium">7d Trailing Avg APR</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.05]">
            {rows.map(({ id, label, snap, cur }) => {
              const sampleCount = snap?.trailing7dSampleCount ?? 0;
              const trailingApr = isNum(snap?.trailing7dApr) ? snap.trailing7dApr * 100 : null;
              const curAprPct = cur ? cur.apr * 100 : null;
              return (
                <tr key={id} className="transition-colors duration-150 hover:bg-white/[0.02]">
                  <th scope="row" className="px-5 py-3.5 font-medium text-slate-200">
                    <div>{label}</div>
                    {cur && (
                      <div className="mt-0.5 font-mono text-[10px] font-normal tabular-nums text-slate-600">
                        {fmtUtcMinute(cur.ts)}
                      </div>
                    )}
                  </th>
                  <td className="px-3 py-3.5 text-right font-mono tabular-nums text-slate-300">
                    {cur ? fmtRawRate(cur.rawRatePerPeriod) : DASH}
                  </td>
                  <td className="px-3 py-3.5 text-center">
                    <IntervalBadge hours={cur ? cur.intervalHours : null} />
                  </td>
                  <td className="px-3 py-3.5 text-right font-mono tabular-nums text-slate-200">
                    {cur ? fmtHourlyRate(cur.hourlyRate) : DASH}
                  </td>
                  <td className={`px-3 py-3.5 text-right font-mono tabular-nums ${signTone(curAprPct)}`}>
                    {curAprPct === null ? DASH : fmtPct(curAprPct, 2)}
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    {trailingApr !== null && sampleCount > 0 ? (
                      <div>
                        <span className={`font-mono tabular-nums ${signTone(trailingApr)}`}>{fmtPct(trailingApr, 2)}</span>
                        <div className="font-mono text-[10px] tabular-nums text-slate-600">{sampleCount} prints</div>
                      </div>
                    ) : (
                      <span className="text-xs text-slate-600">{cur ? 'not tracked' : DASH}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <footer className="border-t border-white/[0.07] px-5 py-3 text-[11px] leading-relaxed text-slate-600">
        {anyNonHourly
          ? 'Amber intervals settle less often than hourly: a raw 8h rate is one-eighth as large per hour, so comparing raw period rates across venues overstates them. '
          : 'All reporting venues currently settle hourly. '}
        Venues without stored history show “not tracked” — no average is extrapolated.
      </footer>
    </section>
  );
}
