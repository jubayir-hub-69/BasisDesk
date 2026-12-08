import { fmtHourlyRate, fmtPct, fmtRawRate, fmtUtcMinute, DASH, isNum, signTone } from './format';
import type { MatrixVenueSnapshot, VenueId } from '@/lib/types';

interface CrossVenueTableProps {
  symbol: string;
  venues: Partial<Record<VenueId, MatrixVenueSnapshot>>;
}

const VENUE_ORDER: readonly { id: VenueId; label: string }[] = [
  { id: 'hyperliquid', label: 'Hyperliquid' },
  { id: 'pacifica', label: 'Pacifica (Solana)' },
  { id: 'binance', label: 'Binance' },
  { id: 'bybit', label: 'Bybit' },
];

function IntervalBadge({ hours }: { hours: number | null }) {
  if (hours === null) {
    return <span className="text-[#9aa7b6]">{DASH}</span>;
  }
  const isHourly = hours === 1;
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[12px] font-semibold tabular-nums ${
        isHourly
          ? 'bg-[#1b2a3d] text-[#e8edf3]'
          : 'bg-[#241d0c] text-[#fcd679]'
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
      className="overflow-hidden rounded-[14px] border border-[#1f2733] bg-[#121821]"
    >
      <header className="border-b border-[#1f2733] px-6 py-5">
        <h2 id="cross-venue-title" className="text-[18px] font-bold text-[#e8edf3]">
          Cross-venue normalized funding
        </h2>
        <p className="mt-1 text-[13px] text-[#9aa7b6]">
          {symbol} funding on each venue, converted to a common hourly basis: hourly = raw period rate ÷ interval hours.
        </p>
      </header>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[680px] text-left text-[14px]">
          <thead>
            <tr className="border-b border-[#1f2733] text-[12px] font-medium text-[#9aa7b6]">
              <th scope="col" className="px-6 py-3 font-medium">Venue</th>
              <th scope="col" className="px-3 py-3 text-right font-medium">Raw period rate</th>
              <th scope="col" className="px-3 py-3 text-center font-medium">Interval</th>
              <th scope="col" className="px-3 py-3 text-right font-medium">Normalized hourly</th>
              <th scope="col" className="px-3 py-3 text-right font-medium">Current APR</th>
              <th scope="col" className="px-6 py-3 text-right font-medium">7d average APR</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1f2733] tabular-nums">
            {rows.map(({ id, label, snap, cur }) => {
              const sampleCount = snap?.trailing7dSampleCount ?? 0;
              const trailingApr = isNum(snap?.trailing7dApr) ? snap.trailing7dApr * 100 : null;
              const curAprPct = cur ? cur.apr * 100 : null;
              return (
                <tr key={id} className="transition-colors hover:bg-[#0b0f14]/60">
                  <th scope="row" className="px-6 py-4 font-semibold text-[#e8edf3]">
                    <div>{label}</div>
                    {cur && (
                      <div className="mt-0.5 text-[12px] font-normal tabular-nums text-[#9aa7b6]">
                        {fmtUtcMinute(cur.ts)}
                        {id === 'bybit'
                          ? ' · Funding-only (HL feed)'
                          : id === 'pacifica'
                            ? ' · Solana-native perp DEX (CoinGecko Pro)'
                            : ''}
                      </div>
                    )}
                  </th>
                  <td className="px-3 py-4 text-right text-[#e8edf3]">
                    {cur ? fmtRawRate(cur.rawRatePerPeriod) : DASH}
                  </td>
                  <td className="px-3 py-4 text-center">
                    <IntervalBadge hours={cur ? cur.intervalHours : null} />
                  </td>
                  <td className="px-3 py-4 text-right font-medium text-[#e8edf3]">
                    {cur ? fmtHourlyRate(cur.hourlyRate) : DASH}
                  </td>
                  <td className={`px-3 py-4 text-right font-semibold ${signTone(curAprPct)}`}>
                    {curAprPct === null ? DASH : fmtPct(curAprPct, 2)}
                  </td>
                  <td className="px-6 py-4 text-right">
                    {trailingApr !== null && sampleCount > 0 ? (
                      <div>
                        <span className={`font-semibold ${signTone(trailingApr)}`}>{fmtPct(trailingApr, 2)}</span>
                        <div className="text-[12px] text-[#9aa7b6]">
                          {sampleCount} {id === 'hyperliquid' ? 'hourly prints' : 'snapshots'}
                        </div>
                      </div>
                    ) : (
                      <span className="text-[13px] text-[#9aa7b6]">
                        {cur ? 'Accumulating snapshots' : DASH}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <footer className="border-t border-[#1f2733] px-6 py-3.5 text-[12px] leading-relaxed text-[#9aa7b6]">
        {anyNonHourly
          ? 'Amber intervals settle less often than hourly: a raw 8h rate is one-eighth as large per hour, so comparing raw period rates across venues overstates them. '
          : 'All reporting venues currently settle hourly. '}
        Hyperliquid 7d averages come from settled 1h history; Pacifica (Solana-native perp DEX via
        CoinGecko Pro), Binance, and Bybit 7d averages aggregate stored Turso snapshots as history
        accumulates (never extrapolated). Bybit is tracked as a funding-only comparison benchmark
        via Hyperliquid predictedFundings (Drift&apos;s legacy `data.api.drift.trade` returned
        NXDOMAIN during live verification; Pacifica provides active Solana-native 1h perp funding).
      </footer>
    </section>
  );
}
