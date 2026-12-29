/**
 * Mode B: Deribit public market data (no API key).
 *
 *  - One JSON-RPC 2.0 WebSocket to wss://www.deribit.com/ws/api/v2.
 *  - Heartbeat every 30 s; `test_request` beats are answered with public/test.
 *  - Index price and option prints stream over public subscriptions
 *    (deribit_price_index.{ccy}_usd, trades.option.{CCY}.100ms).
 *  - The whole option book is polled with public/get_book_summary_by_currency
 *    every 5 s (one request, well under the public rate limit) and assembled
 *    into the same MarketSnapshot the synthetic feed produces.
 *  - Deribit prices options with Black-76 on each expiry's own forward, so
 *    every slice uses r = 0 and a carry q = −ln(F/S)/T that reproduces that
 *    forward; USD marks and Greeks are recomputed from mark IV on that basis.
 *  - Any failure (socket error, close, silence) is reported to the owner,
 *    which falls back to the synthetic feed and retries on a timer.
 */
import { bsmGreeks, bsmPrice, type OptionRight } from '../quant/bsm';
import { expiryLabel } from '../quant/calendar';
import { MS_PER_DAY, MS_PER_YEAR, type ExpirySlice, type MarketSnapshot, type OptionQuote, type TapeTrade, type TradeFlag } from '../quant/types';

export const DERIBIT_URL = 'wss://www.deribit.com/ws/api/v2';
export type DeribitCurrency = 'BTC' | 'ETH';

const POLL_MS = 5_000;
const SILENCE_MS = 15_000;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

export interface ParsedInstrument {
  currency: string;
  expiryMs: number;
  expiryId: string;
  strike: number;
  right: OptionRight;
}

/** "BTC-27DEC24-100000-C" → expiry 27 Dec 2024 08:00 UTC, strike 100000, call. */
export function parseInstrument(name: string): ParsedInstrument | null {
  const m = /^([A-Z]+)-(\d{1,2})([A-Z]{3})(\d{2})-(\d+(?:d\d+)?)-([CP])$/.exec(name);
  if (!m) return null;
  const month = MONTHS.indexOf(m[3]);
  if (month < 0) return null;
  const day = Number(m[2]);
  const year = 2000 + Number(m[4]);
  const expiryMs = Date.UTC(year, month, day, 8, 0, 0);
  const strike = Number(m[5].replace('d', '.'));
  if (!Number.isFinite(strike) || strike <= 0) return null;
  const expiryId = `${year}${String(month + 1).padStart(2, '0')}${String(day).padStart(2, '0')}`;
  return { currency: m[1], expiryMs, expiryId, strike, right: m[6] as OptionRight };
}

/** Subset of a public/get_book_summary_by_currency row that the feed uses. */
export interface BookSummary {
  instrument_name: string;
  mark_price: number;
  mark_iv: number;
  bid_price: number | null;
  ask_price: number | null;
  open_interest: number;
  volume: number;
  underlying_price: number;
}

/** Subset of a trades.option.{CCY} notification row. */
export interface DeribitTrade {
  trade_id: string;
  timestamp: number;
  instrument_name: string;
  price: number;
  iv: number;
  index_price: number;
  direction: 'buy' | 'sell';
  amount: number;
  block_trade_id?: string;
}

/**
 * Assembles a chain snapshot from book summaries. Strikes are kept within
 * 4.5 ATM standard deviations (and |ln K/F| ≤ 0.9) of each expiry's forward.
 */
export function buildDeribitSnapshot(rows: readonly BookSummary[], index: number, currency: DeribitCurrency, nowMs: number, seq: number, realizedVol: number): MarketSnapshot | null {
  interface Pending {
    p: ParsedInstrument;
    row: BookSummary;
  }
  const groups = new Map<string, Pending[]>();
  for (const row of rows) {
    const p = parseInstrument(row.instrument_name);
    if (!p || p.currency !== currency || !(row.mark_iv > 0) || !(row.underlying_price > 0)) continue;
    if (p.expiryMs <= nowMs + 10 * 60_000) continue;
    const list = groups.get(p.expiryId) ?? [];
    list.push({ p, row });
    groups.set(p.expiryId, list);
  }
  const S = index > 0 ? index : 0;
  if (!(S > 0) || !groups.size) return null;
  const expiries: ExpirySlice[] = [];
  for (const [id, list] of groups) {
    const expiryMs = list[0].p.expiryMs;
    const T = (expiryMs - nowMs) / MS_PER_YEAR;
    const fs = list.map((x) => x.row.underlying_price).sort((a, b) => a - b);
    const F = fs[Math.floor(fs.length / 2)];
    const q = -Math.log(F / S) / T;
    // ATM IV: mark IV of the strike nearest the forward.
    let atm = list[0];
    for (const x of list) if (Math.abs(x.p.strike - F) < Math.abs(atm.p.strike - F)) atm = x;
    const atmIv = atm.row.mark_iv / 100;
    const maxK = Math.min(4.5 * atmIv * Math.sqrt(T), 0.9);
    const quotes: OptionQuote[] = [];
    for (const { p, row } of list) {
      const k = Math.log(p.strike / F);
      if (Math.abs(k) > Math.max(maxK, 0.04)) continue;
      const iv = row.mark_iv / 100;
      const g = bsmGreeks(S, p.strike, T, 0, q, iv, p.right);
      const markUsd = bsmPrice(S, p.strike, T, 0, q, iv, p.right);
      // Deribit quotes in coin; scale the touch by the same coin→USD ratio as the mark.
      const ratio = row.mark_price > 0 ? markUsd / row.mark_price : S;
      quotes.push({
        id: `${id}:${p.strike}${p.right}`,
        expiryId: id,
        strike: p.strike,
        right: p.right,
        bid: row.bid_price ? row.bid_price * ratio : 0,
        ask: row.ask_price ? row.ask_price * ratio : 0,
        mark: markUsd,
        iv,
        oi: row.open_interest,
        volume: row.volume,
        delta: g.delta,
        gamma: g.gamma,
        vega: g.vega,
        thetaDay: g.thetaDay,
        vanna: g.vanna,
        charm: g.charm,
      });
    }
    if (quotes.length < 6) continue;
    quotes.sort((a, b) => a.strike - b.strike || (a.right === 'C' ? -1 : 1));
    const strikes = [...new Set(quotes.map((x) => x.strike))];
    const dte = (expiryMs - nowMs) / MS_PER_DAY;
    expiries.push({ id, label: expiryLabel(expiryMs), expiryMs, T, dte, forward: F, r: 0, q, strikes, quotes, atmIv, zeroDte: dte < 1 });
  }
  if (!expiries.length) return null;
  expiries.sort((a, b) => a.T - b.T);
  return {
    seq,
    t: nowMs,
    source: 'deribit',
    underlying: currency,
    spot: S,
    r: 0,
    q: 0,
    multiplier: 1,
    expiries,
    regime: null,
    realizedVol,
    nextEvent: null,
    sessionOpen: true,
  };
}

export function deribitTradeToTape(tr: DeribitTrade, markIv: number | undefined, oi: number | undefined): TapeTrade | null {
  const p = parseInstrument(tr.instrument_name);
  if (!p) return null;
  const price = tr.price * tr.index_price;
  const premium = price * tr.amount;
  const iv = tr.iv / 100;
  const ivEdge = markIv !== undefined ? iv - markIv : 0;
  const flags: TradeFlag[] = [];
  if (tr.block_trade_id || premium >= 250_000) flags.push('block');
  if (Math.abs(ivEdge) > 0.02 || (oi !== undefined && oi > 0 && tr.amount > 0.25 * oi)) flags.push('unusual');
  return {
    id: tr.trade_id,
    t: tr.timestamp,
    instrument: tr.instrument_name,
    expiryId: p.expiryId,
    expiryLabel: expiryLabel(p.expiryMs),
    dte: (p.expiryMs - tr.timestamp) / MS_PER_DAY,
    strike: p.strike,
    right: p.right,
    side: tr.direction,
    size: tr.amount,
    price,
    iv,
    ivEdge,
    premium,
    spot: tr.index_price,
    aggressor: tr.direction === 'buy' ? 'ask' : 'bid',
    flags,
  };
}

export interface DeribitHandlers {
  onSnapshot: (s: MarketSnapshot) => void;
  onTrades: (t: TapeTrade[]) => void;
  onStatus: (status: 'connecting' | 'live', message: string, latencyMs: number | null) => void;
  /** Called once per failed session with the last good spot / ATM vol (if any). */
  onFailure: (message: string, last: { spot: number; atmIv: number } | null) => void;
}

interface RpcResponse {
  id?: number;
  method?: string;
  result?: unknown;
  error?: { code: number; message: string };
  params?: { channel?: string; data?: unknown; type?: string };
}

export class DeribitFeed {
  private ws: WebSocket | null = null;
  private rpcId = 0;
  private pending = new Map<number, { sent: number; method: string }>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private lastMsg = 0;
  private index = 0;
  private seq = 0;
  private rv2 = 0;
  private lastIndexT = 0;
  private markIv = new Map<string, number>();
  private oi = new Map<string, number>();
  private last: { spot: number; atmIv: number } | null = null;
  private closed = false;
  private failed = false;
  latencyMs: number | null = null;

  constructor(
    readonly currency: DeribitCurrency,
    private readonly h: DeribitHandlers,
  ) {}

  start(): void {
    this.closed = false;
    this.failed = false;
    this.h.onStatus('connecting', `Connecting to Deribit ${this.currency} options`, null);
    let ws: WebSocket;
    try {
      ws = new WebSocket(DERIBIT_URL);
    } catch (e) {
      this.fail(e instanceof Error ? e.message : 'WebSocket unavailable');
      return;
    }
    this.ws = ws;
    this.lastMsg = Date.now();
    ws.onopen = () => {
      this.lastMsg = Date.now();
      this.call('public/set_heartbeat', { interval: 30 });
      this.call('public/subscribe', { channels: [`deribit_price_index.${this.currency.toLowerCase()}_usd`, `trades.option.${this.currency}.100ms`] });
      this.poll();
      this.pollTimer = setInterval(() => this.poll(), POLL_MS);
    };
    ws.onmessage = (ev: MessageEvent) => this.onMessage(ev.data);
    ws.onerror = () => this.fail('Deribit socket error');
    ws.onclose = (ev: CloseEvent) => {
      if (!this.closed) this.fail(`Deribit closed the connection (${ev.code})`);
    };
    this.watchdog = setInterval(() => {
      if (Date.now() - this.lastMsg > SILENCE_MS) this.fail('No data from Deribit for 15 s');
    }, 2_000);
  }

  stop(): void {
    this.closed = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.watchdog) clearInterval(this.watchdog);
    this.pollTimer = null;
    this.watchdog = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
    }
  }

  private fail(message: string): void {
    if (this.failed || this.closed) return;
    this.failed = true;
    this.stop();
    this.h.onFailure(message, this.last);
  }

  private call(method: string, params: Record<string, unknown>): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    this.rpcId += 1;
    this.pending.set(this.rpcId, { sent: Date.now(), method });
    ws.send(JSON.stringify({ jsonrpc: '2.0', id: this.rpcId, method, params }));
  }

  private poll(): void {
    this.call('public/get_book_summary_by_currency', { currency: this.currency, kind: 'option' });
  }

  private onMessage(raw: unknown): void {
    if (typeof raw !== 'string') return;
    this.lastMsg = Date.now();
    let msg: RpcResponse;
    try {
      msg = JSON.parse(raw) as RpcResponse;
    } catch {
      return;
    }
    if (msg.method === 'heartbeat') {
      if (msg.params?.type === 'test_request') this.call('public/test', {});
      return;
    }
    if (msg.method === 'subscription' && msg.params?.channel) {
      this.onSubscription(msg.params.channel, msg.params.data);
      return;
    }
    if (typeof msg.id === 'number') {
      const req = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) {
        if (req?.method === 'public/get_book_summary_by_currency') this.fail(`Deribit error ${msg.error.code}: ${msg.error.message}`);
        return;
      }
      if (req) this.latencyMs = Date.now() - req.sent;
      if (req?.method === 'public/get_book_summary_by_currency' && Array.isArray(msg.result)) this.onBook(msg.result as BookSummary[]);
    }
  }

  private onSubscription(channel: string, data: unknown): void {
    if (channel.startsWith('deribit_price_index') && data && typeof data === 'object') {
      const d = data as { price?: number; timestamp?: number };
      if (typeof d.price === 'number' && d.price > 0) {
        const t = d.timestamp ?? Date.now();
        if (this.index > 0 && this.lastIndexT > 0 && t > this.lastIndexT) {
          const dt = (t - this.lastIndexT) / MS_PER_YEAR;
          const r = Math.log(d.price / this.index);
          const lam = Math.exp(-(t - this.lastIndexT) / (6 * 3600_000));
          this.rv2 = lam * this.rv2 + (1 - lam) * ((r * r) / dt);
        }
        this.index = d.price;
        this.lastIndexT = t;
      }
      return;
    }
    if (channel.startsWith('trades.') && Array.isArray(data)) {
      const out: TapeTrade[] = [];
      for (const tr of data as DeribitTrade[]) {
        const tape = deribitTradeToTape(tr, this.markIv.get(tr.instrument_name), this.oi.get(tr.instrument_name));
        if (tape) out.push(tape);
      }
      if (out.length) this.h.onTrades(out);
    }
  }

  private onBook(rows: BookSummary[]): void {
    for (const r of rows) {
      if (r.mark_iv > 0) this.markIv.set(r.instrument_name, r.mark_iv / 100);
      this.oi.set(r.instrument_name, r.open_interest);
    }
    let index = this.index;
    if (!(index > 0)) {
      // Before the first index tick, take the nearest expiry's forward as spot.
      let best: BookSummary | null = null;
      let bestT = Infinity;
      for (const r of rows) {
        const p = parseInstrument(r.instrument_name);
        if (p && p.expiryMs > Date.now() && p.expiryMs < bestT) {
          bestT = p.expiryMs;
          best = r;
        }
      }
      index = best?.underlying_price ?? 0;
    }
    this.seq += 1;
    const rv = Math.sqrt(Math.max(this.rv2, 0));
    const snap = buildDeribitSnapshot(rows, index, this.currency, Date.now(), this.seq, rv);
    if (!snap) {
      this.fail('Deribit returned no usable option chain');
      return;
    }
    if (!(this.rv2 > 0)) this.rv2 = snap.expiries[0].atmIv ** 2;
    const front = snap.expiries.find((e) => e.dte >= 1) ?? snap.expiries[0];
    this.last = { spot: snap.spot, atmIv: front.atmIv };
    this.h.onStatus('live', `Deribit ${this.currency} options, ${rows.length} instruments`, this.latencyMs);
    this.h.onSnapshot(snap);
  }
}
