/** Number and time formatting for the instrument. Negative numbers use a true minus sign. */
const MINUS = '−';
const cache = new Map<string, Intl.NumberFormat>();

function nf(dp: number, grouping = true): Intl.NumberFormat {
  const key = `${dp}:${grouping}`;
  let f = cache.get(key);
  if (!f) {
    f = new Intl.NumberFormat('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp, useGrouping: grouping });
    cache.set(key, f);
  }
  return f;
}

export function num(x: number, dp = 2): string {
  if (!Number.isFinite(x)) return '—';
  const s = nf(dp).format(Math.abs(x));
  return x < 0 && s !== nf(dp).format(0) ? MINUS + s : s;
}

export function signed(x: number, dp = 2): string {
  if (!Number.isFinite(x)) return '—';
  const s = nf(dp).format(Math.abs(x));
  if (s === nf(dp).format(0)) return s;
  return (x > 0 ? '+' : MINUS) + s;
}

export const pct = (x: number, dp = 1): string => `${num(x * 100, dp)}%`;
export const spct = (x: number, dp = 1): string => `${signed(x * 100, dp)}%`;
/** Implied vol as a percentage. */
export const vol = (x: number, dp = 1): string => `${num(x * 100, dp)}%`;
/** Vol-point change. */
export const volPts = (x: number, dp = 1): string => `${signed(x * 100, dp)} vp`;

function compact(a: number): string {
  if (a >= 1e12) return `${nf(2).format(a / 1e12)}tn`;
  if (a >= 1e9) return `${nf(2).format(a / 1e9)}bn`;
  if (a >= 1e6) return `${nf(2).format(a / 1e6)}m`;
  if (a >= 1e4) return `${nf(1).format(a / 1e3)}k`;
  return nf(0).format(a);
}

export function usd(x: number): string {
  if (!Number.isFinite(x)) return '—';
  return `${x < 0 ? MINUS : ''}$${compact(Math.abs(x))}`;
}

export function susd(x: number): string {
  if (!Number.isFinite(x)) return '—';
  const c = compact(Math.abs(x));
  if (c === '0') return '$0';
  return `${x > 0 ? '+' : x < 0 ? MINUS : ''}$${c}`;
}

export function money(x: number, dp = 0): string {
  if (!Number.isFinite(x)) return '—';
  return `${x < 0 ? MINUS : ''}$${nf(dp).format(Math.abs(x))}`;
}

export function smoney(x: number, dp = 0): string {
  if (!Number.isFinite(x)) return '—';
  const s = nf(dp).format(Math.abs(x));
  if (s === nf(dp).format(0)) return `$${s}`;
  return `${x > 0 ? '+' : MINUS}$${s}`;
}

export function compactNum(x: number): string {
  if (!Number.isFinite(x)) return '—';
  return `${x < 0 ? MINUS : ''}${compact(Math.abs(x))}`;
}

export function strike(K: number): string {
  return Number.isInteger(K) ? nf(0).format(K) : nf(K < 100 ? 2 : 1).format(K);
}

export function spot(x: number): string {
  return num(x, x >= 10_000 ? 1 : 2);
}

export function dte(days: number): string {
  if (!Number.isFinite(days)) return '—';
  if (days < 1) return `${Math.max(0, Math.round(days * 24))}h`;
  return `${nf(days < 10 ? 1 : 0).format(days)}d`;
}

/** Greek with adaptive precision. */
export function greek(x: number): string {
  const a = Math.abs(x);
  if (a >= 1000) return signed(x, 0);
  if (a >= 10) return signed(x, 1);
  if (a >= 0.1) return signed(x, 2);
  return signed(x, 4);
}

export function utcClock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}:${String(d.getUTCSeconds()).padStart(2, '0')} UTC`;
}

/** HH:MM:SS in UTC, matching the top-bar clock. */
export function shortTime(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}:${String(d.getUTCSeconds()).padStart(2, '0')}`;
}

const DAY_MS = 86_400_000;

/**
 * Calendar ticks for an epoch-ms range: UTC midnights every 1, 2, 7 or 14 days, or month starts
 * every 1, 2, 3, 6 or 12 months, whichever lands closest to `count` ticks.
 */
export function timeTicks(t0: number, t1: number, count = 4): number[] {
  if (!(t1 > t0)) return [t0];
  const target = (t1 - t0) / Math.max(count, 1);
  const days = [1, 2, 7, 14].find((d) => d * DAY_MS >= target * 0.75);
  const out: number[] = [];
  if (days) {
    const step = days * DAY_MS;
    for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) out.push(t);
    return out;
  }
  const months = [1, 2, 3, 6, 12].find((m) => m * 30.44 * DAY_MS >= target * 0.75) ?? 12;
  const d = new Date(t0);
  let y = d.getUTCFullYear();
  let m = Math.ceil((d.getUTCMonth() + (d.getUTCDate() > 1 || t0 % DAY_MS ? 1 : 0)) / months) * months;
  for (;;) {
    const t = Date.UTC(y + Math.floor(m / 12), m % 12, 1);
    if (t > t1) break;
    out.push(t);
    m += months;
    if (m >= 12 * 400) break;
  }
  return out;
}

/** Nice axis ticks covering [lo, hi]. */
export function niceTicks(lo: number, hi: number, count = 5): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / Math.max(count, 1);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm >= 5 ? 10 : norm >= 2 ? 5 : norm >= 1 ? 2 : 1) * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}
