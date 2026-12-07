import {
  EM_DASH,
  formatAgeSeconds,
  formatApr,
  formatBps,
  formatDays,
  formatInt,
  formatPct,
  formatPctPoints,
  formatPrice,
  formatRelativeAge,
  formatTimestampLocal,
  formatTimestampUtc,
  formatUsd,
} from '@/components/shell/formatters';

/**
 * Shared formatting bridge for Asset Detail & Paper Trading surfaces.
 * Delegates canonical USD, price, bps, APR, and timestamp formatting to
 * `@/components/shell/formatters` so figures read identically across every view.
 */

export const DASH = EM_DASH;

export {
  formatAgeSeconds,
  formatApr,
  formatBps,
  formatDays,
  formatInt,
  formatPct,
  formatPctPoints,
  formatPrice,
  formatRelativeAge,
  formatTimestampLocal,
  formatTimestampUtc,
  formatUsd,
};

export function isNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function fmtUsd(value: number | null | undefined, digits = 2): string {
  return formatUsd(value, { digits });
}

export function fmtSignedUsd(value: number | null | undefined, digits = 2): string {
  return formatUsd(value, { digits, signed: true });
}

export function fmtUsdCompact(value: number | null | undefined): string {
  return formatUsd(value, { compact: true });
}

export function fmtPrice(value: number | null | undefined): string {
  return formatPrice(value);
}

/** Token quantity with adaptive precision (`1,234.5678`). */
export function fmtQty(value: number | null | undefined): string {
  if (!isNum(value)) return DASH;
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : abs >= 0.001 ? 6 : 8;
  return value.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
  });
}

export function fmtPctFromFraction(fraction: number | null | undefined, digits = 2): string {
  return formatPct(fraction, { digits });
}

export function fmtPct(points: number | null | undefined, digits = 2): string {
  return formatPctPoints(points, { digits });
}

export function fmtSignedPct(points: number | null | undefined, digits = 2): string {
  return formatPctPoints(points, { digits, signed: true });
}

export function fmtSignedPctFromFraction(fraction: number | null | undefined, digits = 2): string {
  return formatPct(fraction, { digits, signed: true });
}

export function fmtBps(value: number | null | undefined, digits = 2): string {
  return formatBps(value, { digits });
}

export function fmtSignedBps(value: number | null | undefined, digits = 2): string {
  return formatBps(value, { digits, signed: true });
}

export function fmtDays(value: number | null | undefined): string {
  return formatDays(value);
}

/** Hourly funding fraction -> `0.001250%/h` */
export function fmtHourlyRate(fraction: number | null | undefined): string {
  if (!isNum(fraction)) return DASH;
  const pct = fraction * 100;
  const sign = pct < 0 ? '−' : '';
  return `${sign}${Math.abs(pct).toFixed(6)}%/h`;
}

/** Raw per-period funding fraction -> `0.010000%` */
export function fmtRawRate(fraction: number | null | undefined): string {
  if (!isNum(fraction)) return DASH;
  const pct = fraction * 100;
  const sign = pct < 0 ? '−' : '';
  return `${sign}${Math.abs(pct).toFixed(6)}%`;
}

export function fmtUtcDateTime(ts: number | null | undefined): string {
  return formatTimestampUtc(ts, { seconds: true });
}

export function fmtUtcMinute(ts: number | null | undefined): string {
  return formatTimestampUtc(ts, { seconds: false });
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `Dec 06` (UTC) */
export function fmtUtcDay(ts: number): string {
  const d = new Date(ts);
  return `${MONTHS[d.getUTCMonth()]} ${pad2(d.getUTCDate())}`;
}

export function fmtAgeSeconds(seconds: number | null | undefined): string {
  return formatAgeSeconds(seconds);
}

/** Strict palette semantic text color (`#34d399` good, `#fbbf24` warn, `#e8edf3` zero, `#9aa7b6` missing). */
export function signTone(value: number | null | undefined): string {
  if (!isNum(value)) return 'text-[#9aa7b6]';
  if (value === 0) return 'text-[#e8edf3]';
  return value > 0 ? 'text-[#34d399]' : 'text-[#fbbf24]';
}

/** Convert a raw integer-string token amount to a decimal quantity. */
export function rawAmountToDecimal(raw: string | null | undefined, decimals: number): number | null {
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return n / 10 ** decimals;
}
