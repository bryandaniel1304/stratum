import { sviW, type SviSlice } from '../quant/svi';

export interface SviGrid {
  nx: number;
  nt: number;
  values: Float32Array;
  /** Years to expiry for each grid row (√T spacing). */
  T: number[];
  zMin: number;
  zMax: number;
  max: number;
}

/**
 * Sample a set of SVI slices on a (standardised moneyness × √T) grid with
 * total variance interpolated linearly in T at fixed log-moneyness.
 */
export function sviGrid(slices: readonly SviSlice[], nx = 52, nt = 26, zMin = -2.5, zMax = 2): SviGrid | null {
  const s = slices.filter((x) => x.T > 1 / (365 * 24)).sort((a, b) => a.T - b.T);
  if (s.length < 2) return null;
  const r0 = Math.sqrt(s[0].T);
  const r1 = Math.sqrt(s[s.length - 1].T);
  const values = new Float32Array(nx * nt);
  const T: number[] = [];
  let max = 0;
  let a = 0;
  for (let j = 0; j < nt; j++) {
    const t = (r0 + ((r1 - r0) * j) / (nt - 1)) ** 2;
    T.push(t);
    while (a < s.length - 2 && s[a + 1].T < t) a++;
    const A = s[a];
    const B = s[a + 1];
    const f = Math.min(1, Math.max(0, (t - A.T) / (B.T - A.T || 1)));
    const theta = Math.max((1 - f) * sviW(A.params, 0) + f * sviW(B.params, 0), 1e-8);
    for (let i = 0; i < nx; i++) {
      const k = (zMin + ((zMax - zMin) * i) / (nx - 1)) * Math.sqrt(theta);
      const w = (1 - f) * sviW(A.params, k) + f * sviW(B.params, k);
      const iv = Math.sqrt(Math.max(w, 0) / t);
      values[j * nx + i] = iv;
      if (iv > max) max = iv;
    }
  }
  return { nx, nt, values, T, zMin, zMax, max };
}
