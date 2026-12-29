import { describe, expect, it } from 'vitest';
import { bsmPrice, bsmPriceVega } from '../bsm';
import { solveIV } from '../ivSolver';

describe('implied volatility round trip', () => {
  const sigmas = [0.04, 0.12, 0.25, 0.6, 1.2, 2.5];
  const Ts = [1 / 365, 7 / 365, 30 / 365, 0.25, 1, 2];
  const zs = [-8, -6, -4, -2.5, -1, -0.3, 0, 0.3, 1, 2.5, 4, 6, 8];
  const rates: [number, number][] = [
    [0, 0],
    [0.05, 0.02],
    [0.09, 0.0],
  ];

  it('recovers σ to < 1e-7 for ATM, ITM, OTM, 1-day and 2-year options (zero NaN)', () => {
    let checked = 0;
    let skipped = 0;
    let worst = 0;
    for (const sigma of sigmas)
      for (const T of Ts)
        for (const z of zs)
          for (const [r, q] of rates)
            for (const right of ['C', 'P'] as const) {
              const S = 100;
              const F = S * Math.exp((r - q) * T);
              const K = F * Math.exp(z * sigma * Math.sqrt(T));
              const price = bsmPrice(S, K, T, r, q, sigma, right);
              const res = solveIV(price, S, K, T, r, q, right);
              expect(Number.isNaN(res.iv)).toBe(false);
              expect(Number.isFinite(res.iv)).toBe(true);
              // Conditioning filter: σ is only recoverable to 1e-7 when the premium carries
              // that information in double precision (vega/price ≥ 1e-7 and no underflow).
              const otmRight = K >= F ? 'C' : 'P';
              const otm = bsmPriceVega(S, K, T, r, q, sigma, otmRight);
              const recoverable = otm.price > 1e-250 && otm.vega / Math.max(price, 1e-300) > 1e-7;
              if (!recoverable) {
                skipped++;
                continue;
              }
              checked++;
              const err = Math.abs(res.iv - sigma);
              worst = Math.max(worst, err);
              if (!(err < 1e-7)) {
                throw new Error(`σ=${sigma} T=${T} z=${z} r=${r} q=${q} ${right}: got ${res.iv} (${res.method}, ${res.iterations} it)`);
              }
              expect(res.ok).toBe(true);
            }
    expect(checked).toBeGreaterThan(2200);
    expect(worst).toBeLessThan(1e-7);
    expect(skipped).toBeLessThan(checked / 4);
  });

  it('handles deep-OTM 1-day wings with premiums near 1e-20 via log-space Newton', () => {
    const S = 100;
    const T = 1 / 365;
    const sigma = 0.2;
    const K = 110;
    const price = bsmPrice(S, K, T, 0, 0, sigma, 'C');
    expect(price).toBeLessThan(1e-10);
    const res = solveIV(price, S, K, T, 0, 0, 'C');
    expect(res.ok).toBe(true);
    expect(Math.abs(res.iv - sigma)).toBeLessThan(1e-9);
  });

  it('rejects arbitrage-violating quotes without NaN', () => {
    const below = solveIV(4, 100, 95, 0.5, 0, 0, 'C'); // below intrinsic
    expect(below.ok).toBe(false);
    expect(Number.isFinite(below.iv)).toBe(true);
    const above = solveIV(150, 100, 95, 0.5, 0, 0, 'C'); // above spot
    expect(above.ok).toBe(false);
    expect(Number.isFinite(above.iv)).toBe(true);
    const bad = solveIV(Number.NaN, 100, 95, 0.5, 0, 0, 'C');
    expect(Number.isFinite(bad.iv)).toBe(true);
  });

  it('converges in few iterations near the money', () => {
    const res = solveIV(bsmPrice(100, 100, 0.25, 0.03, 0.01, 0.2, 'C'), 100, 100, 0.25, 0.03, 0.01, 'C');
    expect(res.method).toBe('newton');
    expect(res.iterations).toBeLessThanOrEqual(8);
  });
});
