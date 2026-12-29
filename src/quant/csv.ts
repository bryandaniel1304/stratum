/**
 * CSV option-chain import. Accepts one snapshot or a time series of chains.
 * Recognised headers (case-insensitive, aliases in brackets):
 *   timestamp [time, date, quote_datetime, quote_date]
 *   underlying [underlying_price, spot, underlying_last, index_price]
 *   expiry [expiration, expiration_date, expiry_date, exp]
 *   strike, type [right, option_type, call_put, cp], bid, ask,
 *   iv [implied_volatility, mark_iv, impliedvol], oi [open_interest], volume, mark [mid, last]
 * IV may be decimal (0.18) or percent (18). Rows without IV are solved from mid.
 */
import { bsmGreeks, type OptionRight } from './bsm';
import { expiryId, expiryLabel } from './calendar';
import { solveIV } from './ivSolver';
import { MS_PER_DAY, MS_PER_YEAR, type ExpirySlice, type MarketSnapshot, type OptionQuote } from './types';

export interface CsvRow {
  t: number;
  spot: number;
  expiryMs: number;
  strike: number;
  right: OptionRight;
  bid: number;
  ask: number;
  mark: number;
  iv: number | null;
  oi: number;
  volume: number;
}

export interface CsvParseResult {
  rows: CsvRow[];
  warnings: string[];
  timestamps: number;
}

const ALIASES: Record<string, string[]> = {
  timestamp: ['timestamp', 'time', 'date', 'quote_datetime', 'quote_date', 'datetime'],
  underlying: ['underlying', 'underlying_price', 'spot', 'underlying_last', 'index_price', 'active_underlying_price'],
  expiry: ['expiry', 'expiration', 'expiration_date', 'expiry_date', 'exp', 'expirationdate'],
  strike: ['strike', 'strike_price'],
  type: ['type', 'right', 'option_type', 'call_put', 'cp', 'putcall'],
  bid: ['bid', 'bid_price'],
  ask: ['ask', 'ask_price', 'offer'],
  iv: ['iv', 'implied_volatility', 'mark_iv', 'impliedvol', 'impl_vol'],
  oi: ['oi', 'open_interest', 'openinterest'],
  volume: ['volume', 'vol', 'trade_volume'],
  mark: ['mark', 'mid', 'last', 'price', 'mark_price'],
};

function splitLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (inQ && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else inQ = !inQ;
    } else if (c === delim && !inQ) {
      out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

function parseDate(s: string): number {
  if (!s) return Number.NaN;
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    return s.length === 10 ? n * 1000 : n;
  }
  if (/^\d{8}$/.test(s)) return Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)), 21);
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T21:00:00Z` : s.includes('T') || s.endsWith('Z') ? s : s.replace(' ', 'T') + 'Z';
  return Date.parse(iso);
}

export function parseChainCsv(text: string): CsvParseResult {
  const warnings: string[] = [];
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return { rows: [], warnings: ['The file has no data rows.'], timestamps: 0 };
  const delim = (lines[0].match(/;/g)?.length ?? 0) > (lines[0].match(/,/g)?.length ?? 0) ? ';' : lines[0].includes('\t') ? '\t' : ',';
  const header = splitLine(lines[0], delim).map((h) => h.toLowerCase().replace(/[^a-z0-9_]/g, ''));
  const col: Record<string, number> = {};
  for (const [key, names] of Object.entries(ALIASES)) {
    const idx = header.findIndex((h) => names.includes(h));
    if (idx >= 0) col[key] = idx;
  }
  const required = ['expiry', 'strike', 'type'];
  const missing = required.filter((r) => col[r] === undefined);
  if (missing.length) return { rows: [], warnings: [`Missing required column(s): ${missing.join(', ')}.`], timestamps: 0 };
  if (col.underlying === undefined) warnings.push('No underlying price column; spot is inferred from put–call parity.');
  if (col.bid === undefined && col.mark === undefined && col.iv === undefined) {
    return { rows: [], warnings: ['Need at least one of bid/ask, mark or iv columns.'], timestamps: 0 };
  }
  const rows: CsvRow[] = [];
  let skipped = 0;
  const now = Date.UTC(2026, 0, 2, 15);
  for (let i = 1; i < lines.length; i++) {
    const f = splitLine(lines[i], delim);
    const get = (k: string): string => (col[k] !== undefined ? f[col[k]] ?? '' : '');
    const num = (k: string): number => {
      const v = get(k);
      return v === '' ? Number.NaN : Number(v);
    };
    const t = col.timestamp !== undefined ? parseDate(get('timestamp')) : now;
    const expiryMs = parseDate(get('expiry'));
    const strike = num('strike');
    const ty = get('type').toUpperCase();
    const right: OptionRight | null = ty.startsWith('C') ? 'C' : ty.startsWith('P') ? 'P' : null;
    if (!Number.isFinite(t) || !Number.isFinite(expiryMs) || !(strike > 0) || !right) {
      skipped++;
      continue;
    }
    const bid = num('bid');
    const ask = num('ask');
    let mark = num('mark');
    if (!Number.isFinite(mark) && Number.isFinite(bid) && Number.isFinite(ask)) mark = 0.5 * (bid + ask);
    let iv = num('iv');
    if (Number.isFinite(iv) && iv > 3) iv /= 100;
    rows.push({
      t,
      spot: num('underlying'),
      expiryMs,
      strike,
      right,
      bid: Number.isFinite(bid) ? bid : Number.NaN,
      ask: Number.isFinite(ask) ? ask : Number.NaN,
      mark,
      iv: Number.isFinite(iv) && iv > 0 ? iv : null,
      oi: Number.isFinite(num('oi')) ? num('oi') : 0,
      volume: Number.isFinite(num('volume')) ? num('volume') : 0,
    });
  }
  if (skipped) warnings.push(`${skipped} row(s) skipped: unreadable date, strike or type.`);
  // Infer spot from parity where missing.
  const byT = new Map<number, CsvRow[]>();
  for (const r of rows) {
    const g = byT.get(r.t);
    if (g) g.push(r);
    else byT.set(r.t, [r]);
  }
  for (const group of byT.values()) {
    if (group.every((r) => Number.isFinite(r.spot))) continue;
    const s = inferSpot(group);
    for (const r of group) if (!Number.isFinite(r.spot)) r.spot = s;
  }
  return { rows, warnings, timestamps: byT.size };
}

function inferSpot(rows: CsvRow[]): number {
  // C − P ≈ S − K at the strike nearest the money in the nearest expiry (r ≈ q ≈ 0).
  const exp = Math.min(...rows.map((r) => r.expiryMs));
  const near = rows.filter((r) => r.expiryMs === exp && Number.isFinite(r.mark));
  let best = Number.NaN;
  let bd = Infinity;
  for (const c of near.filter((r) => r.right === 'C')) {
    const p = near.find((r) => r.right === 'P' && r.strike === c.strike);
    if (!p) continue;
    const d = Math.abs(c.mark - p.mark);
    if (d < bd) {
      bd = d;
      best = c.strike + c.mark - p.mark;
    }
  }
  return Number.isFinite(best) ? best : rows[0].strike;
}

/** Fills missing IVs by solving from mid (r = q = 0, Black-style). */
export function rowIv(r: CsvRow): number {
  if (r.iv !== null) return r.iv;
  const T = (r.expiryMs - r.t) / MS_PER_YEAR;
  if (!(T > 0) || !Number.isFinite(r.mark)) return 0;
  const res = solveIV(r.mark, r.spot, r.strike, T, 0, 0, r.right);
  r.iv = res.ok ? res.iv : 0;
  return r.iv;
}

/** Builds a static snapshot from the rows at one timestamp (default: the last). */
export function snapshotFromRows(rows: CsvRow[], at?: number): MarketSnapshot | null {
  if (!rows.length) return null;
  const t = at ?? Math.max(...rows.map((r) => r.t));
  const g = rows.filter((r) => r.t === t);
  const spot = g[0].spot;
  const byExp = new Map<number, CsvRow[]>();
  for (const r of g) {
    if (r.expiryMs <= t) continue;
    const list = byExp.get(r.expiryMs);
    if (list) list.push(r);
    else byExp.set(r.expiryMs, [r]);
  }
  const expiries: ExpirySlice[] = [];
  for (const [ms, list] of [...byExp.entries()].sort((a, b) => a[0] - b[0])) {
    const T = (ms - t) / MS_PER_YEAR;
    const quotes: OptionQuote[] = [];
    for (const r of list) {
      const iv = rowIv(r);
      if (!(iv > 0)) continue;
      const gk = bsmGreeks(spot, r.strike, T, 0, 0, iv, r.right);
      const mark = Number.isFinite(r.mark) ? r.mark : gk.price;
      quotes.push({
        id: `CSV-${expiryId(ms)}-${r.strike}-${r.right}`,
        expiryId: expiryId(ms),
        strike: r.strike,
        right: r.right,
        bid: Number.isFinite(r.bid) ? r.bid : mark * 0.98,
        ask: Number.isFinite(r.ask) ? r.ask : mark * 1.02,
        mark,
        iv,
        oi: r.oi,
        volume: r.volume,
        delta: gk.delta,
        gamma: gk.gamma,
        vega: gk.vega,
        thetaDay: gk.thetaDay,
        vanna: gk.vanna,
        charm: gk.charm,
      });
    }
    if (quotes.length < 3) continue;
    const strikes = [...new Set(quotes.map((q) => q.strike))].sort((a, b) => a - b);
    const atm = quotes.reduce((best, q) => (Math.abs(q.strike - spot) < Math.abs(best.strike - spot) ? q : best), quotes[0]);
    expiries.push({
      id: expiryId(ms),
      label: expiryLabel(ms),
      expiryMs: ms,
      T,
      dte: (ms - t) / MS_PER_DAY,
      forward: spot,
      r: 0,
      q: 0,
      strikes,
      quotes,
      atmIv: atm.iv,
      zeroDte: ms - t < MS_PER_DAY,
    });
  }
  return {
    seq: 0,
    t,
    source: 'csv',
    underlying: 'CSV',
    spot,
    r: 0,
    q: 0,
    multiplier: 100,
    expiries,
    regime: null,
    realizedVol: 0,
    nextEvent: null,
    sessionOpen: true,
  };
}

/** Example CSV used by the import dialog and tests. */
export function exampleCsv(): string {
  const lines = ['timestamp,underlying,expiry,strike,type,bid,ask,iv,oi'];
  const t = '2026-01-02T15:00:00Z';
  const S = 5000;
  for (const [exp, T] of [
    ['2026-01-16', 14 / 365],
    ['2026-02-20', 49 / 365],
  ] as const) {
    for (let K = 4500; K <= 5400; K += 50) {
      const k = Math.log(K / S);
      const iv = 0.16 - 0.25 * k + 0.6 * k * k;
      for (const right of ['C', 'P'] as const) {
        const p = bsmGreeks(S, K, T, 0, 0, iv, right).price;
        lines.push(`${t},${S},${exp},${K},${right},${Math.max(0, p * 0.98).toFixed(2)},${(p * 1.02 + 0.05).toFixed(2)},${iv.toFixed(4)},${Math.round(800 * Math.exp(-k * k * 30))}`);
      }
    }
  }
  return lines.join('\n');
}
