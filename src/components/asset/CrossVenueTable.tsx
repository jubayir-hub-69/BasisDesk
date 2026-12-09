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
    return <span className="text-ink-2">{DASH}</span>;
  }
  const isHourly = hours === 1;
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[12px] font-semibold tabular-nums ${
        isHourly
          ? 'bg-raised text-ink'
          : 'bg-warn-bg text-warn-ink'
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
      className="overflow-hidden rounded-[14px] border border-line bg-surface"
    >
      <header className="border-b border-line px-4 py-4 sm:px-6 sm:py-5">
        <h2 id="cross-venue-title" className="text-[18px] font-bold text-ink">
          Cross-venue normalized funding
        </h2>
        <p className="mt-1 text-[13px] text-ink-2">
          {symbol} funding on each venue, converted to a common hourly basis: hourly = raw period rate ÷ interval hours.
        </p>
      </header>

      {/* Mobile stacked venue cards (0px horizontal scroll) */}
      <div className="divide-y divide-line md:hidden">
        {rows.map(({ id, label, snap, cur }) => {
          const sampleCount = snap?.trailing7dSampleCount ?? 0;
          const trailingApr = isNum(snap?.trailing7dApr) ? snap.trailing7dApr * 100 : null;
          const curAprPct = cur ? cur.apr * 100 : null;
          return (
            <div key={id} className="px-4 py-3.5 tabular-nums">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[15px] font-semibold text-ink">{label}</div>
                  {cur ? (
                    <div className="mt-0.5 text-[11.5px] text-ink-2">
                      {fmtUtcMinute(cur.ts)}
                      {id === 'bybit'
                        ? ' · Funding-only (HL feed)'
                        : id === 'pacifica'
                          ? ' · Solana perp DEX (CoinGecko Pro)'
                          : ''}
                    </div>
                  ) : null}
                </div>
                <IntervalBadge hours={cur ? cur.intervalHours : null} />
              </div>

              <dl className="mt-2.5 grid grid-cols-2 gap-2 rounded-[9px] border border-line bg-canvas p-2.5 text-[12px]">
                <div>
                  <dt className="text-[11px] text-ink-2">Current APR</dt>
                  <dd className={`mt-0.5 text-[13.5px] font-semibold ${signTone(curAprPct)}`}>
                    {curAprPct === null ? DASH : fmtPct(curAprPct, 2)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-ink-2">7d average APR</dt>
                  <dd className="mt-0.5">
                    {trailingApr !== null && sampleCount > 0 ? (
                      <>
                        <span className={`text-[13.5px] font-semibold ${signTone(trailingApr)}`}>
                          {fmtPct(trailingApr, 2)}
                        </span>
                        <div className="text-[10.5px] text-ink-2">
                          {sampleCount} {id === 'hyperliquid' ? 'hourly prints' : 'snapshots'}
                        </div>
                      </>
                    ) : (
                      <span className="text-[12px] text-ink-2">
                        {cur ? 'Accumulating' : DASH}
                      </span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-ink-2">Raw period rate</dt>
                  <dd className="mt-0.5 font-medium text-ink">
                    {cur ? fmtRawRate(cur.rawRatePerPeriod) : DASH}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-ink-2">Normalized hourly</dt>
                  <dd className="mt-0.5 font-medium text-ink">
                    {cur ? fmtHourlyRate(cur.hourlyRate) : DASH}
                  </dd>
                </div>
              </dl>
            </div>
          );
        })}
      </div>

      {/* Desktop 6-column venue comparison table */}
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[680px] text-left text-[14px]">
          <thead>
            <tr className="border-b border-line text-[12px] font-medium text-ink-2">
              <th scope="col" className="px-6 py-3 font-medium">Venue</th>
              <th scope="col" className="px-3 py-3 text-right font-medium">Raw period rate</th>
              <th scope="col" className="px-3 py-3 text-center font-medium">Interval</th>
              <th scope="col" className="px-3 py-3 text-right font-medium">Normalized hourly</th>
              <th scope="col" className="px-3 py-3 text-right font-medium">Current APR</th>
              <th scope="col" className="px-6 py-3 text-right font-medium">7d average APR</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line tabular-nums">
            {rows.map(({ id, label, snap, cur }) => {
              const sampleCount = snap?.trailing7dSampleCount ?? 0;
              const trailingApr = isNum(snap?.trailing7dApr) ? snap.trailing7dApr * 100 : null;
              const curAprPct = cur ? cur.apr * 100 : null;
              return (
                <tr key={id} className="transition-colors hover:bg-canvas/60">
                  <th scope="row" className="px-6 py-4 font-semibold text-ink">
                    <div>{label}</div>
                    {cur && (
                      <div className="mt-0.5 text-[12px] font-normal tabular-nums text-ink-2">
                        {fmtUtcMinute(cur.ts)}
                        {id === 'bybit'
                          ? ' · Funding-only (HL feed)'
                          : id === 'pacifica'
                            ? ' · Solana-native perp DEX (CoinGecko Pro)'
                            : ''}
                      </div>
                    )}
                  </th>
                  <td className="px-3 py-4 text-right text-ink">
                    {cur ? fmtRawRate(cur.rawRatePerPeriod) : DASH}
                  </td>
                  <td className="px-3 py-4 text-center">
                    <IntervalBadge hours={cur ? cur.intervalHours : null} />
                  </td>
                  <td className="px-3 py-4 text-right font-medium text-ink">
                    {cur ? fmtHourlyRate(cur.hourlyRate) : DASH}
                  </td>
                  <td className={`px-3 py-4 text-right font-semibold ${signTone(curAprPct)}`}>
                    {curAprPct === null ? DASH : fmtPct(curAprPct, 2)}
                  </td>
                  <td className="px-6 py-4 text-right">
                    {trailingApr !== null && sampleCount > 0 ? (
                      <div>
                        <span className={`font-semibold ${signTone(trailingApr)}`}>{fmtPct(trailingApr, 2)}</span>
                        <div className="text-[12px] text-ink-2">
                          {sampleCount} {id === 'hyperliquid' ? 'hourly prints' : 'snapshots'}
                        </div>
                      </div>
                    ) : (
                      <span className="text-[13px] text-ink-2">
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

      <footer className="border-t border-line px-4 py-3.5 text-[12px] leading-relaxed text-ink-2 sm:px-6">
        {anyNonHourly
          ? 'Amber intervals settle less often than hourly: a raw 8h rate is one-eighth as large per hour, so comparing raw period rates across venues overstates them. '
          : 'All reporting venues currently settle hourly. '}
        Hyperliquid 7d averages come from settled 1h history; Pacifica (Solana-native perp DEX via
        CoinGecko Pro), Binance, and Bybit 7d averages aggregate stored Turso snapshots as history
        accumulates (never extrapolated). Bybit is tracked as a funding-only comparison benchmark
        via Hyperliquid predictedFundings (Drift&apos;s legacy{' '}
        <code className="rounded bg-canvas px-1 py-0.5 font-mono text-[11.5px] text-ink">
          data.api.drift.trade
        </code>{' '}
        returned NXDOMAIN during live verification; Pacifica provides active Solana-native 1h perp
        funding).
      </footer>
    </section>
  );
}
