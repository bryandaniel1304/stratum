/**
 * Raw SVI total-implied-variance slices, quasi-explicit calibration, surface
 * interpolation in total-variance space and Gatheral static no-arbitrage
 * diagnostics (butterfly via g(k), calendar via ∂_T w).
 *
 *   w(k) = a + b ( ρ (k − m) + √((k − m)² + σ²) ),   k = ln(K / F)
 */
import { nelderMead, solveLinear, SQRT_2PI } from './math';

export interface SviParams {
  a: number;
  b: number;
  rho: number;
  m: number;
  sigma: number;
}

export interface SviSlice {
  /** Expiry identifier (matches ExpirySlice.id). */
  id: string;
  T: number;
  forward: number;
  params: SviParams;
}

export function sviW(p: SviParams, k: number): number {
  const x = k - p.m;
  return p.a + p.b * (p.rho * x + Math.sqrt(x * x + p.sigma * p.sigma));
}

/** ∂w/∂k */
export function sviW1(p: SviParams, k: number): number {
  const x = k - p.m;
  return p.b * (p.rho + x / Math.sqrt(x * x + p.sigma * p.sigma));
}

/** ∂²w/∂k² */
export function sviW2(p: SviParams, k: number): number {
  const x = k - p.m;
  const r = x * x + p.sigma * p.sigma;
  return (p.b * p.sigma * p.sigma) / (r * Math.sqrt(r));
}

/**
 * Gatheral's density function g(k) from total variance and its k-derivatives.
 * The risk-neutral density is non-negative iff g(k) ≥ 0 (no butterfly arbitrage).
 */
export function gFromW(k: number, w: number, w1: number, w2: number): number {
  if (!(w > 0)) return -Infinity;
  const t = 1 - (k * w1) / (2 * w);
  return t * t - ((w1 * w1) / 4) * (1 / w + 0.25) + w2 / 2;
}

export function sviG(p: SviParams, k: number): number {
  return gFromW(k, sviW(p, k), sviW1(p, k), sviW2(p, k));
}

/** Risk-neutral density of log-moneyness k implied by a total-variance smile. */
export function densityFromW(k: number, w: number, w1: number, w2: number): number {
  if (!(w > 0)) return 0;
  const g = gFromW(k, w, w1, w2);
  const sw = Math.sqrt(w);
  const dm = -k / sw - sw / 2;
  return (g / (SQRT_2PI * sw)) * Math.exp(-0.5 * dm * dm);
}

export function sviDensity(p: SviParams, k: number): number {
  return densityFromW(k, sviW(p, k), sviW1(p, k), sviW2(p, k));
}

export function sviIv(p: SviParams, k: number, T: number): number {
  const w = sviW(p, k);
  return w > 0 && T > 0 ? Math.sqrt(w / T) : 0;
}

/** Minimum of total variance over k. */
export function sviMinW(p: SviParams): number {
  return p.a + p.b * p.sigma * Math.sqrt(Math.max(0, 1 - p.rho * p.rho));
}

export function sviValid(p: SviParams): boolean {
  return (
    Number.isFinite(p.a) &&
    p.b >= 0 &&
    Math.abs(p.rho) < 1 &&
    p.sigma > 0 &&
    sviMinW(p) >= -1e-12
  );
}

// ───────────────────────── Calibration ─────────────────────────

export interface SliceFitInput {
  T: number;
  k: ArrayLike<number>;
  /** Market total implied variance at each k. */
  w: ArrayLike<number>;
  /** Optional non-negative weights (e.g. vega or 1/spread). */
  weights?: ArrayLike<number>;
}

export interface SliceFit {
  params: SviParams;
  /** Root-mean-square error in implied-vol units. */
  rmseVol: number;
  /** Root-mean-square error in total variance. */
  rmseW: number;
  iterations: number;
}

interface InnerResult {
  a: number;
  d: number;
  c: number;
  sse: number;
}

/**
 * Inner problem of the quasi-explicit method (De Marco & Martini; Zeliade
 * white paper): for fixed (m, σ), w = a + d·y + c·√(y²+1) with y = (k−m)/σ is
 * linear in (a, d, c). Solved exactly as a 3-variable convex QP under the
 * no-arbitrage box  0 ≤ c,  |d| ≤ c,  c + |d| ≤ 2σ (Lee),  0 ≤ a ≤ max w
 * by enumerating active sets (≤ 3 active constraints).
 */
function solveInner(m: number, sigma: number, k: ArrayLike<number>, w: ArrayLike<number>, wt: ArrayLike<number>, wMax: number): InnerResult | null {
  const n = k.length;
  // Normal equations H x = g for weighted least squares.
  let s1 = 0, sy = 0, sz = 0, syy = 0, syz = 0, szz = 0, sv = 0, syv = 0, szv = 0;
  for (let i = 0; i < n; i++) {
    const y = (k[i] - m) / sigma;
    const z = Math.sqrt(y * y + 1);
    const q = wt[i];
    const v = w[i];
    s1 += q;
    sy += q * y;
    sz += q * z;
    syy += q * y * y;
    syz += q * y * z;
    szz += q * z * z;
    sv += q * v;
    syv += q * y * v;
    szv += q * z * v;
  }
  const H = [
    [s1, sy, sz],
    [sy, syy, syz],
    [sz, syz, szz],
  ];
  const g = [sv, syv, szv];
  const sse = (x: number[]): number => {
    // Σ q (a + d y + c z − v)² expanded from the accumulated moments + Σ q v² (constant dropped)
    const [a, d, c] = x;
    return (
      a * a * s1 + d * d * syy + c * c * szz + 2 * a * d * sy + 2 * a * c * sz + 2 * d * c * syz - 2 * (a * sv + d * syv + c * szv)
    );
  };
  // Constraints G x ≤ h, x = (a, d, c)
  const lee = 2 * sigma;
  const G: number[][] = [
    [0, 0, -1], // c ≥ 0
    [0, 1, -1], // d ≤ c
    [0, -1, -1], // −d ≤ c
    [0, 1, 1], // c + d ≤ 2σ
    [0, -1, 1], // c − d ≤ 2σ
    [-1, 0, 0], // a ≥ 0
    [1, 0, 0], // a ≤ max w
  ];
  const h = [0, 0, 0, lee, lee, 0, wMax];
  const feasible = (x: number[]): boolean => {
    for (let j = 0; j < G.length; j++) {
      if (G[j][0] * x[0] + G[j][1] * x[1] + G[j][2] * x[2] > h[j] + 1e-12) return false;
    }
    return true;
  };
  const free = solveLinear(H, g);
  if (free && feasible(free)) return { a: free[0], d: free[1], c: free[2], sse: sse(free) };

  let best: number[] | null = null;
  let bestVal = Infinity;
  const nc = G.length;
  const tryActive = (act: number[]): void => {
    const size = 3 + act.length;
    const M: number[][] = [];
    const rhs: number[] = [];
    for (let r = 0; r < 3; r++) {
      const row = [H[r][0], H[r][1], H[r][2]];
      for (const j of act) row.push(G[j][r]);
      M.push(row);
      rhs.push(g[r]);
    }
    for (const j of act) {
      const row = [G[j][0], G[j][1], G[j][2]];
      for (let t = 0; t < act.length; t++) row.push(0);
      M.push(row);
      rhs.push(h[j]);
    }
    if (M.length !== size) return;
    const sol = solveLinear(M, rhs);
    if (!sol) return;
    const x = [sol[0], sol[1], sol[2]];
    if (!feasible(x)) return;
    const val = sse(x);
    if (val < bestVal) {
      bestVal = val;
      best = x;
    }
  };
  for (let i = 0; i < nc; i++) {
    tryActive([i]);
    for (let j = i + 1; j < nc; j++) {
      tryActive([i, j]);
      for (let l = j + 1; l < nc; l++) tryActive([i, j, l]);
    }
  }
  if (!best) return null;
  const xb: number[] = best;
  return { a: xb[0], d: xb[1], c: xb[2], sse: bestVal };
}

function innerToRaw(m: number, sigma: number, r: InnerResult): SviParams {
  const b = r.c / sigma;
  const rho = r.c > 1e-14 ? Math.max(-0.999999, Math.min(0.999999, r.d / r.c)) : 0;
  return { a: r.a, b, rho, m, sigma };
}

/**
 * Fit one raw-SVI slice. Outer Nelder–Mead over (m, ln σ), inner exact
 * constrained least squares. Multi-start unless a warm start is supplied.
 */
export function fitSviSlice(input: SliceFitInput, warm?: SviParams): SliceFit {
  const { k, w, T } = input;
  const n = k.length;
  const wt = input.weights ?? new Float64Array(n).fill(1);
  let kMin = Infinity, kMax = -Infinity, wMax = 0, kAtMin = 0, wMinSeen = Infinity;
  for (let i = 0; i < n; i++) {
    if (k[i] < kMin) kMin = k[i];
    if (k[i] > kMax) kMax = k[i];
    if (w[i] > wMax) wMax = w[i];
    if (w[i] < wMinSeen) {
      wMinSeen = w[i];
      kAtMin = k[i];
    }
  }
  const span = Math.max(kMax - kMin, 1e-3);
  const mLo = kMin - span;
  const mHi = kMax + span;
  const sLo = Math.max(1e-3, span * 0.005);
  const sHi = Math.max(2 * span, 0.5);
  const objective = (x: number[]): number => {
    const m = x[0];
    const sigma = Math.exp(x[1]);
    let pen = 0;
    if (m < mLo) pen += (mLo - m) * 1e3;
    if (m > mHi) pen += (m - mHi) * 1e3;
    if (sigma < sLo) pen += (sLo - sigma) * 1e3;
    if (sigma > sHi) pen += (sigma - sHi) * 1e3;
    const mc = Math.min(Math.max(m, mLo), mHi);
    const sc = Math.min(Math.max(sigma, sLo), sHi);
    const r = solveInner(mc, sc, k, w, wt, wMax * 1.5 + 1e-8);
    return r ? r.sse + pen : 1e9;
  };

  const starts: number[][] = warm
    ? [[warm.m, Math.log(Math.max(warm.sigma, sLo))]]
    : [
        [kAtMin, Math.log(Math.max(0.1 * span, sLo * 2))],
        [0, Math.log(Math.max(0.25 * span, sLo * 2))],
        [kAtMin + 0.1 * span, Math.log(Math.max(0.05 * span, sLo * 2))],
      ];
  let bestX = starts[0];
  let bestF = Infinity;
  let iterations = 0;
  for (const s of starts) {
    const res = nelderMead(objective, s, { step: [0.1 * span, 0.4], maxIter: 300, tolF: 1e-16, tolX: 1e-7 });
    iterations += res.iterations;
    if (res.fx < bestF) {
      bestF = res.fx;
      bestX = res.x;
    }
  }
  const m = Math.min(Math.max(bestX[0], mLo), mHi);
  const sigma = Math.min(Math.max(Math.exp(bestX[1]), sLo), sHi);
  const inner = solveInner(m, sigma, k, w, wt, wMax * 1.5 + 1e-8);
  const params: SviParams = inner ? innerToRaw(m, sigma, inner) : { a: wMinSeen, b: 0, rho: 0, m: 0, sigma: 0.1 };

  let sW = 0, sV = 0;
  for (let i = 0; i < n; i++) {
    const wm = sviW(params, k[i]);
    sW += (wm - w[i]) ** 2;
    const vm = Math.sqrt(Math.max(wm, 0) / T);
    const vk = Math.sqrt(Math.max(w[i], 0) / T);
    sV += (vm - vk) ** 2;
  }
  return { params, rmseW: Math.sqrt(sW / Math.max(n, 1)), rmseVol: Math.sqrt(sV / Math.max(n, 1)), iterations };
}

// ───────────────────────── Surface ─────────────────────────

export interface SurfacePoint {
  w: number;
  wk: number;
  wkk: number;
  wT: number;
}

/**
 * Total variance and derivatives at (k, T), interpolating linearly in T at
 * fixed log-forward-moneyness between neighbouring slices (which preserves the
 * absence of calendar arbitrage), with flat-vol extrapolation outside.
 * `slices` must be sorted by T ascending.
 */
export function surfacePoint(slices: readonly SviSlice[], k: number, T: number): SurfacePoint {
  const n = slices.length;
  if (n === 0) return { w: 0, wk: 0, wkk: 0, wT: 0 };
  if (T <= slices[0].T || n === 1) {
    const s = slices[0];
    const scale = T / s.T;
    const w = sviW(s.params, k);
    return { w: w * scale, wk: sviW1(s.params, k) * scale, wkk: sviW2(s.params, k) * scale, wT: w / s.T };
  }
  if (T >= slices[n - 1].T) {
    const s = slices[n - 1];
    const scale = T / s.T;
    const w = sviW(s.params, k);
    return { w: w * scale, wk: sviW1(s.params, k) * scale, wkk: sviW2(s.params, k) * scale, wT: w / s.T };
  }
  let i = 0;
  while (i < n - 2 && slices[i + 1].T < T) i++;
  const s0 = slices[i];
  const s1 = slices[i + 1];
  const u = (T - s0.T) / (s1.T - s0.T);
  const w0 = sviW(s0.params, k);
  const w1 = sviW(s1.params, k);
  return {
    w: w0 + (w1 - w0) * u,
    wk: sviW1(s0.params, k) * (1 - u) + sviW1(s1.params, k) * u,
    wkk: sviW2(s0.params, k) * (1 - u) + sviW2(s1.params, k) * u,
    wT: (w1 - w0) / (s1.T - s0.T),
  };
}

/**
 * Risk-neutral density of S_T implied by the surface at maturity T (Breeden–Litzenberger, written
 * through Gatheral's g(k)), in spot space: p_S(S) = p_k(ln(S/F)) / S. Skew-consistent, so
 * probabilities agree with the smile that prices the legs. Negative values (butterfly arbitrage)
 * are clipped to zero.
 */
export function surfaceSpotDensity(slices: readonly SviSlice[], F: number, T: number): (S: number) => number {
  return (S: number) => {
    if (!(S > 0) || !(T > 0)) return 0;
    const k = Math.log(S / F);
    const p = surfacePoint(slices, k, T);
    return Math.max(densityFromW(k, p.w, p.wk, p.wkk), 0) / S;
  };
}

export function surfaceIv(slices: readonly SviSlice[], k: number, T: number): number {
  const { w } = surfacePoint(slices, k, T);
  return w > 0 && T > 0 ? Math.sqrt(w / T) : 0;
}

/**
 * Dupire local variance in total-variance form (Gatheral 2006, eq. 1.10):
 *   σ²_loc(k,T) = ∂_T w / g(k)
 * Returns NaN where the surface admits arbitrage (g ≤ 0 or ∂_T w < 0).
 */
export function localVariance(slices: readonly SviSlice[], k: number, T: number): number {
  const p = surfacePoint(slices, k, T);
  const g = gFromW(k, p.w, p.wk, p.wkk);
  if (!(g > 0) || !(p.wT >= 0)) return Number.NaN;
  return p.wT / g;
}

// ───────────────────────── Diagnostics ─────────────────────────

export interface ButterflyViolation {
  k: number;
  g: number;
}

export interface ButterflyReport {
  arbitrageFree: boolean;
  minG: number;
  kAtMin: number;
  violations: ButterflyViolation[];
}

export function butterflyCheck(p: SviParams, kGrid: ArrayLike<number>, tol = 1e-10): ButterflyReport {
  let minG = Infinity;
  let kAtMin = 0;
  const violations: ButterflyViolation[] = [];
  for (let i = 0; i < kGrid.length; i++) {
    const k = kGrid[i];
    const g = sviG(p, k);
    if (g < minG) {
      minG = g;
      kAtMin = k;
    }
    if (g < -tol || sviW(p, k) < -tol) violations.push({ k, g });
  }
  return { arbitrageFree: violations.length === 0, minG, kAtMin, violations };
}

export interface CalendarViolation {
  k: number;
  T1: number;
  T2: number;
  /** w(k,T2) − w(k,T1) (negative means calendar arbitrage). */
  dw: number;
}

export interface CalendarReport {
  arbitrageFree: boolean;
  violations: CalendarViolation[];
}

/** ∂_T w ≥ 0 check between consecutive slices at fixed log-forward-moneyness. */
export function calendarCheck(slices: readonly SviSlice[], kGrid: ArrayLike<number>, tol = 1e-10): CalendarReport {
  const sorted = [...slices].sort((x, y) => x.T - y.T);
  const violations: CalendarViolation[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const s0 = sorted[i];
    const s1 = sorted[i + 1];
    for (let j = 0; j < kGrid.length; j++) {
      const k = kGrid[j];
      const dw = sviW(s1.params, k) - sviW(s0.params, k);
      if (dw < -tol) violations.push({ k, T1: s0.T, T2: s1.T, dw });
    }
  }
  return { arbitrageFree: violations.length === 0, violations };
}

// ───────────────────────── Shocks ─────────────────────────

export interface SurfaceShock {
  /** Relative spot move, e.g. −0.05 for −5% (sticky-strike re-centring). */
  spotPct: number;
  /** ATM-anchored parallel shift of implied vol (absolute, 0.02 = +2 vol pts). */
  ivShift: number;
  /** Additive tilt to ρ (skew). */
  skewTilt: number;
  /** Relative change to b (wing slope / curvature, vol-of-vol proxy), ATM variance preserved. */
  curvature: number;
  /** Calendar days elapsed (surface rolls forward, sticky implied vol per expiry). */
  timeWarpDays: number;
}

export const NO_SHOCK: SurfaceShock = { spotPct: 0, ivShift: 0, skewTilt: 0, curvature: 0, timeWarpDays: 0 };

/**
 * Deforms a fitted SVI slice. Each shock acts on the raw parameters so the
 * deformed slice is still a raw-SVI slice; arbitrage diagnostics are re-run on
 * the result, which is how aggressive curvature/skew shocks light up the
 * arbitrage overlay.
 */
export function shockSlice(s: SviSlice, shock: SurfaceShock): SviSlice | null {
  const dT = shock.timeWarpDays / 365;
  const T = s.T - dT;
  if (T <= 1 / (365 * 24 * 4)) return null;
  let p: SviParams = { ...s.params };
  // Time warp: sticky implied vol ⇒ total variance scales with remaining time.
  if (dT !== 0) {
    const f = T / s.T;
    p = { ...p, a: p.a * f, b: p.b * f };
  }
  // Skew tilt.
  if (shock.skewTilt !== 0) {
    const w0 = sviW(p, 0);
    const rho = Math.max(-0.995, Math.min(0.995, p.rho + shock.skewTilt));
    const q: SviParams = { ...p, rho };
    p = { ...q, a: q.a + (w0 - sviW(q, 0)) };
  }
  // Curvature / vol-of-vol: scale b, hold ATM total variance.
  if (shock.curvature !== 0) {
    const w0 = sviW(p, 0);
    const b = Math.max(1e-6, p.b * (1 + shock.curvature));
    const q: SviParams = { ...p, b };
    p = { ...q, a: q.a + (w0 - sviW(q, 0)) };
  }
  // Parallel ATM vol shift.
  if (shock.ivShift !== 0) {
    const w0 = Math.max(sviW(p, 0), 1e-12);
    const atm = Math.sqrt(w0 / T);
    const atm2 = Math.max(atm + shock.ivShift, 0.005);
    p = { ...p, a: p.a + (atm2 * atm2 - atm * atm) * T };
  }
  // Spot move under sticky strike: k' = ln(K/F') = k − ln(1+s) ⇒ slice shifts right in k.
  let forward = s.forward;
  if (shock.spotPct !== 0) {
    const g = Math.log(1 + shock.spotPct);
    p = { ...p, m: p.m - g };
    forward = s.forward * (1 + shock.spotPct);
  }
  return { id: s.id, T, forward, params: p };
}
