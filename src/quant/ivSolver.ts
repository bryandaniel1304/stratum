/**
 * Implied volatility solver.
 *
 * Strategy:
 *  1. Map the quote to its out-of-the-money equivalent through put–call parity:
 *     all volatility information lives in the time value, and pricing the OTM
 *     leg avoids subtracting two nearly-equal numbers.
 *  2. Safeguarded Newton–Raphson from the Manaster–Koehler inflection point
 *     σ* = √(2|ln(F/K)|/T). For tiny premiums the objective is ln(price) so
 *     short-dated wings with premiums of 1e-20 converge with full relative
 *     precision. A live bracket [lo, hi] is maintained; a step that leaves the
 *     bracket, or a vega below the guard-rail, falls back to bisection.
 *  3. If Newton has not met tolerance after `maxNewton` steps, Brent's method
 *     finishes on the (always valid) bracket.
 * Never returns NaN: invalid or arbitrage-violating quotes come back with
 * ok = false and the nearest bound.
 */
import { bsmPriceVega, type OptionRight } from './bsm';
import { brent } from './math';

export interface IvResult {
  iv: number;
  ok: boolean;
  iterations: number;
  method: 'newton' | 'brent' | 'bound' | 'intrinsic';
}

export interface IvOptions {
  /** Absolute tolerance on σ. */
  tol?: number;
  maxNewton?: number;
  lo?: number;
  hi?: number;
}

const VEGA_GUARD = 1e-300;

export function solveIV(
  price: number,
  S: number,
  K: number,
  T: number,
  r: number,
  q: number,
  right: OptionRight,
  opts: IvOptions = {},
): IvResult {
  const tol = opts.tol ?? 1e-13;
  const maxNewton = opts.maxNewton ?? 60;
  const minVol = opts.lo ?? 1e-8;
  let hi = opts.hi ?? 5;
  if (!(T > 0) || !(S > 0) || !(K > 0) || !Number.isFinite(price) || price < 0) {
    return { iv: 0, ok: false, iterations: 0, method: 'bound' };
  }
  const dq = Math.exp(-q * T);
  const dr = Math.exp(-r * T);
  const fwdDiff = S * dq - K * dr; // C − P
  const F = (S * dq) / dr;
  let otm: OptionRight;
  let p: number;
  if (K >= F) {
    otm = 'C';
    p = right === 'C' ? price : price + fwdDiff;
  } else {
    otm = 'P';
    p = right === 'P' ? price : price - fwdDiff;
  }
  const upper = otm === 'C' ? S * dq : K * dr;
  if (!(p > 0)) return { iv: minVol, ok: false, iterations: 0, method: 'intrinsic' };
  if (p >= upper) return { iv: hi, ok: false, iterations: 0, method: 'bound' };

  const useLog = p < 1e-3 * upper;
  const lnp = Math.log(p);
  const objective = (s: number): number => {
    const { price: c } = bsmPriceVega(S, K, T, r, q, s, otm);
    if (useLog) return c > 0 ? Math.log(c) - lnp : -Infinity;
    return c - p;
  };
  const objectiveAndSlope = (s: number): [number, number] => {
    const { price: c, vega } = bsmPriceVega(S, K, T, r, q, s, otm);
    if (useLog) return c > 0 ? [Math.log(c) - lnp, vega / c] : [-Infinity, 0];
    return [c - p, vega];
  };

  // Establish a valid bracket.
  let lo = minVol;
  let fHi = objective(hi);
  let guard = 0;
  while (fHi < 0 && guard++ < 12) {
    lo = hi;
    hi *= 2;
    fHi = objective(hi);
  }
  if (fHi < 0) return { iv: hi, ok: false, iterations: 0, method: 'bound' };

  const lnm = Math.abs(Math.log(F / K));
  let s = lnm > 1e-10 ? Math.sqrt((2 * lnm) / T) : 0.3;
  if (!(s > lo && s < hi)) s = 0.5 * (lo + hi);

  let iterations = 0;
  for (; iterations < maxNewton; iterations++) {
    const [f, slope] = objectiveAndSlope(s);
    if (f === 0) return { iv: s, ok: true, iterations: iterations + 1, method: 'newton' };
    if (f > 0) hi = s;
    else lo = s;
    let next = Number.NaN;
    if (Number.isFinite(f) && slope > VEGA_GUARD) next = s - f / slope;
    if (!(next > lo && next < hi)) next = 0.5 * (lo + hi);
    const step = Math.abs(next - s);
    s = next;
    if (step <= tol * Math.max(1, s) * 0.01 || hi - lo <= tol * 0.01) {
      return { iv: s, ok: true, iterations: iterations + 1, method: 'newton' };
    }
  }
  const res = brent(objective, lo, hi, tol * 0.01, 200);
  return { iv: res.x, ok: res.converged, iterations: iterations + res.iterations, method: 'brent' };
}
