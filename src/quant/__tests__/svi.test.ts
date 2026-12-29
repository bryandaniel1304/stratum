import { describe, expect, it } from 'vitest';
import { linspace } from '../math';
import { ssviToRaw, ssviW } from '../ssvi';
import {
  butterflyCheck,
  calendarCheck,
  fitSviSlice,
  localVariance,
  shockSlice,
  sviDensity,
  sviG,
  sviW,
  type SviParams,
  type SviSlice,
} from '../svi';

const kGrid = linspace(-1.5, 1.5, 1201);

describe('SVI butterfly diagnostics (Gatheral g(k))', () => {
  it("flags Axel Vogt's arbitrage example (Gatheral & Jacquier 2014)", () => {
    const vogt: SviParams = { a: -0.041, b: 0.1331, rho: 0.306, m: 0.3586, sigma: 0.4153 };
    const rep = butterflyCheck(vogt, kGrid);
    expect(rep.arbitrageFree).toBe(false);
    expect(rep.minG).toBeLessThan(0);
    // negative density appears in the right wing near k ≈ 1
    expect(rep.kAtMin).toBeGreaterThan(0.5);
    expect(rep.kAtMin).toBeLessThan(1.5);
    expect(sviDensity(vogt, rep.kAtMin)).toBeLessThan(0);
  });

  it('passes a clean equity-like slice and an SSVI slice inside the G&J bound', () => {
    const clean: SviParams = { a: 0.02, b: 0.1, rho: -0.45, m: 0.02, sigma: 0.25 };
    expect(butterflyCheck(clean, kGrid).arbitrageFree).toBe(true);
    for (const theta of [0.002, 0.02, 0.1, 0.4]) {
      const raw = ssviToRaw(theta, { rho: -0.7, eta: 1.1, gamma: 0.45 });
      expect(butterflyCheck(raw, kGrid).arbitrageFree).toBe(true);
      // the raw parameterisation reproduces SSVI exactly
      for (const k of [-0.8, -0.2, 0, 0.3, 0.9]) expect(Math.abs(sviW(raw, k) - ssviW(k, theta, { rho: -0.7, eta: 1.1, gamma: 0.45 }))).toBeLessThan(1e-14);
    }
  });

  it('detects arbitrage created by an extreme curvature shock', () => {
    const base: SviSlice = { id: 'x', T: 0.08, forward: 100, params: { a: 0.002, b: 0.05, rho: -0.6, m: 0, sigma: 0.08 } };
    expect(butterflyCheck(base.params, kGrid).arbitrageFree).toBe(true);
    const shocked = shockSlice(base, { spotPct: 0, ivShift: 0, skewTilt: -0.35, curvature: 3, timeWarpDays: 0 });
    expect(shocked).not.toBeNull();
    expect(butterflyCheck((shocked as SviSlice).params, kGrid).arbitrageFree).toBe(false);
  });

  it('g(k) is consistent with a numerical second derivative of call prices (density integrates to 1)', () => {
    const p: SviParams = { a: 0.01, b: 0.12, rho: -0.5, m: 0.05, sigma: 0.2 };
    let mass = 0;
    const ks = linspace(-4, 4, 8001);
    for (let i = 1; i < ks.length; i++) mass += 0.5 * (sviDensity(p, ks[i]) + sviDensity(p, ks[i - 1])) * (ks[i] - ks[i - 1]);
    expect(Math.abs(mass - 1)).toBeLessThan(2e-3);
    expect(sviG(p, 0)).toBeGreaterThan(0);
  });
});

describe('SVI calendar diagnostics (∂_T w ≥ 0)', () => {
  const p1: SviParams = { a: 0.01, b: 0.08, rho: -0.5, m: 0, sigma: 0.2 };
  it('passes an increasing total-variance term structure', () => {
    const s1: SviSlice = { id: 'a', T: 0.25, forward: 100, params: p1 };
    const s2: SviSlice = { id: 'b', T: 0.5, forward: 100, params: { ...p1, a: p1.a * 2, b: p1.b * 2 } };
    expect(calendarCheck([s1, s2], kGrid).arbitrageFree).toBe(true);
    for (const k of [-0.5, 0, 0.5]) expect(localVariance([s1, s2], k, 0.4)).toBeGreaterThan(0);
  });

  it('flags crossing slices', () => {
    const s1: SviSlice = { id: 'a', T: 0.25, forward: 100, params: p1 };
    // Steeper skew on the back slice with less ATM variance: w crosses below the front slice.
    const s2: SviSlice = { id: 'b', T: 0.5, forward: 100, params: { a: 0.004, b: 0.12, rho: -0.9, m: 0, sigma: 0.2 } };
    const rep = calendarCheck([s1, s2], kGrid);
    expect(rep.arbitrageFree).toBe(false);
    expect(rep.violations.every((v) => v.dw < 0)).toBe(true);
    expect(Number.isNaN(localVariance([s1, s2], rep.violations[0].k, 0.4))).toBe(true);
  });
});

describe('SVI calibration (quasi-explicit)', () => {
  it('recovers known parameters from exact total variances', () => {
    const truth: SviParams = { a: 0.012, b: 0.09, rho: -0.55, m: 0.03, sigma: 0.18 };
    const T = 0.3;
    const k = linspace(-0.6, 0.4, 31);
    const w = k.map((x) => sviW(truth, x));
    const fit = fitSviSlice({ T, k, w });
    expect(fit.rmseW).toBeLessThan(1e-7);
    expect(fit.rmseVol).toBeLessThan(1e-5);
    expect(Math.abs(fit.params.rho - truth.rho)).toBeLessThan(2e-3);
    expect(Math.abs(fit.params.m - truth.m)).toBeLessThan(2e-3);
  });

  it('fits a noisy SSVI smile to within the noise', () => {
    const theta = 0.012;
    const ss = { rho: -0.65, eta: 1.2, gamma: 0.45 };
    const T = 0.1;
    const k = linspace(-0.35, 0.2, 35);
    let seed = 1;
    const noise = (): number => {
      seed = (seed * 16807) % 2147483647;
      return (seed / 2147483647 - 0.5) * 0.002; // ±0.1 vol pt
    };
    const w = k.map((x) => {
      const v = Math.sqrt(ssviW(x, theta, ss) / T) + noise();
      return v * v * T;
    });
    const fit = fitSviSlice({ T, k, w });
    expect(fit.rmseVol).toBeLessThan(0.002);
    expect(butterflyCheck(fit.params, kGrid).arbitrageFree).toBe(true);
  });
});
