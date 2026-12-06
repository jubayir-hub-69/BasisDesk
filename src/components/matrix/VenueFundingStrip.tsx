import type { MatrixVenueSnapshot, VenueId } from '@/lib/types';
import {
  formatApr,
  formatPct,
  formatTimestampUtc,
} from '@/components/shell';

const VENUES: ReadonlyArray<{ id: VenueId; short: string; name: string }> = [
  { id: 'hyperliquid', short: 'HL', name: 'Hyperliquid' },
  { id: 'binance', short: 'BIN', name: 'Binance' },
  { id: 'bybit', short: 'BYB', name: 'Bybit' },
];

export interface VenueFundingStripProps {
  venues: Partial<Record<VenueId, MatrixVenueSnapshot>> | undefined;
}

function rateToneClass(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate) || Math.abs(rate) < 1e-12) {
    return 'text-ink-3';
  }
  return rate > 0 ? 'text-pos' : 'text-neg';
}

function buildTooltip(name: string, snapshot: MatrixVenueSnapshot | undefined): string {
  const current = snapshot?.current;
  if (!current) {
    return `${name}: live funding unavailable`;
  }
  const interval = `${current.intervalHours}h`;
  const hourly = formatPct(current.hourlyRate, { digits: 4, signed: true });
  const rawPeriod = formatPct(current.rawRatePerPeriod, { digits: 4, signed: true });
  const apr = formatApr(current.apr);
  const ts = formatTimestampUtc(current.ts);
  return `${name} (${interval} interval) · ${apr} APR · ${hourly}/h (raw ${rawPeriod}/${interval}) · ${ts}`;
}

/**
 * Compact cross-venue normalized funding comparison strip (`HL 1h`, `BIN 4h/8h`, `BYB 4h/8h`).
 * Uses each venue's verified settlement interval from the live snapshot — never assumed.
 */
export function VenueFundingStrip({ venues }: VenueFundingStripProps) {
  return (
    <div
      className="mt-2 flex flex-wrap items-center gap-1"
      aria-label="Cross-venue normalized current funding APR"
    >
      {VENUES.map(({ id, short, name }) => {
        const snapshot = venues?.[id];
        const current = snapshot?.current ?? null;
        const intervalTag = current ? `${current.intervalHours}h` : null;
        const apr = current ? current.apr : null;

        return (
          <span
            key={id}
            title={buildTooltip(name, snapshot)}
            className="inline-flex items-center gap-1 rounded border border-white/[0.06] bg-white/[0.02] px-1.5 py-0.5 font-mono text-[10.5px] leading-none tabular-nums"
          >
            <span className="text-ink-3">
              {short}
              {intervalTag ? ` ${intervalTag}` : ''}
            </span>
            <span className={`font-medium ${rateToneClass(apr)}`}>
              {formatApr(apr, { digits: 1 })}
            </span>
          </span>
        );
      })}
    </div>
  );
}
