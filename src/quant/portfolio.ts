/**
 * Multi-leg option positions: valuation, aggregated Greeks, expiry payoff and
 * T+n theoretical P&L curves, break-evens, probability of profit / expected
 * value under the surface-implied risk-neutral density, and institutional
 * one-click templates.
 */
import { bsmGreeks, bsmPrice, type Greeks, type OptionRight } from './bsm';
import { normPdf } from './math';
import { MS_PER_DAY, MS_PER_YEAR, type ExpirySlice, type MarketSnapshot } from './types';

export interface Leg {
  id: string;
  expiryId: string;
  expiryMs: number;
  expiryLabel: string;
  strike: number;
  right: OptionRight;
  /** Signed contracts: + long, − short. */
  qty: number;
  /** Premium per unit at entry (always ≥ 0). */
  entryPrice: number;
  entryIv: number;
  multiplier: number;
}

export interface ValuationContext {
  spot: number;
  r: number;
  q: number;
  nowMs: number;
  /** Current implied vol for a leg (sticky strike); falls back to entry IV. */
  ivOf: (leg: Leg) => number;
}

export const GREEK_KEYS = ['delta', 'gamma', 'vega', 'thetaDay', 'vanna', 'charm', 'volga'] as const;
export type GreekKey = (typeof GREEK_KEYS)[number];

export interface PositionGreeks {
  value: number;
  pnl: number;
  /** Share-equivalent delta (Δ·qty·mult). */
  delta: number;
  /** Δ change per 1 point of spot. */
  gamma: number;
  /** $ per 1 vol point. */
  vega: number;
  /** $ per calendar day. */
  thetaDay: number;
  /** Δ (shares) per 1 vol point. */
  vanna: number;
  /** Δ (shares) per calendar day. */
  charm: number;
  /** $ vega change per 1 vol point. */
  volga: number;
  rho: number;
}

export function yearsTo(expiryMs: number, nowMs: number): number {
  return Math.max((expiryMs - nowMs) / MS_PER_YEAR, 0);
}

export function legGreeks(leg: Leg, S: number, nowMs: number, iv: number, r: number, q: number): Greeks {
  return bsmGreeks(S, leg.strike, yearsTo(leg.expiryMs, nowMs), r, q, Math.max(iv, 1e-4), leg.right);
}

export function portfolioGreeks(legs: readonly Leg[], ctx: ValuationContext, shift?: { spot?: number; ivShift?: number; daysForward?: number }): PositionGreeks {
  const S = shift?.spot ?? ctx.spot;
  const now = ctx.nowMs + (shift?.daysForward ?? 0) * MS_PER_DAY;
  const out: PositionGreeks = { value: 0, pnl: 0, delta: 0, gamma: 0, vega: 0, thetaDay: 0, vanna: 0, charm: 0, volga: 0, rho: 0 };
  for (const leg of legs) {
    const iv = Math.max(ctx.ivOf(leg) + (shift?.ivShift ?? 0), 0.005);
    const g = legGreeks(leg, S, now, iv, ctx.r, ctx.q);
    const n = leg.qty * leg.multiplier;
    out.value += g.price * n;
    out.pnl += (g.price - leg.entryPrice) * n;
    out.delta += g.delta * n;
    out.gamma += g.gamma * n;
    out.vega += g.vega * n * 0.01;
    out.thetaDay += g.thetaDay * n;
    out.vanna += g.vanna * n * 0.01;
    out.charm += (g.charm * n) / 365;
    out.volga += g.volga * n * 0.0001;
    out.rho += g.rho * n * 0.01;
  }
  return out;
}

/** Net premium paid (+) or received (−) at entry. */
export function netPremium(legs: readonly Leg[]): number {
  let s = 0;
  for (const l of legs) s += l.entryPrice * l.qty * l.multiplier;
  return s;
}

export interface PayoffCurves {
  spots: number[];
  /** P&L at the first expiry (later legs valued at their remaining T). */
  expiry: number[];
  /** Theoretical P&L at now + daysForward with ivShift. */
  tplus: number[];
  greeks: Record<GreekKey, number[]>;
  horizonMs: number;
}

/** Value of a leg at an instant; legs already expired settle at intrinsic. */
function legValueAt(leg: Leg, S: number, atMs: number, iv: number, r: number, q: number): number {
  const T = yearsTo(leg.expiryMs, atMs);
  if (T <= 0) return leg.right === 'C' ? Math.max(S - leg.strike, 0) : Math.max(leg.strike - S, 0);
  return bsmPrice(S, leg.strike, T, r, q, Math.max(iv, 0.005), leg.right);
}

export function payoffCurves(
  legs: readonly Leg[],
  ctx: ValuationContext,
  opts: { lo: number; hi: number; points?: number; daysForward: number; ivShift: number },
): PayoffCurves {
  const n = opts.points ?? 161;
  const spots: number[] = [];
  for (let i = 0; i < n; i++) spots.push(opts.lo + ((opts.hi - opts.lo) * i) / (n - 1));
  const horizonMs = legs.length ? Math.min(...legs.map((l) => l.expiryMs)) : ctx.nowMs;
  const tMs = Math.min(ctx.nowMs + opts.daysForward * MS_PER_DAY, horizonMs);
  const expiry: number[] = [];
  const tplus: number[] = [];
  const greeks = Object.fromEntries(GREEK_KEYS.map((k) => [k, [] as number[]])) as unknown as Record<GreekKey, number[]>;
  const ivs = legs.map((l) => ctx.ivOf(l));
  for (const S of spots) {
    let pe = 0;
    let pt = 0;
    for (let j = 0; j < legs.length; j++) {
      const l = legs[j];
      const m = l.qty * l.multiplier;
      pe += (legValueAt(l, S, horizonMs, ivs[j] + opts.ivShift, ctx.r, ctx.q) - l.entryPrice) * m;
      pt += (legValueAt(l, S, tMs, ivs[j] + opts.ivShift, ctx.r, ctx.q) - l.entryPrice) * m;
    }
    expiry.push(pe);
    tplus.push(pt);
    const g = portfolioGreeks(legs, { ...ctx, nowMs: tMs }, { spot: S, ivShift: opts.ivShift });
    for (const k of GREEK_KEYS) greeks[k].push(g[k]);
  }
  return { spots, expiry, tplus, greeks, horizonMs };
}

/** Zero crossings of a sampled curve, refined by linear interpolation. */
export function breakevens(xs: readonly number[], ys: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < xs.length; i++) {
    const a = ys[i];
    const b = ys[i + 1];
    if (a === 0) out.push(xs[i]);
    else if (a * b < 0) out.push(xs[i] + ((xs[i + 1] - xs[i]) * a) / (a - b));
  }
  return out;
}

export interface ProfitStats {
  pop: number;
  expectedValue: number;
  maxProfit: number;
  maxLoss: number;
  /** True when profit/loss keeps growing at the edge of the grid. */
  unboundedProfit: boolean;
  unboundedLoss: boolean;
}

/**
 * Probability of profit and expected P&L at the horizon, integrating the
 * curve against a risk-neutral density of S_T (pdf in spot space).
 */
export function profitStats(spots: readonly number[], pnl: readonly number[], pdf: (S: number) => number): ProfitStats {
  let mass = 0;
  let win = 0;
  let ev = 0;
  for (let i = 0; i < spots.length; i++) {
    const dS = i === 0 ? spots[1] - spots[0] : i === spots.length - 1 ? spots[i] - spots[i - 1] : 0.5 * (spots[i + 1] - spots[i - 1]);
    const f = Math.max(pdf(spots[i]), 0) * dS;
    mass += f;
    ev += f * pnl[i];
    if (pnl[i] > 0) win += f;
  }
  const n = pnl.length;
  const maxProfit = Math.max(...pnl);
  const maxLoss = Math.min(...pnl);
  const edgeUp = n > 2 ? pnl[n - 1] - pnl[n - 2] : 0;
  const edgeDn = n > 2 ? pnl[0] - pnl[1] : 0;
  return {
    pop: mass > 0 ? win / mass : 0,
    expectedValue: mass > 0 ? ev / mass : 0,
    maxProfit,
    maxLoss,
    unboundedProfit: (edgeUp > 1e-9 && pnl[n - 1] === maxProfit) || (edgeDn > 1e-9 && pnl[0] === maxProfit),
    unboundedLoss: (edgeUp < -1e-9 && pnl[n - 1] === maxLoss) || (edgeDn < -1e-9 && pnl[0] === maxLoss),
  };
}

/** Log-normal density of S_T with forward F and total variance w. */
export function lognormalPdf(F: number, w: number): (S: number) => number {
  const sd = Math.sqrt(Math.max(w, 1e-12));
  return (S: number) => {
    if (S <= 0) return 0;
    const z = (Math.log(S / F) + 0.5 * w) / sd;
    return normPdf(z) / (S * sd);
  };
}

// ───────────────────────── Templates ─────────────────────────

export type TemplateId = 'iron-condor' | 'calendar' | 'diagonal' | 'put-backspread' | 'jade-lizard' | 'strangle' | 'iron-fly-0dte';

export const TEMPLATES: { id: TemplateId; name: string; blurb: string }[] = [
  { id: 'iron-condor', name: 'Iron condor', blurb: 'Short 16Δ strangle, long 5Δ wings. Defined-risk premium.' },
  { id: 'calendar', name: 'Calendar spread', blurb: 'Sell front ATM call, buy the next month. Long forward vol.' },
  { id: 'diagonal', name: 'Diagonal', blurb: 'Sell front 30Δ call against a back-month 60Δ call.' },
  { id: 'put-backspread', name: 'Put ratio backspread', blurb: 'Sell one 40Δ put, buy two 20Δ puts. Crash convexity.' },
  { id: 'jade-lizard', name: 'Jade lizard', blurb: 'Short put + short call spread; no upside risk if credit ≥ width.' },
  { id: 'strangle', name: 'Delta-neutral strangle', blurb: 'Short 16Δ call and put sized to flat delta.' },
  { id: 'iron-fly-0dte', name: '0DTE iron fly', blurb: 'Short same-day ATM straddle with wings at the 1σ move.' },
];

let legSeq = 0;
export function newLegId(): string {
  legSeq += 1;
  return `L${Date.now().toString(36)}${legSeq.toString(36)}`;
}

export function makeLeg(snapshot: MarketSnapshot, e: ExpirySlice, strike: number, right: OptionRight, qty: number): Leg | null {
  const q = e.quotes.find((x) => x.strike === strike && x.right === right);
  if (!q) return null;
  return {
    id: newLegId(),
    expiryId: e.id,
    expiryMs: e.expiryMs,
    expiryLabel: e.label,
    strike,
    right,
    qty,
    entryPrice: q.mark,
    entryIv: q.iv,
    multiplier: snapshot.multiplier,
  };
}

function nearestExpiry(snapshot: MarketSnapshot, dte: number, minDte = 0.2): ExpirySlice | null {
  let best: ExpirySlice | null = null;
  let bd = Infinity;
  for (const e of snapshot.expiries) {
    if (e.dte < minDte) continue;
    const d = Math.abs(e.dte - dte);
    if (d < bd) {
      bd = d;
      best = e;
    }
  }
  return best;
}

function strikeByDelta(e: ExpirySlice, right: OptionRight, target: number): number {
  let best = e.strikes[0];
  let bd = Infinity;
  for (const q of e.quotes) {
    if (q.right !== right) continue;
    const d = Math.abs(q.delta - target);
    if (d < bd) {
      bd = d;
      best = q.strike;
    }
  }
  return best;
}

function atmStrike(e: ExpirySlice): number {
  let best = e.strikes[0];
  let bd = Infinity;
  for (const k of e.strikes) {
    const d = Math.abs(k - e.forward);
    if (d < bd) {
      bd = d;
      best = k;
    }
  }
  return best;
}

function nearestStrike(e: ExpirySlice, x: number): number {
  let best = e.strikes[0];
  let bd = Infinity;
  for (const k of e.strikes) {
    const d = Math.abs(k - x);
    if (d < bd) {
      bd = d;
      best = k;
    }
  }
  return best;
}

export function buildTemplate(id: TemplateId, snapshot: MarketSnapshot, contracts = 1): Leg[] {
  const out: (Leg | null)[] = [];
  const S = snapshot.spot;
  switch (id) {
    case 'iron-condor': {
      const e = nearestExpiry(snapshot, 35, 7);
      if (!e) break;
      out.push(makeLeg(snapshot, e, strikeByDelta(e, 'P', -0.05), 'P', contracts));
      out.push(makeLeg(snapshot, e, strikeByDelta(e, 'P', -0.16), 'P', -contracts));
      out.push(makeLeg(snapshot, e, strikeByDelta(e, 'C', 0.16), 'C', -contracts));
      out.push(makeLeg(snapshot, e, strikeByDelta(e, 'C', 0.05), 'C', contracts));
      break;
    }
    case 'calendar': {
      const f = nearestExpiry(snapshot, 30, 7);
      const b = f ? snapshot.expiries.find((x) => x.dte > f.dte + 20) ?? null : null;
      if (!f || !b) break;
      const k = atmStrike(f);
      out.push(makeLeg(snapshot, f, k, 'C', -contracts));
      out.push(makeLeg(snapshot, b, nearestStrike(b, k), 'C', contracts));
      break;
    }
    case 'diagonal': {
      const f = nearestExpiry(snapshot, 30, 7);
      const b = f ? snapshot.expiries.find((x) => x.dte > f.dte + 25) ?? null : null;
      if (!f || !b) break;
      out.push(makeLeg(snapshot, f, strikeByDelta(f, 'C', 0.3), 'C', -contracts));
      out.push(makeLeg(snapshot, b, strikeByDelta(b, 'C', 0.6), 'C', contracts));
      break;
    }
    case 'put-backspread': {
      const e = nearestExpiry(snapshot, 45, 7);
      if (!e) break;
      out.push(makeLeg(snapshot, e, strikeByDelta(e, 'P', -0.4), 'P', -contracts));
      out.push(makeLeg(snapshot, e, strikeByDelta(e, 'P', -0.2), 'P', 2 * contracts));
      break;
    }
    case 'jade-lizard': {
      const e = nearestExpiry(snapshot, 35, 7);
      if (!e) break;
      const kc = strikeByDelta(e, 'C', 0.25);
      const idx = e.strikes.indexOf(kc);
      const kc2 = e.strikes[Math.min(idx + 2, e.strikes.length - 1)];
      out.push(makeLeg(snapshot, e, strikeByDelta(e, 'P', -0.3), 'P', -contracts));
      out.push(makeLeg(snapshot, e, kc, 'C', -contracts));
      out.push(makeLeg(snapshot, e, kc2, 'C', contracts));
      break;
    }
    case 'strangle': {
      const e = nearestExpiry(snapshot, 30, 7);
      if (!e) break;
      const kc = strikeByDelta(e, 'C', 0.16);
      const kp = strikeByDelta(e, 'P', -0.16);
      const qc = e.quotes.find((x) => x.strike === kc && x.right === 'C');
      const qp = e.quotes.find((x) => x.strike === kp && x.right === 'P');
      let nc = contracts;
      let np = contracts;
      if (qc && qp && Math.abs(qp.delta) > 1e-6) {
        // Size the put leg so contract deltas cancel.
        const ratio = qc.delta / Math.abs(qp.delta);
        if (ratio > 1) np = Math.max(1, Math.round(contracts * ratio));
        else nc = Math.max(1, Math.round(contracts / ratio));
      }
      out.push(makeLeg(snapshot, e, kc, 'C', -nc));
      out.push(makeLeg(snapshot, e, kp, 'P', -np));
      break;
    }
    case 'iron-fly-0dte': {
      const e = snapshot.expiries.find((x) => x.T > 0) ?? null;
      if (!e) break;
      const k = atmStrike(e);
      const move = S * Math.max(e.atmIv, 0.05) * Math.sqrt(Math.max(e.T, 1 / 365 / 6));
      out.push(makeLeg(snapshot, e, nearestStrike(e, k - move), 'P', contracts));
      out.push(makeLeg(snapshot, e, k, 'P', -contracts));
      out.push(makeLeg(snapshot, e, k, 'C', -contracts));
      out.push(makeLeg(snapshot, e, nearestStrike(e, k + move), 'C', contracts));
      break;
    }
  }
  return out.filter((l): l is Leg => l !== null);
}

export function describeLeg(l: Leg): string {
  const side = l.qty > 0 ? '+' : '−';
  return `${side}${Math.abs(l.qty)} ${l.expiryLabel} ${l.strike}${l.right}`;
}
