import { describe, expect, it } from 'vitest';
import { bsmGreeks, bsmPrice } from '../bsm';
import { erfc, normCdf, normInv } from '../math';
import { Rng } from '../rng';

describe('normal distribution primitives', () => {
  it('matches reference values of Φ and erfc (tail limited only by rounding of x/√2)', () => {
    const ref: [number, number][] = [
      [0, 0.5],
      [1, 0.8413447460685429],
      [-1, 0.15865525393145707],
      [2, 0.9772498680518208],
      [-3, 0.0013498980316300946],
      [-5, 2.866515718791939e-7],
      [-10, 7.61985302416047e-24],
      [-20, 2.7536241186062337e-89],
    ];
    for (const [x, p] of ref) expect(Math.abs(normCdf(x) - p) / p).toBeLessThan(1e-15 * (1 + x * x));
    expect(Math.abs(erfc(0.5) - 0.4795001221869535)).toBeLessThan(1e-16);
    expect(Math.abs(erfc(2) - 0.004677734981047266) / 0.004677734981047266).toBeLessThan(1e-15);
    expect(Math.abs(erfc(5) - 1.5374597944280349e-12) / 1.5374597944280349e-12).toBeLessThan(1e-14);
  });

  it('inverts Φ to machine precision', () => {
    for (const p of [1e-12, 1e-6, 0.01, 0.2, 0.5, 0.8, 0.975, 1 - 1e-9]) {
      expect(Math.abs(normCdf(normInv(p)) - p) / Math.min(p, 1 - p)).toBeLessThan(1e-9);
    }
  });
});

describe('put–call parity', () => {
  it('C − P = S e^{−qT} − K e^{−rT} to < 1e-10 across random contracts', () => {
    const rng = new Rng(20261215);
    let worst = 0;
    for (let i = 0; i < 20_000; i++) {
      const S = rng.uniform(5, 5000);
      const K = S * Math.exp(rng.uniform(-1.2, 1.2));
      const T = Math.exp(rng.uniform(Math.log(1 / 365), Math.log(5)));
      const r = rng.uniform(-0.01, 0.12);
      const q = rng.uniform(0, 0.08);
      const sigma = rng.uniform(0.03, 1.5);
      const c = bsmPrice(S, K, T, r, q, sigma, 'C');
      const p = bsmPrice(S, K, T, r, q, sigma, 'P');
      const rhs = S * Math.exp(-q * T) - K * Math.exp(-r * T);
      const err = Math.abs(c - p - rhs);
      worst = Math.max(worst, err);
      expect(err).toBeLessThan(1e-10);
    }
    expect(worst).toBeLessThan(1e-10);
  });

  it('delta parity: Δc − Δp = e^{−qT}', () => {
    const rng = new Rng(7);
    for (let i = 0; i < 2000; i++) {
      const S = 100;
      const K = rng.uniform(40, 200);
      const T = rng.uniform(0.01, 3);
      const q = rng.uniform(0, 0.06);
      const sigma = rng.uniform(0.05, 1);
      const gc = bsmGreeks(S, K, T, 0.03, q, sigma, 'C');
      const gp = bsmGreeks(S, K, T, 0.03, q, sigma, 'P');
      expect(Math.abs(gc.delta - gp.delta - Math.exp(-q * T))).toBeLessThan(1e-14);
      expect(Math.abs(gc.gamma - gp.gamma)).toBeLessThan(1e-15);
      expect(Math.abs(gc.vega - gp.vega)).toBeLessThan(1e-12);
    }
  });
});
