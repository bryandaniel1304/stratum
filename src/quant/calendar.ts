/**
 * Market session clock and listed-expiry calendar for the synthetic index.
 * Session: weekdays 14:30–21:00 UTC (09:30–16:00 ET). Expiries settle at 21:00 UTC.
 */
import { MS_PER_DAY, MS_PER_YEAR } from './types';

export const OPEN_UTC_MIN = 14 * 60 + 30;
export const CLOSE_UTC_MIN = 21 * 60;

export function isWeekday(ms: number): boolean {
  const d = new Date(ms).getUTCDay();
  return d !== 0 && d !== 6;
}

export function utcMinutes(ms: number): number {
  const d = new Date(ms);
  return d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
}

export function dayStart(ms: number): number {
  return Math.floor(ms / MS_PER_DAY) * MS_PER_DAY;
}

export function sessionOpenMs(dayMs: number): number {
  return dayStart(dayMs) + OPEN_UTC_MIN * 60_000;
}

export function sessionCloseMs(dayMs: number): number {
  return dayStart(dayMs) + CLOSE_UTC_MIN * 60_000;
}

export function inSession(ms: number): boolean {
  if (!isWeekday(ms)) return false;
  const m = utcMinutes(ms);
  return m >= OPEN_UTC_MIN && m < CLOSE_UTC_MIN;
}

/** Next session open strictly after `ms` (or the current one if before today's open). */
export function nextOpen(ms: number): number {
  let d = dayStart(ms);
  for (let i = 0; i < 10; i++) {
    const open = sessionOpenMs(d);
    if (open > ms && isWeekday(open)) return open;
    d += MS_PER_DAY;
  }
  return ms + MS_PER_DAY;
}

/** Most recent session open at or before `ms` (used to anchor the live clock). */
export function anchorSessionStart(ms: number): number {
  let d = dayStart(ms);
  for (let i = 0; i < 10; i++) {
    const open = sessionOpenMs(d);
    if (open <= ms && isWeekday(open)) return open + 20 * 60_000;
    d -= MS_PER_DAY;
  }
  return ms;
}

function thirdFriday(year: number, month: number): number {
  const first = Date.UTC(year, month, 1);
  const dow = new Date(first).getUTCDay();
  const firstFriday = 1 + ((5 - dow + 7) % 7);
  return Date.UTC(year, month, firstFriday + 14, 21, 0, 0);
}

export interface ListedExpiry {
  id: string;
  label: string;
  expiryMs: number;
  kind: 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'leap';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function expiryLabel(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)}`;
}

export function expiryId(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
}

/**
 * Listed expiries visible from `nowMs`: dailies (optional, next 4 sessions),
 * weeklies (next 5 Fridays), monthlies (next 7 third-Fridays), then quarterly
 * out to ~2 years. Deduplicated and sorted.
 */
export function listExpiries(nowMs: number, includeDailies: boolean): ListedExpiry[] {
  const out = new Map<number, ListedExpiry>();
  const add = (ms: number, kind: ListedExpiry['kind']): void => {
    if (ms <= nowMs) return;
    if (!out.has(ms)) out.set(ms, { id: expiryId(ms), label: expiryLabel(ms), expiryMs: ms, kind });
  };
  let d = dayStart(nowMs);
  if (includeDailies) {
    let count = 0;
    for (let i = 0; i < 10 && count < 4; i++) {
      const close = sessionCloseMs(d + i * MS_PER_DAY);
      if (isWeekday(close) && close > nowMs) {
        add(close, 'daily');
        count++;
      }
    }
  }
  let fridays = 0;
  for (let i = 0; i < 60 && fridays < 5; i++) {
    const day = d + i * MS_PER_DAY;
    if (new Date(day).getUTCDay() === 5) {
      const close = sessionCloseMs(day);
      if (close > nowMs) {
        add(close, 'weekly');
        fridays++;
      }
    }
  }
  const now = new Date(nowMs);
  let y = now.getUTCFullYear();
  let m = now.getUTCMonth();
  let months = 0;
  for (let i = 0; i < 30 && months < 7; i++) {
    const tf = thirdFriday(y, m);
    if (tf > nowMs) {
      add(tf, 'monthly');
      months++;
    }
    m++;
    if (m > 11) {
      m = 0;
      y++;
    }
  }
  for (let i = 0; i < 12; i++) {
    const tf = thirdFriday(y, m);
    if ([2, 5, 8, 11].includes(m) && (tf - nowMs) / MS_PER_YEAR <= 2.05) add(tf, (tf - nowMs) / MS_PER_YEAR > 1 ? 'leap' : 'quarterly');
    m++;
    if (m > 11) {
      m = 0;
      y++;
    }
  }
  return [...out.values()].sort((a, b) => a.expiryMs - b.expiryMs);
}

export function yearsBetween(fromMs: number, toMs: number): number {
  return (toMs - fromMs) / MS_PER_YEAR;
}

/** ET wall-clock string for a UTC instant (EST, UTC−5). */
export function etClock(ms: number): string {
  const d = new Date(ms - 5 * 3600_000);
  const dd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()];
  return `${dd} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}  ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} ET`;
}
