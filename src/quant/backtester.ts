/**
 * Event-driven options backtester with Greek P&L attribution.
 *
 * Each step: (1) the market moves (seeded Heston + jump model, or the next
 * CSV chain); (2) every open position is marked and its P&L decomposed by a
 * second-order Taylor expansion around the previous step
 *     ΔV ≈ Δ·dS + ½Γ·dS² + Θ·dt + ν·dσ + Vanna·dS·dσ + ½Volga·dσ² + residual
 * (dσ is the option's own implied-vol change, so skew-driven repricing lands
 * in vega/vanna/volga); (3) expiries settle (cash or physical); (4) the
 * strategy hook runs and its orders cross the bid/ask with slippage and
 * commission; (5) delta is hedged per policy; (6) risk-based margin is
 * recorded. Execution costs are their own bucket, so
 *     equity_end − equity_start = Σ Taylor terms + Σ residual + Σ costs  (exactly).
 */
import { bsmGreeks, bsmPrice, strikeForDelta, type Greeks, type OptionRight } from './bsm';
import { dayStart, isWeekday, listExpiries, sessionCloseMs, sessionOpenMs, type ListedExpiry } from './calendar';
import { type CsvRow, rowIv } from './csv';
import { interp1 } from './math';
import { MarketModel } from './market';
import { computeMetrics, drawdownSeries, type PerfMetrics } from './metrics';
import type { Leg } from './portfolio';
import { REGIMES } from './regimes';
import { riskMargin } from './risk';
import { Rng } from './rng';
import { compileStrategy, normaliseAction, type StrategyAction, type StrategyContext, type StrategyPosition } from './sandbox';
import { fitSviSlice, type SviParams, type SviSlice } from './svi';
import { MS_PER_DAY, MS_PER_YEAR, type RegimeId } from './types';

export interface ExecutionConfig {
  /** Extra fraction of the half-spread paid beyond the touch (0 = fill at bid/ask). */
  slippage: number;
  /** $ per option contract. */
  commission: number;
  /** $ per share of underlying. */
  hedgeCommission: number;
  /** Full bid/ask spread of the underlying in basis points. */
  hedgeSpreadBps: number;
  settlement: 'cash' | 'physical';
}

export interface HedgeConfig {
  mode: 'none' | 'interval' | 'band';
  intervalSteps: number;
  /** Share-delta band for mode "band". */
  band: number;
}

export type BacktestData =
  | { kind: 'synthetic'; regime: RegimeId; seed: number; months: number; spot0?: number; startMs?: number }
  | { kind: 'csv'; rows: CsvRow[]; label: string };

export interface BacktestConfig {
  strategyName: string;
  source: string;
  params: Record<string, number>;
  data: BacktestData;
  execution: ExecutionConfig;
  hedge: HedgeConfig;
  initialCapital: number;
  stepMinutes: number;
  maxFrames: number;
}

export const DEFAULT_EXECUTION: ExecutionConfig = { slippage: 0.1, commission: 0.65, hedgeCommission: 0.005, hedgeSpreadBps: 1, settlement: 'cash' };
export const DEFAULT_HEDGE: HedgeConfig = { mode: 'none', intervalSteps: 4, band: 200 };

export const BUCKETS = ['delta', 'gamma', 'theta', 'vega', 'vanna', 'volga', 'residual', 'costs'] as const;
export type Bucket = (typeof BUCKETS)[number];
export type Attribution = Record<Bucket, number> & { total: number };

export interface TradeRecord {
  id: number;
  tag: string;
  openStep: number;
  closeStep: number | null;
  openedAt: number;
  closedAt: number | null;
  legs: string;
  /** Net premium at entry: + paid (debit), − received (credit). */
  entryPremium: number;
  pnl: number;
  costs: number;
  reason: string;
  open: boolean;
}

export interface FillRecord {
  step: number;
  t: number;
  kind: 'open' | 'close' | 'expiry' | 'assign' | 'hedge';
  label: string;
  qty: number;
  price: number;
  cost: number;
  tag: string;
}

export interface ReplayEvent {
  step: number;
  t: number;
  kind: 'entry' | 'exit' | 'hedge' | 'expiry';
  label: string;
}

export interface ReplayFrame {
  step: number;
  t: number;
  spot: number;
  slices: SviSlice[];
}

export interface BacktestError {
  message: string;
  step: number | null;
  line: number | null;
}

export interface BacktestResult {
  ok: boolean;
  error: BacktestError | null;
  strategyName: string;
  dataLabel: string;
  steps: number;
  times: number[];
  equity: number[];
  drawdown: number[];
  spot: number[];
  marginUtil: number[];
  netDelta: number[];
  netVega: number[];
  attribution: Attribution;
  attributionSeries: Record<Bucket, number[]>;
  /** Σ |Taylor component| over all steps (scale for the residual). */
  grossExplained: number;
  metrics: PerfMetrics;
  trades: TradeRecord[];
  fills: FillRecord[];
  events: ReplayEvent[];
  frames: ReplayFrame[];
  logs: string[];
  elapsedMs: number;
}

// ───────────────────────── Data sources ─────────────────────────

interface ExpiryInfo {
  id: string;
  expiryMs: number;
  T: number;
  dte: number;
}

interface SourceQuote {
  mark: number;
  bid: number;
  ask: number;
  iv: number;
}

interface DataSource {
  readonly times: number[];
  readonly multiplier: number;
  readonly label: string;
  readonly r: number;
  readonly q: number;
  at(i: number): void;
  spot(): number;
  expiries(): ExpiryInfo[];
  snapStrike(expiryMs: number, K: number): number;
  iv(K: number, expiryMs: number): number;
  quote(K: number, expiryMs: number, right: OptionRight): SourceQuote;
  frameSlices(): SviSlice[];
}

/** Session step times: every `stepMinutes` from the open, plus the 21:00 UTC close. */
export function sessionSchedule(startMs: number, tradingDays: number, stepMinutes: number): number[] {
  const out: number[] = [];
  let day = dayStart(startMs);
  let days = 0;
  let guard = 0;
  while (days < tradingDays && guard++ < tradingDays * 3 + 30) {
    if (isWeekday(day)) {
      const open = sessionOpenMs(day);
      const close = sessionCloseMs(day);
      for (let m = open; m < close; m += stepMinutes * 60_000) if (m >= startMs) out.push(m);
      if (close >= startMs) out.push(close);
      days++;
    }
    day += MS_PER_DAY;
  }
  return out;
}

class SyntheticSource implements DataSource {
  readonly times: number[];
  readonly multiplier = 100;
  readonly label: string;
  private model: MarketModel;
  private cacheDay = -1;
  private cache: ListedExpiry[] = [];

  constructor(d: Extract<BacktestData, { kind: 'synthetic' }>, stepMinutes: number) {
    const start = d.startMs ?? Date.UTC(2025, 0, 6, 14, 30);
    this.times = sessionSchedule(start, Math.max(5, Math.round(d.months * 21)), stepMinutes);
    const regime = REGIMES[d.regime];
    this.model = new MarketModel(regime, d.seed, this.times[0], d.spot0 ?? 5000, true);
    this.label = `${regime.name}, ${d.months} mo, seed ${d.seed}`;
  }

  get r(): number {
    return this.model.r;
  }

  get q(): number {
    return this.model.q;
  }

  at(i: number): void {
    if (i > 0) this.model.stepTo(this.times[i]);
  }

  spot(): number {
    return this.model.spot;
  }

  expiries(): ExpiryInfo[] {
    const t = this.model.t;
    const d = Math.floor(t / MS_PER_DAY);
    if (d !== this.cacheDay) {
      this.cache = listExpiries(dayStart(t), true);
      this.cacheDay = d;
    }
    return this.cache
      .filter((e) => e.expiryMs > t)
      .map((e) => ({ id: e.id, expiryMs: e.expiryMs, T: (e.expiryMs - t) / MS_PER_YEAR, dte: (e.expiryMs - t) / MS_PER_DAY }));
  }

  snapStrike(expiryMs: number, K: number): number {
    const T = (expiryMs - this.model.t) / MS_PER_YEAR;
    const inc = T < 8 / 365 ? 5 : T < 70 / 365 ? 25 : 50;
    return Math.max(inc, Math.round(K / inc) * inc);
  }

  iv(K: number, expiryMs: number): number {
    return this.model.iv(K, expiryMs);
  }

  quote(K: number, expiryMs: number, right: OptionRight): SourceQuote {
    const q = this.model.quote(K, expiryMs, right);
    return { mark: q.mark, bid: q.bid, ask: q.ask, iv: q.iv };
  }

  frameSlices(): SviSlice[] {
    return this.expiries()
      .filter((e) => e.T > 0.5 / 365)
      .map((e) => ({ id: e.id, T: e.T, forward: this.model.forward(e.T), params: this.model.sliceParams(e.expiryMs) }));
  }
}

class CsvSource implements DataSource {
  readonly times: number[];
  readonly multiplier = 100;
  readonly label: string;
  readonly r = 0;
  readonly q = 0;
  private groups = new Map<number, CsvRow[]>();
  private t = 0;
  private S = 0;
  private chain = new Map<number, { strikes: number[]; ks: number[]; ivs: number[]; rows: Map<string, CsvRow> }>();
  private lastIv = new Map<string, number>();
  private warm = new Map<number, SviParams>();

  constructor(d: Extract<BacktestData, { kind: 'csv' }>) {
    for (const r of d.rows) {
      const g = this.groups.get(r.t);
      if (g) g.push(r);
      else this.groups.set(r.t, [r]);
    }
    this.times = [...this.groups.keys()].sort((a, b) => a - b);
    this.label = d.label;
  }

  at(i: number): void {
    this.t = this.times[i];
    const rows = this.groups.get(this.t) ?? [];
    this.S = rows.length ? rows[0].spot : this.S;
    this.chain.clear();
    const byExp = new Map<number, CsvRow[]>();
    for (const r of rows) {
      if (r.expiryMs <= this.t) continue;
      const l = byExp.get(r.expiryMs);
      if (l) l.push(r);
      else byExp.set(r.expiryMs, [r]);
    }
    for (const [ms, list] of byExp) {
      const map = new Map<string, CsvRow>();
      const otm: [number, number][] = [];
      for (const r of list) {
        map.set(`${r.strike}${r.right}`, r);
        const iv = rowIv(r);
        if (iv > 0) {
          this.lastIv.set(`${ms}|${r.strike}|${r.right}`, iv);
          if ((r.right === 'C' && r.strike >= this.S) || (r.right === 'P' && r.strike < this.S)) otm.push([Math.log(r.strike / this.S), iv]);
        }
      }
      otm.sort((a, b) => a[0] - b[0]);
      this.chain.set(ms, {
        strikes: [...new Set(list.map((r) => r.strike))].sort((a, b) => a - b),
        ks: otm.map((x) => x[0]),
        ivs: otm.map((x) => x[1]),
        rows: map,
      });
    }
  }

  spot(): number {
    return this.S;
  }

  expiries(): ExpiryInfo[] {
    return [...this.chain.keys()]
      .sort((a, b) => a - b)
      .map((ms) => ({ id: String(ms), expiryMs: ms, T: (ms - this.t) / MS_PER_YEAR, dte: (ms - this.t) / MS_PER_DAY }));
  }

  snapStrike(expiryMs: number, K: number): number {
    const c = this.chain.get(expiryMs);
    if (!c || !c.strikes.length) return K;
    let best = c.strikes[0];
    for (const s of c.strikes) if (Math.abs(s - K) < Math.abs(best - K)) best = s;
    return best;
  }

  iv(K: number, expiryMs: number): number {
    const c = this.chain.get(expiryMs);
    if (c && c.ks.length) return interp1(c.ks, c.ivs, Math.log(K / this.S));
    const last = this.lastIv.get(`${expiryMs}|${K}|C`) ?? this.lastIv.get(`${expiryMs}|${K}|P`);
    if (last) return last;
    const near = [...this.chain.entries()].sort((a, b) => Math.abs(a[0] - expiryMs) - Math.abs(b[0] - expiryMs))[0];
    return near && near[1].ks.length ? interp1(near[1].ks, near[1].ivs, Math.log(K / this.S)) : 0.2;
  }

  quote(K: number, expiryMs: number, right: OptionRight): SourceQuote {
    const row = this.chain.get(expiryMs)?.rows.get(`${K}${right}`);
    const T = Math.max((expiryMs - this.t) / MS_PER_YEAR, 0);
    const iv = row && rowIv(row) > 0 ? rowIv(row) : this.iv(K, expiryMs);
    const theo = bsmPrice(this.S, K, T, 0, 0, iv, right);
    if (row && Number.isFinite(row.bid) && Number.isFinite(row.ask) && row.ask >= row.bid) {
      return { mark: 0.5 * (row.bid + row.ask), bid: row.bid, ask: row.ask, iv };
    }
    const hs = Math.max(0.05, theo * 0.02);
    return { mark: theo, bid: Math.max(0, theo - hs), ask: theo + hs, iv };
  }

  frameSlices(): SviSlice[] {
    const out: SviSlice[] = [];
    for (const [ms, c] of [...this.chain.entries()].sort((a, b) => a[0] - b[0])) {
      if (c.ks.length < 5) continue;
      const T = (ms - this.t) / MS_PER_YEAR;
      if (T <= 0.5 / 365) continue;
      const fit = fitSviSlice({ T, k: c.ks, w: c.ivs.map((v) => v * v * T) }, this.warm.get(ms));
      this.warm.set(ms, fit.params);
      out.push({ id: String(ms), T, forward: this.S, params: fit.params });
    }
    return out;
  }
}

// ───────────────────────── Engine ─────────────────────────

interface Position {
  key: string;
  tag: string;
  expiryId: string;
  expiryMs: number;
  strike: number;
  right: OptionRight;
  qty: number;
  entry: number;
  mark: number;
  iv: number;
  greeks: Greeks;
}

interface TagBook {
  trade: TradeRecord;
  cash: number;
}

function emptyAttribution(): Attribution {
  return { delta: 0, gamma: 0, theta: 0, vega: 0, vanna: 0, volga: 0, residual: 0, costs: 0, total: 0 };
}

function fmtStrike(k: number): string {
  return Number.isInteger(k) ? String(k) : k.toFixed(2);
}

export function runBacktest(cfg: BacktestConfig): BacktestResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  const logs: string[] = [];
  const fail = (message: string, step: number | null, line: number | null, partial?: Partial<BacktestResult>): BacktestResult => ({
    ok: false,
    error: { message, step, line },
    strategyName: cfg.strategyName,
    dataLabel: '',
    steps: 0,
    times: [],
    equity: [],
    drawdown: [],
    spot: [],
    marginUtil: [],
    netDelta: [],
    netVega: [],
    attribution: emptyAttribution(),
    attributionSeries: Object.fromEntries(BUCKETS.map((b) => [b, [] as number[]])) as unknown as Record<Bucket, number[]>,
    grossExplained: 0,
    metrics: computeMetrics([], [], [], []),
    trades: [],
    fills: [],
    events: [],
    frames: [],
    logs,
    elapsedMs: 0,
    ...partial,
  });

  let src: DataSource;
  try {
    src = cfg.data.kind === 'synthetic' ? new SyntheticSource(cfg.data, cfg.stepMinutes) : new CsvSource(cfg.data);
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e), null, null);
  }
  const times = src.times;
  const N = times.length;
  if (N < 2) return fail('Not enough timestamps in the data to run a backtest.', null, null);

  const seed = cfg.data.kind === 'synthetic' ? cfg.data.seed : 7;
  const userRng = new Rng((seed ^ 0x5eedbeef) >>> 0);
  const compiled = compileStrategy(cfg.source, () => userRng.next());
  if (!compiled.ok) return fail(compiled.error.message, null, compiled.error.line);
  const onTick = compiled.fn;

  const mult = src.multiplier;
  const ex = cfg.execution;
  let cash = cfg.initialCapital;
  let shares = 0;
  let positions: Position[] = [];
  const state: Record<string, unknown> = {};
  const attr = emptyAttribution();
  const series = Object.fromEntries(BUCKETS.map((b) => [b, Array.from({ length: N }, () => 0)])) as unknown as Record<Bucket, number[]>;
  let gross = 0;

  const equityArr = Array.from({ length: N }, () => 0);
  const spotArr = Array.from({ length: N }, () => 0);
  const marginArr = Array.from({ length: N }, () => 0);
  const deltaArr = Array.from({ length: N }, () => 0);
  const vegaArr = Array.from({ length: N }, () => 0);
  const fills: FillRecord[] = [];
  const events: ReplayEvent[] = [];
  const trades: TradeRecord[] = [];
  const books = new Map<string, TagBook>();
  const history: number[] = [];
  const histT: number[] = [];
  let lastMargin = 0;
  let tradeSeq = 0;
  let prevS = 0;
  let prevT = 0;

  const markPosition = (p: Position, S: number, t: number): void => {
    const T = (p.expiryMs - t) / MS_PER_YEAR;
    if (T <= 0) {
      p.mark = p.right === 'C' ? Math.max(S - p.strike, 0) : Math.max(p.strike - S, 0);
      p.greeks = bsmGreeks(S, p.strike, 0, src.r, src.q, p.iv, p.right);
      return;
    }
    p.iv = Math.max(src.iv(p.strike, p.expiryMs), 0.005);
    p.greeks = bsmGreeks(S, p.strike, T, src.r, src.q, p.iv, p.right);
    p.mark = p.greeks.price;
  };

  const bookFor = (tag: string, step: number, t: number): TagBook => {
    let b = books.get(tag);
    if (!b || !b.trade.open) {
      tradeSeq++;
      b = {
        cash: 0,
        trade: { id: tradeSeq, tag, openStep: step, closeStep: null, openedAt: t, closedAt: null, legs: '', entryPremium: 0, pnl: 0, costs: 0, reason: '', open: true },
      };
      books.set(tag, b);
      trades.push(b.trade);
    }
    return b;
  };

  const closeBookIfFlat = (tag: string, step: number, t: number, reason: string): void => {
    const b = books.get(tag);
    if (!b || !b.trade.open) return;
    if (positions.some((p) => p.tag === tag)) return;
    b.trade.open = false;
    b.trade.closeStep = step;
    b.trade.closedAt = t;
    b.trade.pnl = b.cash;
    b.trade.reason = reason || b.trade.reason || 'Closed';
    events.push({ step, t, kind: 'exit', label: `${tag}: ${b.trade.reason}` });
  };

  const execute = (step: number, t: number, S: number, expiryMs: number, expiryId: string, strike: number, right: OptionRight, qty: number, tag: string, kind: 'open' | 'close'): void => {
    const q = src.quote(strike, expiryMs, right);
    const half = Math.max(0, (q.ask - q.bid) / 2);
    const fill = qty > 0 ? q.ask + ex.slippage * half : Math.max(0, q.bid - ex.slippage * half);
    const commission = ex.commission * Math.abs(qty);
    const cost = Math.abs(fill - q.mark) * Math.abs(qty) * mult + commission;
    cash -= fill * qty * mult + commission;
    attr.costs -= cost;
    const b = bookFor(tag, step, t);
    b.cash -= fill * qty * mult + commission;
    b.trade.costs += cost;
    if (kind === 'open' && b.trade.openStep === step) b.trade.entryPremium += fill * qty * mult;
    const key = `${tag}|${expiryMs}|${strike}|${right}`;
    const T = (expiryMs - t) / MS_PER_YEAR;
    const iv = Math.max(q.iv, 0.005);
    const g = bsmGreeks(S, strike, T, src.r, src.q, iv, right);
    const ex0 = positions.find((p) => p.key === key);
    if (ex0) {
      const nq = ex0.qty + qty;
      if (nq === 0) positions = positions.filter((p) => p !== ex0);
      else {
        if (Math.sign(nq) === Math.sign(ex0.qty) && Math.abs(nq) > Math.abs(ex0.qty)) ex0.entry = (ex0.entry * ex0.qty + q.mark * qty) / nq;
        else if (Math.sign(nq) !== Math.sign(ex0.qty)) ex0.entry = q.mark;
        ex0.qty = nq;
      }
    } else {
      positions.push({ key, tag, expiryId, expiryMs, strike, right, qty, entry: q.mark, mark: q.mark, iv, greeks: g });
    }
    const label = `${qty > 0 ? '+' : '−'}${Math.abs(qty)} ${fmtStrike(strike)}${right} ${new Date(expiryMs).toISOString().slice(5, 10)}`;
    fills.push({ step, t, kind, label, qty, price: fill, cost, tag });
    if (kind === 'open') {
      b.trade.legs = b.trade.legs ? `${b.trade.legs}, ${label}` : label;
    }
  };

  const netDelta = (): number => positions.reduce((s, p) => s + p.greeks.delta * p.qty * mult, 0) + shares;

  const hedgeTo = (step: number, t: number, S: number, target: number, reason: string): void => {
    const d = Math.round(target - netDelta());
    if (d === 0) return;
    const cost = Math.abs(d) * S * (ex.hedgeSpreadBps / 2 / 1e4) + Math.abs(d) * ex.hedgeCommission;
    cash -= d * S + cost;
    shares += d;
    attr.costs -= cost;
    fills.push({ step, t, kind: 'hedge', label: `${d > 0 ? 'Buy' : 'Sell'} ${Math.abs(d)} sh`, qty: d, price: S, cost, tag: 'hedge' });
    events.push({ step, t, kind: 'hedge', label: reason || 'Delta hedge' });
  };

  let errorAt: BacktestError | null = null;

  for (let i = 0; i < N; i++) {
    src.at(i);
    const t = times[i];
    const S = src.spot();
    // ── 1–2. Mark to market + attribution.
    if (i > 0) {
      const dS = S - prevS;
      const dt = (t - prevT) / MS_PER_YEAR;
      let stepGross = 0;
      for (const p of positions) {
        const g = p.greeks;
        const n = p.qty * mult;
        const oldMark = p.mark;
        const oldIv = p.iv;
        markPosition(p, S, t);
        const dv = p.iv - oldIv;
        const cDelta = g.delta * dS * n;
        const cGamma = 0.5 * g.gamma * dS * dS * n;
        const cTheta = g.theta * dt * n;
        const cVega = g.vega * dv * n;
        const cVanna = g.vanna * dS * dv * n;
        const cVolga = 0.5 * g.volga * dv * dv * n;
        const explained = cDelta + cGamma + cTheta + cVega + cVanna + cVolga;
        const actual = (p.mark - oldMark) * n;
        attr.delta += cDelta;
        attr.gamma += cGamma;
        attr.theta += cTheta;
        attr.vega += cVega;
        attr.vanna += cVanna;
        attr.volga += cVolga;
        attr.residual += actual - explained;
        stepGross += Math.abs(cDelta) + Math.abs(cGamma) + Math.abs(cTheta) + Math.abs(cVega) + Math.abs(cVanna) + Math.abs(cVolga);
      }
      const hedgePnl = shares * dS;
      attr.delta += hedgePnl;
      gross += stepGross + Math.abs(hedgePnl);
    } else {
      for (const p of positions) markPosition(p, S, t);
    }
    history.push(S);
    histT.push(t);

    // ── 3. Expiry settlement.
    const expired = positions.filter((p) => p.expiryMs <= t);
    if (expired.length) {
      for (const p of expired) {
        const n = p.qty * mult;
        const intrinsic = p.mark;
        const b = bookFor(p.tag, i, t);
        if (ex.settlement === 'physical' && intrinsic > 0) {
          const dir = p.right === 'C' ? 1 : -1;
          shares += dir * n;
          cash -= dir * p.strike * n;
          fills.push({ step: i, t, kind: 'assign', label: `${p.qty > 0 ? 'Exercise' : 'Assigned'} ${fmtStrike(p.strike)}${p.right}`, qty: dir * n, price: p.strike, cost: 0, tag: p.tag });
        } else {
          cash += intrinsic * n;
          fills.push({ step: i, t, kind: 'expiry', label: `Settle ${fmtStrike(p.strike)}${p.right} @ ${intrinsic.toFixed(2)}`, qty: -p.qty, price: intrinsic, cost: 0, tag: p.tag });
        }
        b.cash += intrinsic * n;
      }
      positions = positions.filter((p) => p.expiryMs > t);
      const tags = new Set(expired.map((p) => p.tag));
      for (const tag of tags) closeBookIfFlat(tag, i, t, 'Expiry');
      events.push({ step: i, t, kind: 'expiry', label: `${expired.length} leg(s) expired` });
    }

    // ── 4. Strategy.
    const listed = src.expiries();
    const listedById = new Map(listed.map((e) => [e.id, e]));
    const isOpen = i === 0 || Math.floor(times[i - 1] / MS_PER_DAY) !== Math.floor(t / MS_PER_DAY);
    const isClose = i === N - 1 || Math.floor(times[i + 1] / MS_PER_DAY) !== Math.floor(t / MS_PER_DAY);
    const fwd = (T: number): number => S * Math.exp((src.r - src.q) * T);
    const expInfo = (id: string): ExpiryInfo | undefined => listedById.get(id);
    const posView: StrategyPosition[] = positions.map((p) => ({
      tag: p.tag,
      expiry: p.expiryId,
      expiryMs: p.expiryMs,
      dte: (p.expiryMs - t) / MS_PER_DAY,
      strike: p.strike,
      right: p.right,
      qty: p.qty,
      entry: p.entry,
      mark: p.mark,
      iv: p.iv,
      delta: p.greeks.delta,
      gamma: p.greeks.gamma,
      vega: p.greeks.vega,
      theta: p.greeks.thetaDay,
      pnl: (p.mark - p.entry) * p.qty * mult,
    }));
    let pg = 0;
    let pv = 0;
    let pt = 0;
    for (const p of positions) {
      pg += p.greeks.gamma * p.qty * mult;
      pv += p.greeks.vega * p.qty * mult * 0.01;
      pt += p.greeks.thetaDay * p.qty * mult;
    }
    const optValue = positions.reduce((s, p) => s + p.mark * p.qty * mult, 0);
    const ctx: StrategyContext = {
      step: i,
      time: t,
      spot: S,
      isOpen,
      isClose,
      weekday: new Date(t).getUTCDay(),
      multiplier: mult,
      params: cfg.params,
      state,
      positions: posView,
      portfolio: { delta: netDelta(), gamma: pg, vega: pv, theta: pt, equity: cash + optValue + shares * S, cash, shares, margin: lastMargin },
      expiries: () => listed.map((e) => ({ id: e.id, dte: e.dte, T: e.T })),
      expiry: (dte: number, minDte = 0) => {
        let best: ExpiryInfo | null = null;
        for (const e of listed) {
          if (e.dte < minDte) continue;
          if (!best || Math.abs(e.dte - dte) < Math.abs(best.dte - dte)) best = e;
        }
        return best ? best.id : null;
      },
      zeroDte: () => {
        const e = listed.find((x) => x.dte < 1 && Math.floor(x.expiryMs / MS_PER_DAY) === Math.floor(t / MS_PER_DAY));
        return e ? e.id : null;
      },
      atm: (id: string) => {
        const e = expInfo(id);
        return e ? src.snapStrike(e.expiryMs, fwd(e.T)) : S;
      },
      strike: (id: string, x: number) => {
        const e = expInfo(id);
        return e ? src.snapStrike(e.expiryMs, x) : x;
      },
      strikeForDelta: (id: string, right: OptionRight, delta: number) => {
        const e = expInfo(id);
        if (!e) return S;
        let K = fwd(e.T);
        for (let it = 0; it < 4; it++) K = strikeForDelta(S, e.T, src.r, src.q, Math.max(src.iv(K, e.expiryMs), 0.01), delta, right);
        const k0 = src.snapStrike(e.expiryMs, K);
        // pick the listed neighbour with the closest delta
        const cands = [k0, src.snapStrike(e.expiryMs, k0 * 1.004), src.snapStrike(e.expiryMs, k0 * 0.996)];
        let best = k0;
        let bd = Infinity;
        for (const c of cands) {
          const d = Math.abs(bsmGreeks(S, c, e.T, src.r, src.q, Math.max(src.iv(c, e.expiryMs), 0.01), right).delta - delta);
          if (d < bd) {
            bd = d;
            best = c;
          }
        }
        return best;
      },
      quote: (id: string, strike: number, right: OptionRight) => {
        const e = expInfo(id);
        if (!e || !(strike > 0)) return null;
        const q = src.quote(strike, e.expiryMs, right);
        const g = bsmGreeks(S, strike, e.T, src.r, src.q, Math.max(q.iv, 0.005), right);
        return { bid: q.bid, ask: q.ask, mid: q.mark, iv: q.iv, delta: g.delta, gamma: g.gamma, vega: g.vega, theta: g.thetaDay };
      },
      atmIv: (id: string) => {
        const e = expInfo(id);
        return e ? src.iv(fwd(e.T), e.expiryMs) : 0;
      },
      rr25: (id: string) => {
        const e = expInfo(id);
        if (!e) return 0;
        const atmVol = Math.max(src.iv(fwd(e.T), e.expiryMs), 0.01);
        let kc = strikeForDelta(S, e.T, src.r, src.q, atmVol, 0.25, 'C');
        let kp = strikeForDelta(S, e.T, src.r, src.q, atmVol, -0.25, 'P');
        for (let it = 0; it < 3; it++) {
          kc = strikeForDelta(S, e.T, src.r, src.q, Math.max(src.iv(kc, e.expiryMs), 0.01), 0.25, 'C');
          kp = strikeForDelta(S, e.T, src.r, src.q, Math.max(src.iv(kp, e.expiryMs), 0.01), -0.25, 'P');
        }
        return src.iv(kc, e.expiryMs) - src.iv(kp, e.expiryMs);
      },
      realizedVol: (steps: number) => {
        const n = Math.min(Math.max(2, Math.floor(steps)), history.length - 1);
        if (n < 2) return 0;
        let ss = 0;
        let tt = 0;
        for (let j = history.length - n; j < history.length; j++) {
          const r = Math.log(history[j] / history[j - 1]);
          ss += r * r;
          tt += (histT[j] - histT[j - 1]) / MS_PER_YEAR;
        }
        return tt > 0 ? Math.sqrt(ss / tt) : 0;
      },
      history: (n: number) => history.slice(Math.max(0, history.length - Math.max(1, Math.floor(n)))),
      byTag: (tag: string) => posView.filter((p) => p.tag === tag),
      log: (...args: unknown[]) => {
        if (logs.length < 400) logs.push(`[${i}] ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}`);
      },
    };

    let action: StrategyAction;
    try {
      action = normaliseAction(onTick(ctx), new Set(listed.map((e) => e.id)));
    } catch (e) {
      errorAt = { message: e instanceof Error ? e.message : String(e), step: i, line: null };
      break;
    }

    // closes
    if (action.close) {
      const tags = action.close === 'all' ? [...new Set(positions.map((p) => p.tag))] : action.close;
      for (const tag of tags) {
        const toClose = positions.filter((p) => p.tag === tag);
        for (const p of toClose) execute(i, t, S, p.expiryMs, p.expiryId, p.strike, p.right, -p.qty, p.tag, 'close');
        if (toClose.length) closeBookIfFlat(tag, i, t, action.reason ?? 'Closed');
      }
    }
    // orders
    if (action.orders?.length) {
      const tagsOpened = new Set<string>();
      for (const o of action.orders) {
        const e = listedById.get(o.expiry);
        if (!e) continue;
        const strike = src.snapStrike(e.expiryMs, o.strike);
        const tag = o.tag ?? 'default';
        const wasFlat = !positions.some((p) => p.tag === tag);
        execute(i, t, S, e.expiryMs, e.id, strike, o.right, o.qty, tag, 'open');
        if (wasFlat) tagsOpened.add(tag);
      }
      for (const tag of tagsOpened) {
        const b = books.get(tag);
        if (b) b.trade.reason = action.reason ?? '';
        events.push({ step: i, t, kind: 'entry', label: `${tag}: ${action.reason ?? 'Entry'}` });
      }
      for (const tag of new Set(action.orders.map((o) => o.tag ?? 'default'))) closeBookIfFlat(tag, i, t, action.reason ?? 'Closed');
    }
    // ── 5. Hedge.
    if (action.hedgeTo !== undefined && action.hedgeTo !== null) hedgeTo(i, t, S, action.hedgeTo, action.reason ?? 'Delta hedge');
    else if (cfg.hedge.mode === 'interval' && i % Math.max(1, cfg.hedge.intervalSteps) === 0 && (positions.length || shares !== 0)) hedgeTo(i, t, S, 0, 'Interval hedge');
    else if (cfg.hedge.mode === 'band' && Math.abs(netDelta()) > cfg.hedge.band) hedgeTo(i, t, S, 0, 'Band hedge');
    if (!positions.length && shares !== 0 && action.hedgeTo === undefined && cfg.hedge.mode !== 'none') hedgeTo(i, t, S, 0, 'Flatten');

    // ── 6. Margin + record.
    const legs: Leg[] = positions.map((p) => ({
      id: p.key,
      expiryId: p.expiryId,
      expiryMs: p.expiryMs,
      expiryLabel: '',
      strike: p.strike,
      right: p.right,
      qty: p.qty,
      entryPrice: p.entry,
      entryIv: p.iv,
      multiplier: mult,
    }));
    const ivMap = new Map(positions.map((p) => [p.key, p.iv]));
    const margin = legs.length || shares
      ? riskMargin(legs, { spot: S, r: src.r, q: src.q, nowMs: t, ivOf: (l) => ivMap.get(l.id) ?? l.entryIv }, shares).requirement
      : 0;
    lastMargin = margin;
    const value = positions.reduce((s, p) => s + p.mark * p.qty * mult, 0);
    const equity = cash + value + shares * S;
    equityArr[i] = equity;
    spotArr[i] = S;
    marginArr[i] = equity > 0 ? margin / equity : 0;
    deltaArr[i] = netDelta();
    vegaArr[i] = positions.reduce((s, p) => s + p.greeks.vega * p.qty * mult * 0.01, 0);
    for (const b of BUCKETS) series[b][i] = attr[b];
    prevS = S;
    prevT = t;
  }

  const steps = errorAt ? (errorAt.step ?? 0) : N;
  if (errorAt && steps === 0) return fail(`Step 0: ${errorAt.message}`, 0, null);
  const cut = <T>(a: T[]): T[] => (steps < N ? a.slice(0, steps) : a);
  const eq = cut(equityArr);
  const tm = cut(times);
  attr.total = BUCKETS.reduce((s, b) => s + attr[b], 0);

  // Replay frames: evenly spaced plus every entry/exit step.
  const frames: ReplayFrame[] = [];
  const frameSteps = new Set<number>();
  const every = Math.max(1, Math.ceil(steps / Math.max(10, cfg.maxFrames)));
  for (let i = 0; i < steps; i += every) frameSteps.add(i);
  for (const e of events) if ((e.kind === 'entry' || e.kind === 'exit') && e.step < steps) frameSteps.add(e.step);
  frameSteps.add(steps - 1);
  const sortedFrames = [...frameSteps].sort((a, b) => a - b);
  if (sortedFrames.length) {
    // Re-simulate deterministically to capture surfaces at the chosen steps.
    let replay: DataSource;
    if (cfg.data.kind === 'synthetic') replay = new SyntheticSource(cfg.data, cfg.stepMinutes);
    else replay = new CsvSource(cfg.data);
    let fi = 0;
    for (let i = 0; i < steps && fi < sortedFrames.length; i++) {
      replay.at(i);
      if (i === sortedFrames[fi]) {
        frames.push({ step: i, t: times[i], spot: replay.spot(), slices: replay.frameSlices() });
        fi++;
      }
    }
  }

  for (const tr of trades) if (tr.open) tr.pnl = tr.closeStep === null ? NaN : tr.pnl;
  const openTrades = trades.filter((tr) => tr.open);
  // Mark open trades at the last step for reporting (not counted in win rate).
  for (const tr of openTrades) {
    const b = books.get(tr.tag);
    const v = positions.filter((p) => p.tag === tr.tag).reduce((s, p) => s + p.mark * p.qty * mult, 0);
    tr.pnl = (b?.cash ?? 0) + v;
  }
  const closedPnls = trades.filter((tr) => !tr.open).map((tr) => tr.pnl);
  const metrics = computeMetrics(tm, eq, closedPnls, cut(marginArr), cfg.initialCapital);
  const elapsedMs = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
  const result: BacktestResult = {
    ok: !errorAt,
    error: errorAt ? { ...errorAt, message: `Step ${errorAt.step}: ${errorAt.message}` } : null,
    strategyName: cfg.strategyName,
    dataLabel: src.label,
    steps,
    times: tm,
    equity: eq,
    drawdown: drawdownSeries(eq),
    spot: cut(spotArr),
    marginUtil: cut(marginArr),
    netDelta: cut(deltaArr),
    netVega: cut(vegaArr),
    attribution: attr,
    attributionSeries: Object.fromEntries(BUCKETS.map((b) => [b, cut(series[b])])) as unknown as Record<Bucket, number[]>,
    grossExplained: gross,
    metrics,
    trades,
    fills,
    events,
    frames,
    logs,
    elapsedMs: Math.round(elapsedMs),
  };
  return result;
}
