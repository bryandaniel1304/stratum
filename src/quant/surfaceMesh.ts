/**
 * Builds the renderable grid for the 3D surface.
 *
 *  - Columns are standardized moneyness z = ln(K/F) / √θ(T), where θ is the
 *    fitted ATM total variance. Every expiry then spans the same ±σ range and
 *    short-dated wings no longer spike off the chart. Strike is recovered per
 *    vertex as K = F·e^{z√θ}.
 *  - Rows are expiries in √T spacing, from the first fitted slice to the last.
 *  - Layers: market IV, SVI fit, Dupire local vol, risk-neutral density, and
 *    dealer gamma / vanna exposure terrain.
 *  - Every vertex also carries the SVI implied vol and an arbitrage flag
 *    (g(k) < 0 or ∂_T w < 0), which the shader pulses crimson.
 *  - Instrument-deck shocks deform the fitted slices before evaluation.
 */
import { interp1 } from './math';
import { dealerSign, type DealerConvention } from './positioning';
import { gFromW, NO_SHOCK, shockSlice, surfacePoint, type SurfaceShock, type SviSlice } from './svi';
import type { ExpirySlice, FittedSurface, MarketSnapshot } from './types';

export type SurfaceLayer = 'market' | 'svi' | 'localvol' | 'density' | 'gamma' | 'vanna';

export const SURFACE_LAYERS: { id: SurfaceLayer; name: string; unit: 'vol' | 'density' | 'usd' }[] = [
  { id: 'market', name: 'Market IV', unit: 'vol' },
  { id: 'svi', name: 'SVI fit', unit: 'vol' },
  { id: 'localvol', name: 'Local vol', unit: 'vol' },
  { id: 'density', name: 'Density', unit: 'density' },
  { id: 'gamma', name: 'Gamma terrain', unit: 'usd' },
  { id: 'vanna', name: 'Vanna terrain', unit: 'usd' },
];

export const MESH_NX = 72;
export const MESH_NT = 44;
export const Z_MIN = -2.75;
export const Z_MAX = 2.25;

export interface MeshRow {
  id: string;
  label: string;
  T: number;
  /** Grid coordinate of the expiry along the T axis (0..1). */
  v: number;
}

export interface SurfaceMesh {
  seq: number;
  layer: SurfaceLayer;
  nx: number;
  nt: number;
  zMin: number;
  zMax: number;
  spot: number;
  /** Per row: years to expiry, forward, ATM total variance. */
  T: Float32Array;
  F: Float32Array;
  theta: Float32Array;
  /** Per vertex (row-major, row = expiry): layer value, SVI IV, arbitrage flag. */
  value: Float32Array;
  iv: Float32Array;
  arb: Float32Array;
  min: number;
  max: number;
  rows: MeshRow[];
  /** Market quotes as (z, v, iv) triplets for the scatter overlay. */
  points: Float32Array;
  arbCount: number;
  shocked: boolean;
}

export interface MeshOptions {
  layer: SurfaceLayer;
  shock?: SurfaceShock;
  convention?: DealerConvention;
  nx?: number;
  nt?: number;
}

function isShocked(s: SurfaceShock): boolean {
  return s.spotPct !== 0 || s.ivShift !== 0 || s.skewTilt !== 0 || s.curvature !== 0 || s.timeWarpDays !== 0;
}

interface ExpiryCurve {
  T: number;
  z: number[];
  y: number[];
}

/** Per-expiry curves in standardized moneyness for the market / exposure layers. */
function expiryCurves(snapshot: MarketSnapshot, layer: SurfaceLayer, conv: DealerConvention): ExpiryCurve[] {
  const S = snapshot.spot;
  const mult = snapshot.multiplier;
  const out: ExpiryCurve[] = [];
  const list = [...snapshot.expiries].filter((e) => e.T > 0 && e.atmIv > 0).sort((a, b) => a.T - b.T);
  for (const e of list) {
    const sdK = e.atmIv * Math.sqrt(e.T);
    if (layer === 'market') {
      const pts: [number, number][] = [];
      for (const q of e.quotes) {
        const otm = q.right === 'C' ? q.strike >= e.forward : q.strike < e.forward;
        if (otm && q.iv > 0.005) pts.push([Math.log(q.strike / e.forward) / sdK, q.iv]);
      }
      if (pts.length < 3) continue;
      pts.sort((a, b) => a[0] - b[0]);
      out.push({ T: e.T, z: pts.map((p) => p[0]), y: pts.map((p) => p[1]) });
    } else {
      const byK = new Map<number, number>();
      for (const q of e.quotes) {
        if (q.oi <= 0) continue;
        const s = dealerSign(conv, q.right);
        const x = layer === 'gamma' ? s * q.gamma * q.oi * mult * S * S * 0.01 : s * q.vanna * q.oi * mult * S * 0.01;
        byK.set(q.strike, (byK.get(q.strike) ?? 0) + x);
      }
      const ks = [...byK.keys()].sort((a, b) => a - b);
      if (ks.length < 2) continue;
      out.push({ T: e.T, z: ks.map((K) => Math.log(K / e.forward) / sdK), y: ks.map((K) => byK.get(K) as number) });
    }
  }
  return out;
}

function curveAt(c: ExpiryCurve, z: number, zeroOutside: boolean): number {
  if (zeroOutside && (z < c.z[0] || z > c.z[c.z.length - 1])) return 0;
  return interp1(c.z, c.y, z);
}

/** Linear interpolation across expiries at fixed z (flat outside the listed range). */
function curvesAt(curves: ExpiryCurve[], z: number, T: number, zeroOutside: boolean): number {
  const n = curves.length;
  if (n === 0) return 0;
  if (T <= curves[0].T) return curveAt(curves[0], z, zeroOutside);
  if (T >= curves[n - 1].T) return curveAt(curves[n - 1], z, zeroOutside);
  let i = 0;
  while (i < n - 2 && curves[i + 1].T < T) i++;
  const u = (T - curves[i].T) / (curves[i + 1].T - curves[i].T);
  return curveAt(curves[i], z, zeroOutside) * (1 - u) + curveAt(curves[i + 1], z, zeroOutside) * u;
}

function forwardAt(expiries: ExpirySlice[], S: number, T: number): number {
  // Interpolate the carry ln(F/S)/T, which is smooth even when forwards come from a futures curve.
  const pts = expiries.filter((e) => e.T > 0).sort((a, b) => a.T - b.T);
  if (!pts.length) return S;
  const carry = pts.map((e) => Math.log(e.forward / S) / e.T);
  return S * Math.exp(interp1(pts.map((e) => e.T), carry, T) * T);
}

export function buildSurfaceMesh(snapshot: MarketSnapshot, surface: FittedSurface, opts: MeshOptions): SurfaceMesh | null {
  const shock = opts.shock ?? NO_SHOCK;
  const shocked = isShocked(shock);
  const base = [...surface.slices].sort((a, b) => a.T - b.T);
  const slices: SviSlice[] = shocked ? base.map((s) => shockSlice(s, shock)).filter((s): s is SviSlice => s !== null) : base;
  if (slices.length < 2) return null;
  const nx = opts.nx ?? MESH_NX;
  const nt = opts.nt ?? MESH_NT;
  const conv = opts.convention ?? 'classic';
  const layer = opts.layer;
  const S = snapshot.spot * (1 + shock.spotPct);
  const sq0 = Math.sqrt(slices[0].T);
  const sq1 = Math.sqrt(slices[slices.length - 1].T);
  const T = new Float32Array(nt);
  const F = new Float32Array(nt);
  const theta = new Float32Array(nt);
  const value = new Float32Array(nx * nt);
  const iv = new Float32Array(nx * nt);
  const arb = new Float32Array(nx * nt);
  const curves = layer === 'market' || layer === 'gamma' || layer === 'vanna' ? expiryCurves(snapshot, layer, conv) : [];
  let min = Infinity;
  let max = -Infinity;
  let arbCount = 0;
  for (let j = 0; j < nt; j++) {
    const sq = sq0 + ((sq1 - sq0) * j) / (nt - 1);
    const t = sq * sq;
    const th = Math.max(surfacePoint(slices, 0, t).w, 1e-10);
    const sdK = Math.sqrt(th);
    T[j] = t;
    F[j] = forwardAt(snapshot.expiries, S, t);
    theta[j] = th;
    for (let i = 0; i < nx; i++) {
      const z = Z_MIN + ((Z_MAX - Z_MIN) * i) / (nx - 1);
      const k = z * sdK;
      const p = surfacePoint(slices, k, t);
      const w = Math.max(p.w, 1e-12);
      const vol = Math.sqrt(w / t);
      const g = gFromW(k, w, p.wk, p.wkk);
      const bad = g < -1e-9 || p.wT < -1e-12;
      const idx = j * nx + i;
      iv[idx] = vol;
      arb[idx] = bad ? 1 : 0;
      if (bad) arbCount++;
      let y: number;
      switch (layer) {
        case 'svi':
          y = vol;
          break;
        case 'localvol': {
          const lv = !bad && g > 0 ? Math.sqrt(p.wT / g) : vol;
          y = Number.isFinite(lv) ? Math.min(lv, 3) : vol;
          break;
        }
        case 'density': {
          const sw = Math.sqrt(w);
          const d2 = -k / sw - 0.5 * sw;
          y = ((g / Math.sqrt(2 * Math.PI * w)) * Math.exp(-0.5 * d2 * d2)) * sdK;
          break;
        }
        case 'market': {
          // Observed vols; shocks carry over as the change they make to the fit.
          let m = curvesAt(curves, z, t, false);
          if (shocked) {
            const p0 = surfacePoint(base, k, t + shock.timeWarpDays / 365);
            const t0 = t + shock.timeWarpDays / 365;
            m += vol - Math.sqrt(Math.max(p0.w, 1e-12) / t0);
          }
          y = m;
          break;
        }
        default:
          y = curvesAt(curves, z, t, true);
      }
      value[idx] = y;
      if (y < min) min = y;
      if (y > max) max = y;
    }
  }
  const rows: MeshRow[] = [];
  const byId = new Map(snapshot.expiries.map((e) => [e.id, e]));
  for (const s of slices) {
    const e = byId.get(s.id);
    rows.push({ id: s.id, label: e?.label ?? s.id, T: s.T, v: sq1 > sq0 ? (Math.sqrt(s.T) - sq0) / (sq1 - sq0) : 0 });
  }
  // Market scatter (unshocked observations).
  const pts: number[] = [];
  if (layer === 'market' || layer === 'svi') {
    for (const e of snapshot.expiries) {
      if (e.T < slices[0].T || e.T > slices[slices.length - 1].T || e.atmIv <= 0) continue;
      const sdK = e.atmIv * Math.sqrt(e.T);
      const v = (Math.sqrt(e.T) - sq0) / (sq1 - sq0);
      for (const q of e.quotes) {
        const otm = q.right === 'C' ? q.strike >= e.forward : q.strike < e.forward;
        if (!otm || !(q.iv > 0.005)) continue;
        const z = Math.log(q.strike / e.forward) / sdK;
        if (z < Z_MIN || z > Z_MAX) continue;
        pts.push(z, v, q.iv);
      }
    }
  }
  if (!(max > min)) max = min + 1e-9;
  return {
    seq: surface.seq,
    layer,
    nx,
    nt,
    zMin: Z_MIN,
    zMax: Z_MAX,
    spot: S,
    T,
    F,
    theta,
    value,
    iv,
    arb,
    min,
    max,
    rows,
    points: Float32Array.from(pts),
    arbCount,
    shocked,
  };
}

/** Strike of a grid vertex. */
export function meshStrike(m: SurfaceMesh, i: number, j: number): number {
  const z = m.zMin + ((m.zMax - m.zMin) * i) / (m.nx - 1);
  return m.F[j] * Math.exp(z * Math.sqrt(m.theta[j]));
}
