/** The five preloaded systematic strategies: typed parameters + editable onTick hooks. */
import type { RegimeId } from './types';

export interface ParamSpec {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  unit?: '%' | 'Δ' | 'd' | '×' | 'σ' | 'ct' | 'steps';
}

export interface StrategyDef {
  id: string;
  name: string;
  short: string;
  blurb: string;
  regime: RegimeId;
  params: ParamSpec[];
  source: string;
}

const VRP = `// Delta-hedged short strangle: harvest the variance risk premium.
function onTick(ctx) {
  const p = ctx.params;
  const legs = ctx.byTag('strangle');
  if (legs.length) {
    const credit = ctx.state.credit;
    const buyback = legs.reduce((s, l) => s - l.mark * l.qty, 0) / p.contracts;
    const captured = (credit - buyback) / credit;
    const dte = Math.min(...legs.map((l) => l.dte));
    if (captured >= p.profitTake) return { close: ['strangle'], hedgeTo: 0, reason: 'Profit target' };
    if (captured <= -p.stopLoss) return { close: ['strangle'], hedgeTo: 0, reason: 'Stop loss' };
    if (dte <= p.exitDte) return { close: ['strangle'], hedgeTo: 0, reason: 'Time exit' };
    const band = p.hedgeBand * p.contracts * ctx.multiplier;
    return Math.abs(ctx.portfolio.delta) > band ? { hedgeTo: 0, reason: 'Delta band' } : {};
  }
  if (!ctx.isOpen) return {};
  const exp = ctx.expiry(p.dte, 7);
  if (!exp) return {};
  const kc = ctx.strikeForDelta(exp, 'C', p.delta);
  const kp = ctx.strikeForDelta(exp, 'P', -p.delta);
  const c = ctx.quote(exp, kc, 'C');
  const q = ctx.quote(exp, kp, 'P');
  if (!c || !q) return {};
  ctx.state.credit = c.mid + q.mid;
  return {
    orders: [
      { expiry: exp, strike: kc, right: 'C', qty: -p.contracts, tag: 'strangle' },
      { expiry: exp, strike: kp, right: 'P', qty: -p.contracts, tag: 'strangle' },
    ],
    hedgeTo: 0,
    reason: 'Sell ' + Math.round(p.delta * 100) + 'Δ strangle',
  };
}
`;

const GAMMA = `// Long gamma scalper: buy straddles when realized vol outruns implied,
// then re-hedge on a fixed clock to monetise the convexity.
function onTick(ctx) {
  const p = ctx.params;
  const legs = ctx.byTag('straddle');
  if (legs.length) {
    const held = (ctx.time - ctx.state.openedAt) / 86400000;
    const value = legs.reduce((s, l) => s + l.mark * l.qty, 0) / p.contracts;
    const gain = (value - ctx.state.debit) / ctx.state.debit;
    if (gain >= p.takeProfit) return { close: ['straddle'], hedgeTo: 0, reason: 'Take profit' };
    if (held >= p.maxHoldDays) return { close: ['straddle'], hedgeTo: 0, reason: 'Max hold' };
    if (Math.min(...legs.map((l) => l.dte)) < 5) return { close: ['straddle'], hedgeTo: 0, reason: 'Roll window' };
    return ctx.step % p.hedgeEvery === 0 ? { hedgeTo: 0, reason: 'Gamma scalp' } : {};
  }
  if (!ctx.isOpen) return {};
  const exp = ctx.expiry(p.dte, 7);
  if (!exp) return {};
  const iv = ctx.atmIv(exp);
  const rv = ctx.realizedVol(p.rvWindow);
  if (rv / iv < p.entryRatio) return {};
  const k = ctx.atm(exp);
  const c = ctx.quote(exp, k, 'C');
  const q = ctx.quote(exp, k, 'P');
  if (!c || !q) return {};
  ctx.state.debit = c.mid + q.mid;
  ctx.state.openedAt = ctx.time;
  return {
    orders: [
      { expiry: exp, strike: k, right: 'C', qty: p.contracts, tag: 'straddle' },
      { expiry: exp, strike: k, right: 'P', qty: p.contracts, tag: 'straddle' },
    ],
    hedgeTo: 0,
    reason: 'RV/IV ' + (rv / iv).toFixed(2),
  };
}
`;

const SKEW = `// 25-delta skew mean reversion: fade extreme risk-reversal z-scores.
function onTick(ctx) {
  const p = ctx.params;
  const s = ctx.state;
  const exp = ctx.expiry(p.dte, 10);
  if (!exp) return {};
  if (!s.hist) s.hist = [];
  if (ctx.isClose) {
    s.hist.push(ctx.rr25(exp));
    if (s.hist.length > p.lookbackDays) s.hist.shift();
  }
  if (s.hist.length < Math.min(8, p.lookbackDays)) return {};
  const m = s.hist.reduce((a, b) => a + b, 0) / s.hist.length;
  const sd = Math.sqrt(s.hist.reduce((a, b) => a + (b - m) * (b - m), 0) / (s.hist.length - 1)) || 1e-6;
  const z = (ctx.rr25(exp) - m) / sd;
  const legs = ctx.byTag('rr');
  if (legs.length) {
    const held = (ctx.time - s.openedAt) / 86400000;
    if (Math.abs(z) < p.exitZ) return { close: ['rr'], hedgeTo: 0, reason: 'Skew reverted, z ' + z.toFixed(2) };
    if (held > p.maxHoldDays) return { close: ['rr'], hedgeTo: 0, reason: 'Max hold' };
    if (Math.min(...legs.map((l) => l.dte)) < 7) return { close: ['rr'], hedgeTo: 0, reason: 'Roll window' };
    return ctx.isClose ? { hedgeTo: 0, reason: 'Daily hedge' } : {};
  }
  if (!ctx.isOpen || Math.abs(z) < p.entryZ) return {};
  // z < 0: puts unusually rich versus calls, so sell the put and buy the call.
  const dir = z < 0 ? 1 : -1;
  const kc = ctx.strikeForDelta(exp, 'C', 0.25);
  const kp = ctx.strikeForDelta(exp, 'P', -0.25);
  s.openedAt = ctx.time;
  return {
    orders: [
      { expiry: exp, strike: kc, right: 'C', qty: dir * p.contracts, tag: 'rr' },
      { expiry: exp, strike: kp, right: 'P', qty: -dir * p.contracts, tag: 'rr' },
    ],
    hedgeTo: 0,
    reason: (dir > 0 ? 'Long' : 'Short') + ' risk reversal, z ' + z.toFixed(2),
  };
}
`;

const CALENDAR = `// Term-structure arbitrage: when the front trades rich to the back,
// sell the front ATM straddle and buy the back one (double calendar).
function onTick(ctx) {
  const p = ctx.params;
  const s = ctx.state;
  const legs = ctx.byTag('calendar');
  if (legs.length) {
    const ratio = ctx.atmIv(s.front) / ctx.atmIv(s.back);
    const value = legs.reduce((a, l) => a + l.mark * l.qty, 0) / p.contracts;
    const ret = (value - s.debit) / Math.abs(s.debit);
    if (ratio <= p.exitRatio) return { close: ['calendar'], hedgeTo: 0, reason: 'Term structure normalised' };
    if (ret >= p.takeProfit) return { close: ['calendar'], hedgeTo: 0, reason: 'Take profit' };
    if (ret <= -p.stopLoss) return { close: ['calendar'], hedgeTo: 0, reason: 'Stop loss' };
    if (Math.min(...legs.map((l) => l.dte)) <= 2) return { close: ['calendar'], hedgeTo: 0, reason: 'Front expiry' };
    return ctx.isClose ? { hedgeTo: 0, reason: 'Daily hedge' } : {};
  }
  if (!ctx.isOpen) return {};
  const front = ctx.expiry(p.frontDte, 4);
  const back = ctx.expiry(p.backDte, p.frontDte + 10);
  if (!front || !back || front === back) return {};
  const ratio = ctx.atmIv(front) / ctx.atmIv(back);
  if (ratio < p.entryRatio) return {};
  const k = ctx.atm(front);
  const kb = ctx.strike(back, k);
  const fc = ctx.quote(front, k, 'C');
  const fp = ctx.quote(front, k, 'P');
  const bc = ctx.quote(back, kb, 'C');
  const bp = ctx.quote(back, kb, 'P');
  if (!fc || !fp || !bc || !bp) return {};
  s.front = front;
  s.back = back;
  s.debit = bc.mid + bp.mid - fc.mid - fp.mid;
  return {
    orders: [
      { expiry: front, strike: k, right: 'C', qty: -p.contracts, tag: 'calendar' },
      { expiry: front, strike: k, right: 'P', qty: -p.contracts, tag: 'calendar' },
      { expiry: back, strike: kb, right: 'C', qty: p.contracts, tag: 'calendar' },
      { expiry: back, strike: kb, right: 'P', qty: p.contracts, tag: 'calendar' },
    ],
    hedgeTo: 0,
    reason: 'Front/back IV ' + ratio.toFixed(3),
  };
}
`;

const FLY = `// 0DTE iron fly, only on quiet days: skip when IV is high or realized
// vol is running hot versus implied. Held to the close unless stopped.
function onTick(ctx) {
  const p = ctx.params;
  const legs = ctx.byTag('fly');
  if (legs.length) {
    const toClose = -legs.reduce((s, l) => s + l.mark * l.qty, 0) / p.contracts;
    if (toClose >= p.stopMult * ctx.state.credit) return { close: ['fly'], reason: 'Stop' };
    return {};
  }
  if (!ctx.isOpen) return {};
  const exp = ctx.zeroDte();
  if (!exp) return {};
  const iv = ctx.atmIv(exp);
  const rv = ctx.realizedVol(14);
  if (iv > p.maxIv || rv / iv > p.maxRvIv) return {};
  const k = ctx.atm(exp);
  const dte = ctx.expiries().find((e) => e.id === exp).dte;
  const move = ctx.spot * iv * Math.sqrt(Math.max(dte, 0.1) / 365) * p.wingSd;
  const lo = ctx.strike(exp, k - move);
  const hi = ctx.strike(exp, k + move);
  const c = ctx.quote(exp, k, 'C');
  const q = ctx.quote(exp, k, 'P');
  const wl = ctx.quote(exp, lo, 'P');
  const wh = ctx.quote(exp, hi, 'C');
  if (!c || !q || !wl || !wh || lo >= k || hi <= k) return {};
  ctx.state.credit = c.mid + q.mid - wl.mid - wh.mid;
  return {
    orders: [
      { expiry: exp, strike: lo, right: 'P', qty: p.contracts, tag: 'fly' },
      { expiry: exp, strike: k, right: 'P', qty: -p.contracts, tag: 'fly' },
      { expiry: exp, strike: k, right: 'C', qty: -p.contracts, tag: 'fly' },
      { expiry: exp, strike: hi, right: 'C', qty: p.contracts, tag: 'fly' },
    ],
    reason: 'Iron fly, wings ±' + Math.round(move),
  };
}
`;

export const STRATEGIES: StrategyDef[] = [
  {
    id: 'vrp',
    name: 'Delta-hedged short strangle',
    short: 'VRP harvester',
    blurb: 'Sells a 16Δ strangle, hedges delta inside a band, exits on profit, stop or time.',
    regime: 'calm',
    params: [
      { key: 'dte', label: 'Target DTE', min: 7, max: 90, step: 1, value: 30, unit: 'd' },
      { key: 'delta', label: 'Short delta', min: 0.05, max: 0.4, step: 0.01, value: 0.16, unit: 'Δ' },
      { key: 'profitTake', label: 'Profit take', min: 0.1, max: 0.9, step: 0.05, value: 0.5, unit: '%' },
      { key: 'stopLoss', label: 'Stop loss', min: 0.5, max: 4, step: 0.1, value: 2, unit: '×' },
      { key: 'exitDte', label: 'Exit DTE', min: 0, max: 30, step: 1, value: 7, unit: 'd' },
      { key: 'hedgeBand', label: 'Hedge band', min: 0.02, max: 0.5, step: 0.01, value: 0.1, unit: 'Δ' },
      { key: 'contracts', label: 'Contracts', min: 1, max: 50, step: 1, value: 5, unit: 'ct' },
    ],
    source: VRP,
  },
  {
    id: 'gamma',
    name: 'Long gamma scalper',
    short: 'Volatility breakout',
    blurb: 'Buys ATM straddles when realized outruns implied and scalps the hedge.',
    regime: 'volmageddon',
    params: [
      { key: 'dte', label: 'Target DTE', min: 7, max: 60, step: 1, value: 21, unit: 'd' },
      { key: 'entryRatio', label: 'RV / IV entry', min: 0.5, max: 2, step: 0.05, value: 0.85, unit: '×' },
      { key: 'rvWindow', label: 'RV window', min: 7, max: 70, step: 1, value: 21, unit: 'steps' },
      { key: 'hedgeEvery', label: 'Hedge every', min: 1, max: 8, step: 1, value: 2, unit: 'steps' },
      { key: 'maxHoldDays', label: 'Max hold', min: 1, max: 30, step: 1, value: 10, unit: 'd' },
      { key: 'takeProfit', label: 'Take profit', min: 0.1, max: 2, step: 0.05, value: 0.35, unit: '%' },
      { key: 'contracts', label: 'Contracts', min: 1, max: 50, step: 1, value: 5, unit: 'ct' },
    ],
    source: GAMMA,
  },
  {
    id: 'skew',
    name: '25Δ skew mean reversion',
    short: 'Risk reversal',
    blurb: 'Trades the 25Δ risk reversal against its rolling z-score, delta-hedged daily.',
    regime: 'calm',
    params: [
      { key: 'dte', label: 'Target DTE', min: 14, max: 90, step: 1, value: 30, unit: 'd' },
      { key: 'lookbackDays', label: 'Lookback', min: 8, max: 60, step: 1, value: 20, unit: 'd' },
      { key: 'entryZ', label: 'Entry z', min: 0.5, max: 3, step: 0.1, value: 1.4, unit: 'σ' },
      { key: 'exitZ', label: 'Exit z', min: 0, max: 1.5, step: 0.05, value: 0.3, unit: 'σ' },
      { key: 'maxHoldDays', label: 'Max hold', min: 2, max: 30, step: 1, value: 12, unit: 'd' },
      { key: 'contracts', label: 'Contracts', min: 1, max: 50, step: 1, value: 5, unit: 'ct' },
    ],
    source: SKEW,
  },
  {
    id: 'calendar',
    name: 'Calendar term-structure arbitrage',
    short: 'Term structure',
    blurb: 'Sells the front straddle against the back when the curve inverts.',
    regime: 'fomc',
    params: [
      { key: 'frontDte', label: 'Front DTE', min: 3, max: 30, step: 1, value: 10, unit: 'd' },
      { key: 'backDte', label: 'Back DTE', min: 20, max: 120, step: 1, value: 45, unit: 'd' },
      { key: 'entryRatio', label: 'Entry ratio', min: 0.9, max: 1.4, step: 0.01, value: 1.04, unit: '×' },
      { key: 'exitRatio', label: 'Exit ratio', min: 0.8, max: 1.2, step: 0.01, value: 0.97, unit: '×' },
      { key: 'takeProfit', label: 'Take profit', min: 0.05, max: 1, step: 0.05, value: 0.25, unit: '%' },
      { key: 'stopLoss', label: 'Stop loss', min: 0.1, max: 1, step: 0.05, value: 0.5, unit: '%' },
      { key: 'contracts', label: 'Contracts', min: 1, max: 50, step: 1, value: 5, unit: 'ct' },
    ],
    source: CALENDAR,
  },
  {
    id: 'fly',
    name: '0DTE regime-filtered iron fly',
    short: '0DTE iron fly',
    blurb: 'Sells a same-day ATM fly on quiet days only, wings at the expected move.',
    regime: 'squeeze',
    params: [
      { key: 'wingSd', label: 'Wing width', min: 0.5, max: 2.5, step: 0.05, value: 1, unit: 'σ' },
      { key: 'maxIv', label: 'Max ATM IV', min: 0.05, max: 1, step: 0.01, value: 0.35, unit: '%' },
      { key: 'maxRvIv', label: 'Max RV / IV', min: 0.3, max: 2, step: 0.05, value: 1.1, unit: '×' },
      { key: 'stopMult', label: 'Stop', min: 1.1, max: 4, step: 0.1, value: 1.8, unit: '×' },
      { key: 'contracts', label: 'Contracts', min: 1, max: 50, step: 1, value: 5, unit: 'ct' },
    ],
    source: FLY,
  },
];

export function paramValues(def: StrategyDef): Record<string, number> {
  return Object.fromEntries(def.params.map((p) => [p.key, p.value]));
}
