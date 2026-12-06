/**
 * Shared BasisDesk number & time formatters.
 * Every page must format figures through these helpers so values read identically everywhere.
 *
 * Conventions
 *  - Missing / non-finite values render as the em dash `—` (never `NaN`, never `0`).
 *  - `formatPct` / `formatApr` take DECIMAL FRACTIONS (0.1095 → "10.95%").
 *  - `formatPctPoints` takes values already expressed in percentage points (12.5 → "12.5%").
 *  - Timestamps are Unix epoch milliseconds.
 */

export const EM_DASH = '—';

type Nullish = number | null | undefined;

function isNum(value: Nullish): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function signOf(value: number, signed: boolean | undefined): string {
  if (value < 0) return '−';
  if (signed && value > 0) return '+';
  return '';
}

function groupInt(abs: number, fractionDigits: number): string {
  return abs.toLocaleString('en-US', {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });
}

export interface FormatUsdOptions {
  /** Fraction digits. Default: 2 (0 for |v| >= 100_000). */
  digits?: number;
  /** Prefix `+` for positive values. */
  signed?: boolean;
  /** Use compact notation for large values: $1.2M / $48.3K. */
  compact?: boolean;
}

/** Dollar amounts: `$1,234.56`, `−$12.40`, `+$231.08`. */
export function formatUsd(value: Nullish, options: FormatUsdOptions = {}): string {
  if (!isNum(value)) return EM_DASH;
  const abs = Math.abs(value);
  const sign = signOf(value, options.signed);

  if (options.compact && abs >= 10_000) {
    const units: Array<[number, string]> = [
      [1e12, 'T'],
      [1e9, 'B'],
      [1e6, 'M'],
      [1e3, 'K'],
    ];
    for (const [size, suffix] of units) {
      if (abs >= size) {
        return `${sign}$${(abs / size).toFixed(abs / size >= 100 ? 0 : 1)}${suffix}`;
      }
    }
  }

  const digits = options.digits ?? (abs >= 100_000 ? 0 : 2);
  const rounded = Number(abs.toFixed(digits));
  const effectiveSign = rounded === 0 ? '' : sign;
  return `${effectiveSign}$${groupInt(abs, digits)}`;
}

/**
 * Asset prices, with precision that scales for micro-prices:
 * `$178.42`, `$0.4123`, `$0.00000189` (BONK).
 */
export function formatPrice(value: Nullish): string {
  if (!isNum(value)) return EM_DASH;
  if (value === 0) return '$0.00';
  const abs = Math.abs(value);
  const sign = value < 0 ? '−' : '';

  if (abs >= 1000) return `${sign}$${groupInt(abs, 2)}`;
  if (abs >= 100) return `${sign}$${abs.toFixed(2)}`;
  if (abs >= 1) return `${sign}$${abs.toFixed(4)}`;

  // < $1: keep three significant digits, minimum four decimals.
  const magnitude = Math.floor(Math.log10(abs)); // e.g. 0.00000189 -> -6
  const decimals = Math.min(14, Math.max(4, -magnitude + 2));
  return `${sign}$${abs.toFixed(decimals)}`;
}

export interface FormatPctOptions {
  digits?: number;
  signed?: boolean;
}

/** Decimal fraction → percent string. `0.0512` → `5.12%`. */
export function formatPct(fraction: Nullish, options: FormatPctOptions = {}): string {
  if (!isNum(fraction)) return EM_DASH;
  return formatPctPoints(fraction * 100, options);
}

/** Percentage points → percent string. `12.5` → `12.5%`. */
export function formatPctPoints(points: Nullish, options: FormatPctOptions = {}): string {
  if (!isNum(points)) return EM_DASH;
  const digits = options.digits ?? 2;
  const rounded = Number(Math.abs(points).toFixed(digits));
  const sign = rounded === 0 ? '' : signOf(points, options.signed);
  return `${sign}${groupInt(Math.abs(points), digits)}%`;
}

/** Annualized funding / ROC from a decimal fraction. `0.1095` → `10.95%`. Signed by default. */
export function formatApr(fraction: Nullish, options: FormatPctOptions = {}): string {
  return formatPct(fraction, { digits: 2, signed: true, ...options });
}

/** Basis points. `12.4` → `12.4 bps`. */
export function formatBps(bps: Nullish, options: { digits?: number; signed?: boolean; unit?: boolean } = {}): string {
  if (!isNum(bps)) return EM_DASH;
  const digits = options.digits ?? 1;
  const rounded = Number(Math.abs(bps).toFixed(digits));
  const sign = rounded === 0 ? '' : signOf(bps, options.signed);
  const body = `${sign}${groupInt(Math.abs(bps), digits)}`;
  return options.unit === false ? body : `${body} bps`;
}

/** Day counts. `3.24` → `3.2d`; null (no breakeven) → `—`. */
export function formatDays(days: Nullish, options: { digits?: number } = {}): string {
  if (!isNum(days)) return EM_DASH;
  if (days > 365) return '>365d';
  return `${days.toFixed(options.digits ?? 1)}d`;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** `2026-12-06 17:36:25 UTC` */
export function formatTimestampUtc(ts: Nullish, options: { seconds?: boolean; date?: boolean } = {}): string {
  if (!isNum(ts) || ts <= 0) return EM_DASH;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return EM_DASH;
  const time = `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}${
    options.seconds === false ? '' : `:${pad2(d.getUTCSeconds())}`
  }`;
  if (options.date === false) return `${time} UTC`;
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${time} UTC`;
}

/** Local-time rendering (client only — depends on the viewer's timezone). */
export function formatTimestampLocal(ts: Nullish): string {
  if (!isNum(ts) || ts <= 0) return EM_DASH;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return EM_DASH;
  return d.toLocaleString('en-GB', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

/** Age from a duration in seconds. `75` → `1m 15s`. */
export function formatAgeSeconds(seconds: Nullish): string {
  if (!isNum(seconds)) return EM_DASH;
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${pad2(s % 60)}s`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ${pad2(Math.floor((s % 3600) / 60))}m`;
  return `${Math.floor(s / 86_400)}d ${Math.floor((s % 86_400) / 3600)}h`;
}

/** `Xs ago` style age relative to `nowMs` (defaults to the current time). */
export function formatRelativeAge(ts: Nullish, nowMs: number = Date.now()): string {
  if (!isNum(ts) || ts <= 0) return EM_DASH;
  const seconds = Math.max(0, (nowMs - ts) / 1000);
  return `${formatAgeSeconds(seconds)} ago`;
}

/** Whole-number counts with thousands separators. */
export function formatInt(value: Nullish): string {
  if (!isNum(value)) return EM_DASH;
  return value.toLocaleString('en-US', { maximumFractionDigits: 0 });
}

/** Leverage tier. `3` → `3x`. */
export function formatLeverage(leverage: number): string {
  return `${leverage}x`;
}

/** Standard USD sizes in segmented controls. `10000` → `$10,000`. */
export function formatSizeLabel(sizeUsd: number): string {
  return `$${sizeUsd.toLocaleString('en-US')}`;
}

/** Median of finite numbers, or null when empty. */
export function median(values: ReadonlyArray<number>): number | null {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}
