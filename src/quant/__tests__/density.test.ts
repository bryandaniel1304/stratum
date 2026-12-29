import { describe, expect, it } from 'vitest';
import { lognormalPdf } from '../portfolio';
import { surfaceSpotDensity, type SviSlice } from '../svi';

/** Trapezoid integral of f over [lo, hi] on n intervals. */
function integrate(f: (x: number) => number, lo: number, hi: number, n = 20000): number {
  const h = (hi - lo) / n;
  let s = 0.5 * (f(lo) + f(hi));
  for (let i = 1; i < n; i++) s += f(lo + i * h);
  return s * h;
}

describe('surface-implied spot density', () => {
  const F = 5000;
  const T = 30 / 365;

  it('reduces to the log-normal density on a flat smile', () => {
    const vol = 0.2;
    const flat: SviSlice[] = [{ id: 'flat', T, forward: F, params: { a: vol * vol * T, b: 0, rho: 0, m: 0, sigma: 0.1 } }];
    const p = surfaceSpotDensity(flat, F, T);
    const q = lognormalPdf(F, vol * vol * T);
    for (const S of [4200, 4700, 5000, 5300, 5900]) expect(Math.abs(p(S) - q(S)) / q(S)).toBeLessThan(1e-9);
  });

  it('integrates to one with mean F on a skewed, arbitrage-free slice', () => {
    const skewed: SviSlice[] = [{ id: 'eq', T, forward: F, params: { a: 0.0009, b: 0.05, rho: -0.6, m: 0.01, sigma: 0.08 } }];
    const p = surfaceSpotDensity(skewed, F, T);
    const mass = integrate(p, 1, 3 * F);
    const mean = integrate((S) => S * p(S), 1, 3 * F);
    expect(Math.abs(mass - 1)).toBeLessThan(1e-4);
    expect(Math.abs(mean / F - 1)).toBeLessThan(1e-4);
    // negative skew moves probability mass into the left tail relative to the ATM log-normal
    const atmVol = Math.sqrt((0.0009 + 0.05 * (-0.6 * -0.01 + Math.sqrt(0.01 * 0.01 + 0.08 * 0.08))) / T);
    const q = lognormalPdf(F, atmVol * atmVol * T);
    expect(integrate(p, 1, 0.9 * F)).toBeGreaterThan(integrate(q, 1, 0.9 * F));
  });
});
