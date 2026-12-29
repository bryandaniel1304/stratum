/**
 * Calibrates a raw-SVI slice to every expiry of a chain snapshot and runs the
 * Gatheral static-arbitrage diagnostics.
 *
 *  - Inputs are out-of-the-money mark IVs (calls above the forward, puts
 *    below), in total variance w = σ²T against k = ln(K/F).
 *  - Weights convert the total-variance residual into vol units (δw = 2σT·δσ)
 *    and fade the far wings, where quotes are widest.
 *  - Each slice warm-starts from the previous fit of the same expiry, so the
 *    4 Hz live loop runs a single Nelder–Mead pass per slice.
 *  - Butterfly: g(k) ≥ 0 across the quoted range. Calendar: w(k, T) must be
 *    non-decreasing in T between consecutive slices on their common k range.
 */
import { linspace } from './math';
import { butterflyCheck, calendarCheck, fitSviSlice, type SviParams, type SviSlice } from './svi';
import type { ExpirySlice, FittedSurface, MarketSnapshot, SliceDiagnostics } from './types';

/** Slices closer than this to expiry are not fitted (the smile degenerates). */
const MIN_T = 1 / (365 * 24 * 6);
const MIN_POINTS = 5;

interface SlicePoints {
  k: Float64Array;
  w: Float64Array;
  weights: Float64Array;
  kMin: number;
  kMax: number;
}

export function slicePoints(e: ExpirySlice): SlicePoints | null {
  const ks: number[] = [];
  const ws: number[] = [];
  const wts: number[] = [];
  const atmW = e.atmIv * e.atmIv * e.T;
  const sdK = Math.sqrt(Math.max(atmW, 1e-8));
  for (const q of e.quotes) {
    const otm = q.right === 'C' ? q.strike >= e.forward : q.strike < e.forward;
    if (!otm || !(q.iv > 0.005) || !(q.iv < 5) || q.mark <= 0) continue;
    const k = Math.log(q.strike / e.forward);
    const w = q.iv * q.iv * e.T;
    const z = k / sdK;
    ks.push(k);
    ws.push(w);
    wts.push((0.25 + 0.75 * Math.exp(-0.5 * (z / 2.5) ** 2)) / (q.iv * e.T) ** 2);
  }
  if (ks.length < MIN_POINTS) return null;
  const order = ks.map((_, i) => i).sort((a, b) => ks[a] - ks[b]);
  let maxW = 0;
  for (const x of wts) if (x > maxW) maxW = x;
  const k = Float64Array.from(order, (i) => ks[i]);
  const w = Float64Array.from(order, (i) => ws[i]);
  const weights = Float64Array.from(order, (i) => wts[i] / maxW);
  return { k, w, weights, kMin: k[0], kMax: k[k.length - 1] };
}

export function fitSurface(snapshot: MarketSnapshot, prev: FittedSurface | null): FittedSurface {
  const t0 = performance.now();
  const warm = new Map<string, SviParams>();
  if (prev) for (const s of prev.slices) warm.set(s.id, s.params);
  const slices: SviSlice[] = [];
  const diagnostics: SliceDiagnostics[] = [];
  const ranges = new Map<string, [number, number]>();
  const expiries = [...snapshot.expiries].sort((a, b) => a.T - b.T);
  for (const e of expiries) {
    if (e.T < MIN_T) continue;
    const pts = slicePoints(e);
    if (!pts) continue;
    const fit = fitSviSlice({ T: e.T, k: pts.k, w: pts.w, weights: pts.weights }, warm.get(e.id));
    const slice: SviSlice = { id: e.id, T: e.T, forward: e.forward, params: fit.params };
    const pad = 0.1 * (pts.kMax - pts.kMin);
    const fly = butterflyCheck(fit.params, linspace(pts.kMin - pad, pts.kMax + pad, 81));
    slices.push(slice);
    ranges.set(e.id, [pts.kMin, pts.kMax]);
    diagnostics.push({
      id: e.id,
      T: e.T,
      dte: e.dte,
      label: e.label,
      forward: e.forward,
      params: fit.params,
      rmseVol: fit.rmseVol,
      butterflyFree: fly.arbitrageFree,
      minG: fly.minG,
      butterflyK: fly.violations.map((v) => v.k),
      points: pts.k.length,
    });
  }
  const calendarViolations: FittedSurface['calendarViolations'] = [];
  for (let i = 0; i + 1 < slices.length; i++) {
    const r0 = ranges.get(slices[i].id) as [number, number];
    const r1 = ranges.get(slices[i + 1].id) as [number, number];
    const lo = Math.max(r0[0], r1[0]);
    const hi = Math.min(r0[1], r1[1]);
    if (!(hi > lo)) continue;
    const rep = calendarCheck([slices[i], slices[i + 1]], linspace(lo, hi, 41));
    for (const v of rep.violations) calendarViolations.push({ k: v.k, T1: v.T1, T2: v.T2, dw: v.dw });
  }
  return { seq: snapshot.seq, slices, diagnostics, calendarViolations, fitMs: performance.now() - t0 };
}
