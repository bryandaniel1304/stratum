/**
 * Dealer positioning: per-strike and aggregate Gamma (GEX), Vanna (VEX) and
 * Charm (CEX) exposure, zero-gamma flip, call/put walls, max pain and
 * expected-move bands.
 *
 * Units (per strike, summed over expiries):
 *   GEX  — $ change in dealer delta for a 1% spot move:  s·Γ·OI·mult·S²·0.01
 *   VEX  — $ change in dealer delta for +1 vol point:    s·Vanna·OI·mult·S·0.01
 *   CEX  — $ change in dealer delta per calendar day:    s·Charm·OI·mult·S/365
 * where s is the dealer sign from the chosen positioning convention.
 */
import { bsmGreeks, type OptionRight } from './bsm';
import type { ExpirySlice, MarketSnapshot } from './types';

export type DealerConvention = 'classic' | 'inverse' | 'dealer-short' | 'dealer-long';

export const CONVENTIONS: Record<DealerConvention, { name: string; blurb: string }> = {
  classic: { name: 'Long calls, short puts', blurb: 'Customers overwrite calls and buy puts (standard GEX model).' },
  inverse: { name: 'Short calls, long puts', blurb: 'Customers chase calls and sell puts (squeeze model).' },
  'dealer-short': { name: 'Short everything', blurb: 'Customers are net buyers of all options.' },
  'dealer-long': { name: 'Long everything', blurb: 'Customers are net sellers of all options (vol supply).' },
};

export function dealerSign(conv: DealerConvention, right: OptionRight): number {
  switch (conv) {
    case 'classic':
      return right === 'C' ? 1 : -1;
    case 'inverse':
      return right === 'C' ? -1 : 1;
    case 'dealer-short':
      return -1;
    case 'dealer-long':
      return 1;
  }
}

export interface StrikeExposure {
  strike: number;
  gex: number;
  callGex: number;
  putGex: number;
  vex: number;
  cex: number;
  callOi: number;
  putOi: number;
}

export interface ExpectedMove {
  expiryId: string;
  label: string;
  dte: number;
  atmIv: number;
  sigma1: [number, number];
  sigma2: [number, number];
  pct: number;
}

export interface PositioningReport {
  spot: number;
  strikes: StrikeExposure[];
  totalGex: number;
  totalVex: number;
  totalCex: number;
  zeroGamma: number | null;
  callWall: number | null;
  putWall: number | null;
  maxPain: number | null;
  maxPainExpiry: string | null;
  expectedMove: ExpectedMove | null;
  regime: 'long-gamma' | 'short-gamma';
  gexCurve: { spot: number; gex: number }[];
}

export interface PositioningOptions {
  convention: DealerConvention;
  /** Only include expiries with DTE ≤ maxDte. */
  maxDte?: number;
  /** Spot range for the GEX-vs-spot curve (fraction either side). */
  curveRange?: number;
  curvePoints?: number;
}

function sliceList(snapshot: MarketSnapshot, maxDte: number): ExpirySlice[] {
  return snapshot.expiries.filter((e) => e.T > 0 && e.dte <= maxDte);
}

/** Per-contract constants for evaluating aggregate gamma at many hypothetical spots. */
export interface GammaBook {
  K: Float64Array;
  /** σ√T */
  sdT: Float64Array;
  /** (r − q + σ²/2)·T */
  drift: Float64Array;
  /** dealer sign · OI · multiplier · e^{−qT} */
  weight: Float64Array;
  n: number;
}

export function gammaBook(slices: readonly ExpirySlice[], conv: DealerConvention, mult: number): GammaBook {
  let n = 0;
  for (const e of slices) for (const qu of e.quotes) if (qu.oi > 0) n++;
  const K = new Float64Array(n);
  const sdT = new Float64Array(n);
  const drift = new Float64Array(n);
  const weight = new Float64Array(n);
  let i = 0;
  for (const e of slices) {
    for (const qu of e.quotes) {
      if (qu.oi <= 0) continue;
      const sd = qu.iv * Math.sqrt(e.T);
      K[i] = qu.strike;
      sdT[i] = sd;
      drift[i] = (e.r - e.q) * e.T + 0.5 * sd * sd;
      weight[i] = sd > 1e-10 ? dealerSign(conv, qu.right) * qu.oi * mult * Math.exp(-e.q * e.T) : 0;
      i++;
    }
  }
  return { K, sdT, drift, weight, n };
}

const INV_SQRT_2PI = 1 / Math.sqrt(2 * Math.PI);

/** Aggregate dealer GEX ($ per 1% move) at a hypothetical spot, sticky-strike IVs. */
export function gexFromBook(b: GammaBook, S: number): number {
  let total = 0;
  for (let i = 0; i < b.n; i++) {
    const w = b.weight[i];
    if (w === 0) continue;
    const sd = b.sdT[i];
    const d1 = (Math.log(S / b.K[i]) + b.drift[i]) / sd;
    if (d1 > 38 || d1 < -38) continue;
    // Γ·S² = e^{−qT} φ(d1) S / σ√T
    total += (w * Math.exp(-0.5 * d1 * d1) * INV_SQRT_2PI * S) / sd;
  }
  return total * 0.01;
}

/** Aggregate dealer GEX as a function of a hypothetical spot (sticky-strike IVs). */
export function gexAtSpot(snapshot: MarketSnapshot, slices: ExpirySlice[], conv: DealerConvention, S: number): number {
  return gexFromBook(gammaBook(slices, conv, snapshot.multiplier), S);
}

export function computePositioning(snapshot: MarketSnapshot, opts: PositioningOptions): PositioningReport {
  const { convention } = opts;
  const maxDte = opts.maxDte ?? 90;
  const S = snapshot.spot;
  const mult = snapshot.multiplier;
  const slices = sliceList(snapshot, maxDte);
  const byStrike = new Map<number, StrikeExposure>();
  let totalGex = 0;
  let totalVex = 0;
  let totalCex = 0;
  for (const e of slices) {
    // Greeks are evaluated at live spot (quotes carry them, but recompute for Black-76 feeds).
    for (const qu of e.quotes) {
      if (qu.oi <= 0) continue;
      const s = dealerSign(convention, qu.right);
      const gr = bsmGreeks(S, qu.strike, e.T, e.r, e.q, qu.iv, qu.right);
      const gex = s * gr.gamma * qu.oi * mult * S * S * 0.01;
      const vex = s * gr.vanna * qu.oi * mult * S * 0.01;
      const cex = (s * gr.charm * qu.oi * mult * S) / 365;
      let row = byStrike.get(qu.strike);
      if (!row) {
        row = { strike: qu.strike, gex: 0, callGex: 0, putGex: 0, vex: 0, cex: 0, callOi: 0, putOi: 0 };
        byStrike.set(qu.strike, row);
      }
      row.gex += gex;
      row.vex += vex;
      row.cex += cex;
      if (qu.right === 'C') {
        row.callGex += gex;
        row.callOi += qu.oi;
      } else {
        row.putGex += gex;
        row.putOi += qu.oi;
      }
      totalGex += gex;
      totalVex += vex;
      totalCex += cex;
    }
  }
  const strikes = [...byStrike.values()].sort((a, b) => a.strike - b.strike);

  // Walls: largest absolute call / put gamma concentration.
  let callWall: number | null = null;
  let putWall: number | null = null;
  let cBest = 0;
  let pBest = 0;
  for (const r of strikes) {
    if (Math.abs(r.callGex) > cBest) {
      cBest = Math.abs(r.callGex);
      callWall = r.strike;
    }
    if (Math.abs(r.putGex) > pBest) {
      pBest = Math.abs(r.putGex);
      putWall = r.strike;
    }
  }

  // GEX vs spot curve and zero-gamma flip (root nearest spot).
  const range = opts.curveRange ?? 0.12;
  const pts = opts.curvePoints ?? 49;
  const book = gammaBook(slices, convention, mult);
  const gexCurve: { spot: number; gex: number }[] = [];
  for (let i = 0; i < pts; i++) {
    const x = S * (1 - range + (2 * range * i) / (pts - 1));
    gexCurve.push({ spot: x, gex: gexFromBook(book, x) });
  }
  let zeroGamma: number | null = null;
  let bestDist = Infinity;
  for (let i = 0; i + 1 < gexCurve.length; i++) {
    const a = gexCurve[i];
    const b = gexCurve[i + 1];
    if (a.gex === 0 || a.gex * b.gex < 0) {
      // refine by bisection on the exact function
      let lo = a.spot;
      let hi = b.spot;
      let flo = a.gex;
      for (let it = 0; it < 26; it++) {
        const mid = 0.5 * (lo + hi);
        const fm = gexFromBook(book, mid);
        if (flo * fm <= 0) hi = mid;
        else {
          lo = mid;
          flo = fm;
        }
      }
      const root = 0.5 * (lo + hi);
      const d = Math.abs(root - S);
      if (d < bestDist) {
        bestDist = d;
        zeroGamma = root;
      }
    }
  }

  // Max pain on the nearest expiry with open interest.
  let maxPain: number | null = null;
  let maxPainExpiry: string | null = null;
  const near = slices.find((e) => e.quotes.some((q) => q.oi > 0));
  if (near) {
    maxPainExpiry = near.id;
    let best = Infinity;
    for (const X of near.strikes) {
      let pain = 0;
      for (const qu of near.quotes) {
        pain += qu.oi * (qu.right === 'C' ? Math.max(X - qu.strike, 0) : Math.max(qu.strike - X, 0));
      }
      if (pain < best) {
        best = pain;
        maxPain = X;
      }
    }
  }

  // Expected move for the first expiry at least ~1 day out.
  let expectedMove: ExpectedMove | null = null;
  const em = snapshot.expiries.find((e) => e.dte >= 0.9) ?? snapshot.expiries[0];
  if (em && em.atmIv > 0) {
    const sd = em.atmIv * Math.sqrt(em.T);
    expectedMove = {
      expiryId: em.id,
      label: em.label,
      dte: em.dte,
      atmIv: em.atmIv,
      sigma1: [S * Math.exp(-sd), S * Math.exp(sd)],
      sigma2: [S * Math.exp(-2 * sd), S * Math.exp(2 * sd)],
      pct: sd,
    };
  }

  return {
    spot: S,
    strikes,
    totalGex,
    totalVex,
    totalCex,
    zeroGamma,
    callWall,
    putWall,
    maxPain,
    maxPainExpiry,
    expectedMove,
    regime: totalGex >= 0 ? 'long-gamma' : 'short-gamma',
    gexCurve,
  };
}
