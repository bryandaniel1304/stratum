/**
 * Portfolio risk: full-revaluation stress grids, macro shock scenarios,
 * risk-based (portfolio-margin style) requirement and Monte Carlo VaR / CVaR
 * on Heston + jump paths.
 */
import { bsmPrice } from './bsm';
import { expectedAvgVariance, hestonQEStep, type HestonJumpParams } from './heston';
import type { Leg, ValuationContext } from './portfolio';
import { Rng } from './rng';
import { MS_PER_DAY, MS_PER_YEAR } from './types';

export interface Scenario {
  /** Relative spot move (−0.12 = −12%). */
  spot: number;
  /** Relative IV move (0.45 = +45%, vols scale multiplicatively). */
  iv: number;
  /** Absolute rate shift (0.01 = +100 bp). */
  rate: number;
  /** Calendar days elapsed. */
  days: number;
}

export const ZERO_SCENARIO: Scenario = { spot: 0, iv: 0, rate: 0, days: 0 };

export interface MacroShock {
  id: 'flash' | 'crush' | 'meltup' | 'rates' | 'weekend';
  name: string;
  detail: string;
  scenario: Scenario;
}

export const MACRO_SHOCKS: MacroShock[] = [
  { id: 'flash', name: 'Flash crash', detail: '−12% spot, +45% IV', scenario: { spot: -0.12, iv: 0.45, rate: 0, days: 0 } },
  { id: 'crush', name: 'IV crush', detail: '−35% IV', scenario: { spot: 0, iv: -0.35, rate: 0, days: 0 } },
  { id: 'meltup', name: 'Right-tail melt-up', detail: '+10% spot, +15% IV', scenario: { spot: 0.1, iv: 0.15, rate: 0, days: 0 } },
  { id: 'rates', name: 'Rate shock', detail: '+100 bp', scenario: { spot: 0, iv: 0, rate: 0.01, days: 0 } },
  { id: 'weekend', name: 'Weekend theta burn', detail: '3 calendar days', scenario: { spot: 0, iv: 0, rate: 0, days: 3 } },
];

export function combineScenarios(list: readonly Scenario[]): Scenario {
  let spot = 1;
  let iv = 1;
  let rate = 0;
  let days = 0;
  for (const s of list) {
    spot *= 1 + s.spot;
    iv *= 1 + s.iv;
    rate += s.rate;
    days += s.days;
  }
  return { spot: spot - 1, iv: iv - 1, rate, days };
}

function legValue(leg: Leg, S: number, atMs: number, iv: number, r: number, q: number): number {
  const T = (leg.expiryMs - atMs) / MS_PER_YEAR;
  if (T <= 0) return leg.right === 'C' ? Math.max(S - leg.strike, 0) : Math.max(leg.strike - S, 0);
  return bsmPrice(S, leg.strike, T, r, q, Math.max(iv, 0.005), leg.right);
}

/** Current mark-to-model value of the position (options only). */
export function positionValue(legs: readonly Leg[], ctx: ValuationContext): number {
  let v = 0;
  for (const l of legs) v += legValue(l, ctx.spot, ctx.nowMs, ctx.ivOf(l), ctx.r, ctx.q) * l.qty * l.multiplier;
  return v;
}

/** Full-revaluation P&L of a scenario relative to the current value. */
export function scenarioPnl(legs: readonly Leg[], ctx: ValuationContext, sc: Scenario, shares = 0, base?: number): number {
  const v0 = base ?? positionValue(legs, ctx);
  const S = ctx.spot * (1 + sc.spot);
  const at = ctx.nowMs + sc.days * MS_PER_DAY;
  let v = 0;
  for (const l of legs) v += legValue(l, S, at, ctx.ivOf(l) * (1 + sc.iv), ctx.r + sc.rate, ctx.q) * l.qty * l.multiplier;
  return v - v0 + shares * (S - ctx.spot);
}

export interface StressGrid {
  spotShocks: number[];
  ivShocks: number[];
  /** pnl[iv][spot] */
  pnl: number[][];
  min: number;
  max: number;
}

export function stressGrid(legs: readonly Leg[], ctx: ValuationContext, spotShocks: number[], ivShocks: number[], base: Scenario = ZERO_SCENARIO): StressGrid {
  const v0 = positionValue(legs, ctx);
  let min = Infinity;
  let max = -Infinity;
  const pnl = ivShocks.map((iv) =>
    spotShocks.map((s) => {
      const sc = combineScenarios([base, { spot: s, iv, rate: 0, days: 0 }]);
      const p = scenarioPnl(legs, ctx, sc, 0, v0);
      if (p < min) min = p;
      if (p > max) max = p;
      return p;
    }),
  );
  return { spotShocks, ivShocks, pnl, min, max };
}

export interface MarginResult {
  requirement: number;
  worst: Scenario;
  worstPnl: number;
}

/**
 * Risk-based margin in the spirit of portfolio margining (TIMS): the worst
 * loss over a spot (±12%) × IV (−25%/0/+35%) grid, floored at $37.50 per
 * 100-multiplier contract.
 */
export function riskMargin(legs: readonly Leg[], ctx: ValuationContext, shares = 0): MarginResult {
  const v0 = positionValue(legs, ctx);
  let worstPnl = 0;
  let worst: Scenario = ZERO_SCENARIO;
  for (let i = -4; i <= 4; i++) {
    for (const iv of [-0.25, 0, 0.35]) {
      const sc: Scenario = { spot: i * 0.03, iv, rate: 0, days: 0 };
      const p = scenarioPnl(legs, ctx, sc, shares, v0);
      if (p < worstPnl) {
        worstPnl = p;
        worst = sc;
      }
    }
  }
  let floor = 0;
  for (const l of legs) floor += 37.5 * Math.abs(l.qty) * (l.multiplier / 100);
  return { requirement: Math.max(-worstPnl, floor), worst, worstPnl };
}

export interface VarOptions {
  horizonDays: number;
  paths: number;
  seed: number;
  v0: number;
  heston: HestonJumpParams;
  /** Real-world drift (annual) applied on top of r − q. */
  drift?: number;
  shares?: number;
}

export interface VarResult {
  var95: number;
  var99: number;
  cvar95: number;
  cvar99: number;
  mean: number;
  sd: number;
  min: number;
  max: number;
  histogram: { x0: number; dx: number; counts: number[] };
  paths: number;
}

/**
 * Monte Carlo VaR / Expected Shortfall over `horizonDays` (daily QE steps).
 * At the horizon each leg's IV scales with the ratio of the 30-day
 * variance-swap level, so vol-of-vol and the spot/vol correlation feed P&L.
 */
export function monteCarloVar(legs: readonly Leg[], ctx: ValuationContext, opts: VarOptions): VarResult {
  const rng = new Rng(opts.seed);
  const n = Math.max(100, opts.paths);
  const dt = 1 / 365;
  const mu = ctx.r - ctx.q + (opts.drift ?? 0);
  const v0 = positionValue(legs, ctx);
  const base30 = expectedAvgVariance(opts.v0, opts.heston, 30 / 365);
  const at = ctx.nowMs + opts.horizonDays * MS_PER_DAY;
  const ivs = legs.map((l) => ctx.ivOf(l));
  const pnl = new Float64Array(n);
  const shares = opts.shares ?? 0;
  for (let p = 0; p < n; p++) {
    let ls = Math.log(ctx.spot);
    let v = opts.v0;
    for (let d = 0; d < opts.horizonDays; d++) {
      const r = hestonQEStep(ls, v, opts.heston, mu, dt, rng);
      ls = r.logS;
      v = r.v;
    }
    const S = Math.exp(ls);
    const m = Math.sqrt(expectedAvgVariance(v, opts.heston, 30 / 365) / base30);
    let val = 0;
    for (let j = 0; j < legs.length; j++) {
      const l = legs[j];
      val += legValue(l, S, at, ivs[j] * m, ctx.r, ctx.q) * l.qty * l.multiplier;
    }
    pnl[p] = val - v0 + shares * (S - ctx.spot);
  }
  const sorted = Array.from(pnl).sort((a, b) => a - b);
  const q = (x: number): number => {
    const pos = x * (n - 1);
    const i = Math.floor(pos);
    const f = pos - i;
    return i + 1 < n ? sorted[i] * (1 - f) + sorted[i + 1] * f : sorted[i];
  };
  const tailMean = (x: number): number => {
    const cut = Math.max(1, Math.floor(x * n));
    let s = 0;
    for (let i = 0; i < cut; i++) s += sorted[i];
    return s / cut;
  };
  let mean = 0;
  for (const x of sorted) mean += x;
  mean /= n;
  let ss = 0;
  for (const x of sorted) ss += (x - mean) ** 2;
  const sd = Math.sqrt(ss / (n - 1));
  const min = sorted[0];
  const max = sorted[n - 1];
  const bins = 48;
  const dx = (max - min) / bins || 1;
  const counts = Array.from({ length: bins }, () => 0);
  for (const x of sorted) counts[Math.min(bins - 1, Math.floor((x - min) / dx))]++;
  return {
    var95: -q(0.05),
    var99: -q(0.01),
    cvar95: -tailMean(0.05),
    cvar99: -tailMean(0.01),
    mean,
    sd,
    min,
    max,
    histogram: { x0: min, dx, counts },
    paths: n,
  };
}
