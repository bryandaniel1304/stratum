/**
 * Black–Scholes–Merton pricing with continuous dividend yield q and risk-free
 * rate r, plus exact analytical Greeks up to third order.
 *
 * Conventions (all documented, all verified against finite differences in
 * src/quant/__tests__/greeks.test.ts):
 *   - T is time to expiry τ in years (ACT/365).
 *   - Vega, Vanna, Volga, Zomma are per 1.00 of volatility (i.e. per 100 vol pts).
 *   - Rho is per 1.00 of rate.
 *   - Time sensitivities measure the passage of calendar time t (= −∂/∂τ):
 *       theta = ∂V/∂t, charm = ∂Δ/∂t, veta = ∂ν/∂t, color = ∂Γ/∂t   (per year)
 *     `thetaDay` is theta per calendar day (theta / 365).
 */
import { DAYS_PER_YEAR, normCdf, normInv, normPdf } from './math';

export type OptionRight = 'C' | 'P';

export interface Greeks {
  price: number;
  delta: number;
  gamma: number;
  vega: number;
  theta: number;
  thetaDay: number;
  rho: number;
  vanna: number;
  charm: number;
  volga: number;
  veta: number;
  speed: number;
  zomma: number;
  color: number;
  d1: number;
  d2: number;
}

const ZERO_GREEKS: Omit<Greeks, 'price' | 'delta' | 'd1' | 'd2'> = {
  gamma: 0,
  vega: 0,
  theta: 0,
  thetaDay: 0,
  rho: 0,
  vanna: 0,
  charm: 0,
  volga: 0,
  veta: 0,
  speed: 0,
  zomma: 0,
  color: 0,
};

/** Value at or past expiry / with zero variance: discounted forward intrinsic. */
function degenerate(S: number, K: number, T: number, r: number, q: number, right: OptionRight): Greeks {
  const t = Math.max(T, 0);
  const dq = Math.exp(-q * t);
  const dr = Math.exp(-r * t);
  const fwdDiff = S * dq - K * dr;
  const itm = right === 'C' ? fwdDiff > 0 : fwdDiff < 0;
  const price = right === 'C' ? Math.max(fwdDiff, 0) : Math.max(-fwdDiff, 0);
  const delta = itm ? (right === 'C' ? dq : -dq) : 0;
  return { price, delta, ...ZERO_GREEKS, d1: itm ? Infinity : -Infinity, d2: itm ? Infinity : -Infinity };
}

/** Undiscounted d1, d2. */
export function d1d2(S: number, K: number, T: number, r: number, q: number, sigma: number): [number, number] {
  const v = sigma * Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r - q + 0.5 * sigma * sigma) * T) / v;
  return [d1, d1 - v];
}

/** European option price. */
export function bsmPrice(S: number, K: number, T: number, r: number, q: number, sigma: number, right: OptionRight): number {
  if (!(T > 0) || !(sigma > 0) || sigma * Math.sqrt(T) < 1e-14) return degenerate(S, K, T, r, q, right).price;
  const [d1, d2] = d1d2(S, K, T, r, q, sigma);
  const dq = Math.exp(-q * T);
  const dr = Math.exp(-r * T);
  return right === 'C' ? S * dq * normCdf(d1) - K * dr * normCdf(d2) : K * dr * normCdf(-d2) - S * dq * normCdf(-d1);
}

/** Price and vega only (fast path for implied-vol iterations). */
export function bsmPriceVega(
  S: number,
  K: number,
  T: number,
  r: number,
  q: number,
  sigma: number,
  right: OptionRight,
): { price: number; vega: number } {
  if (!(T > 0) || !(sigma > 0)) return { price: degenerate(S, K, T, r, q, right).price, vega: 0 };
  const sqrtT = Math.sqrt(T);
  const [d1, d2] = d1d2(S, K, T, r, q, sigma);
  const dq = Math.exp(-q * T);
  const dr = Math.exp(-r * T);
  const price = right === 'C' ? S * dq * normCdf(d1) - K * dr * normCdf(d2) : K * dr * normCdf(-d2) - S * dq * normCdf(-d1);
  return { price, vega: S * dq * normPdf(d1) * sqrtT };
}

/** Full analytical Greek set (see module header for units and conventions). */
export function bsmGreeks(S: number, K: number, T: number, r: number, q: number, sigma: number, right: OptionRight): Greeks {
  if (!(T > 0) || !(sigma > 0) || sigma * Math.sqrt(T) < 1e-14) return degenerate(S, K, T, r, q, right);
  const sqrtT = Math.sqrt(T);
  const vs = sigma * sqrtT;
  const d1 = (Math.log(S / K) + (r - q + 0.5 * sigma * sigma) * T) / vs;
  const d2 = d1 - vs;
  const dq = Math.exp(-q * T);
  const dr = Math.exp(-r * T);
  const pdf = normPdf(d1);
  const isCall = right === 'C';
  const Nd1 = normCdf(d1);
  const Nd2 = normCdf(d2);
  const Nmd1 = normCdf(-d1);
  const Nmd2 = normCdf(-d2);

  const price = isCall ? S * dq * Nd1 - K * dr * Nd2 : K * dr * Nmd2 - S * dq * Nmd1;
  const delta = isCall ? dq * Nd1 : -dq * Nmd1;
  const gamma = (dq * pdf) / (S * vs);
  const vega = S * dq * pdf * sqrtT;
  const thetaCommon = (-S * dq * pdf * sigma) / (2 * sqrtT);
  const theta = isCall ? thetaCommon - r * K * dr * Nd2 + q * S * dq * Nd1 : thetaCommon + r * K * dr * Nmd2 - q * S * dq * Nmd1;
  const rho = isCall ? K * T * dr * Nd2 : -K * T * dr * Nmd2;
  const vanna = (-dq * pdf * d2) / sigma;
  const volga = (vega * d1 * d2) / sigma;
  const charmCommon = (dq * pdf * (2 * (r - q) * T - d2 * vs)) / (2 * T * vs);
  const charm = isCall ? q * dq * Nd1 - charmCommon : -q * dq * Nmd1 - charmCommon;
  const veta = S * dq * pdf * sqrtT * (q + ((r - q) * d1) / vs - (1 + d1 * d2) / (2 * T));
  const speed = (-gamma / S) * (1 + d1 / vs);
  const zomma = (gamma * (d1 * d2 - 1)) / sigma;
  const color = ((dq * pdf) / (2 * S * T * vs)) * (2 * q * T + 1 + ((2 * (r - q) * T - d2 * vs) * d1) / vs);

  return {
    price,
    delta,
    gamma,
    vega,
    theta,
    thetaDay: theta / DAYS_PER_YEAR,
    rho,
    vanna,
    charm,
    volga,
    veta,
    speed,
    zomma,
    color,
    d1,
    d2,
  };
}

/** Strike that produces a target Black–Scholes delta (spot delta, includes e^{-qT}). */
export function strikeForDelta(S: number, T: number, r: number, q: number, sigma: number, targetDelta: number, right: OptionRight): number {
  const dq = Math.exp(-q * T);
  const vs = sigma * Math.sqrt(Math.max(T, 1e-8));
  // call: Δ = dq N(d1)  ⇒  d1 = N^{-1}(Δ/dq);   put: Δ = −dq N(−d1) ⇒ d1 = −N^{-1}(−Δ/dq)
  const p = right === 'C' ? targetDelta / dq : -targetDelta / dq;
  const pc = Math.min(Math.max(p, 1e-9), 1 - 1e-9);
  const z = normInv(pc);
  const d1 = right === 'C' ? z : -z;
  return S * Math.exp(-(d1 * vs) + (r - q + 0.5 * sigma * sigma) * T);
}
