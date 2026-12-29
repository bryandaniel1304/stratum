/**
 * Every analytical Greek is checked against central finite differences of the
 * BSM *pricer* (never against another analytical Greek). Differences use
 * Richardson extrapolation (O(h⁴)) so tolerances can stay strict.
 */
import { describe, expect, it } from 'vitest';
import { bsmGreeks, bsmPrice, type Greeks, type OptionRight } from '../bsm';

interface Inp {
  S: number;
  K: number;
  T: number;
  r: number;
  q: number;
  v: number;
  right: OptionRight;
}

const P = (x: Inp): number => bsmPrice(x.S, x.K, x.T, x.r, x.q, x.v, x.right);

/** Richardson-extrapolated estimate from a central-difference rule D(h). */
const rich = (D: (h: number) => number, h: number): number => (4 * D(h / 2) - D(h)) / 3;

type Key = Exclude<keyof Greeks, 'price' | 'd1' | 'd2' | 'thetaDay'>;

/**
 * Returns each numerical Greek and the floating-point noise floor of the rule
 * that produced it (ε·|P| / Π steps, at the Richardson half-step, ×8 safety):
 * no finite-difference estimate can be more accurate than that.
 */
function fd(x: Inp): Record<Key, { value: number; noise: number }> {
  const S = x.S;
  const at = (o: Partial<Inp>): number => P({ ...x, ...o });
  // Natural scales of the price function: in the tails ln P varies like d²/2, so steps
  // shrink with 1 + d1² (spot scale ∝ 1/|d1|, vol and time scales ∝ 1/d1²).
  const d1 = (Math.log(S / x.K) + (x.r - x.q + 0.5 * x.v * x.v) * x.T) / (x.v * Math.sqrt(x.T));
  const sharp = 1 + d1 * d1;
  const sS = (S * x.v * Math.sqrt(x.T)) / Math.sqrt(sharp);
  const sV = x.v / sharp;
  const sT = x.T / sharp;
  const eps = Number.EPSILON * (Math.abs(at({})) + 1) * 8;
  const fl = (...hs: number[]): number => eps / hs.reduce((a, h) => a * (h / 2), 1);
  const hG = 3e-2 * sS;
  // Γ(S, τ, σ) by Richardson-extrapolated central second difference in S.
  const gammaAt = (o: Partial<Inp>): number => {
    const b = { ...x, ...o };
    return rich((h) => (P({ ...b, S: b.S + h }) - 2 * P(b) + P({ ...b, S: b.S - h })) / (h * h), hG);
  };
  const mixed = (fa: (d: number) => Partial<Inp>, fb: (d: number) => Partial<Inp>, ha: number, hb: number): number =>
    rich((u) => {
      const a = u;
      const b = hb * (u / ha);
      return (at({ ...fa(a), ...fb(b) }) - at({ ...fa(a), ...fb(-b) }) - at({ ...fa(-a), ...fb(b) }) + at({ ...fa(-a), ...fb(-b) })) / (4 * a * b);
    }, ha);
  const h = {
    d: 1e-2 * sS,
    g: 2e-2 * sS,
    v: 1e-2 * sV,
    t: 1e-2 * sT,
    xs: 2e-2 * sS,
    xv: 2e-2 * sV,
    xt: 2e-2 * sT,
    vv: 3e-2 * sV,
    sp: 5e-2 * sS,
    zv: 1e-2 * sV,
    ct: 1e-2 * sT,
  };
  return {
    delta: { value: rich((u) => (at({ S: S + u }) - at({ S: S - u })) / (2 * u), h.d), noise: fl(h.d) },
    gamma: { value: rich((u) => (at({ S: S + u }) - 2 * at({}) + at({ S: S - u })) / (u * u), h.g), noise: fl(h.g, h.g) },
    vega: { value: rich((u) => (at({ v: x.v + u }) - at({ v: x.v - u })) / (2 * u), h.v), noise: fl(h.v) },
    theta: { value: rich((u) => -(at({ T: x.T + u }) - at({ T: x.T - u })) / (2 * u), h.t), noise: fl(h.t) },
    rho: { value: rich((u) => (at({ r: x.r + u }) - at({ r: x.r - u })) / (2 * u), 1e-4), noise: fl(1e-4) },
    vanna: { value: mixed((d) => ({ S: S + d }), (d) => ({ v: x.v + d }), h.xs, h.xv), noise: fl(h.xs, h.xv) },
    charm: { value: -mixed((d) => ({ S: S + d }), (d) => ({ T: x.T + d }), h.xs, h.xt), noise: fl(h.xs, h.xt) },
    volga: { value: rich((u) => (at({ v: x.v + u }) - 2 * at({}) + at({ v: x.v - u })) / (u * u), h.vv), noise: fl(h.vv, h.vv) },
    veta: { value: -mixed((d) => ({ v: x.v + d }), (d) => ({ T: x.T + d }), h.xv, h.xt), noise: fl(h.xv, h.xt) },
    speed: {
      value: rich((u) => (at({ S: S + 2 * u }) - 2 * at({ S: S + u }) + 2 * at({ S: S - u }) - at({ S: S - 2 * u })) / (2 * u * u * u), h.sp),
      noise: fl(h.sp, h.sp, h.sp),
    },
    zomma: { value: rich((u) => (gammaAt({ v: x.v + u }) - gammaAt({ v: x.v - u })) / (2 * u), h.zv), noise: fl(hG, hG, h.zv) },
    color: { value: rich((u) => -(gammaAt({ T: x.T + u }) - gammaAt({ T: x.T - u })) / (2 * u), h.ct), noise: fl(hG, hG, h.ct) },
  };
}

const TOL: Record<string, [number, number]> = {
  // [relative, absolute]
  delta: [1e-8, 1e-9],
  gamma: [1e-6, 1e-9],
  vega: [1e-8, 1e-8],
  theta: [1e-6, 1e-7],
  rho: [1e-8, 1e-8],
  vanna: [1e-5, 1e-8],
  charm: [1e-4, 1e-6],
  volga: [1e-5, 1e-6],
  veta: [1e-4, 1e-5],
  speed: [1e-4, 1e-10],
  zomma: [1e-4, 1e-8],
  color: [1e-4, 1e-7],
};

describe('analytical Greeks vs finite differences of the pricer', () => {
  const cases: Inp[] = [];
  for (const K of [70, 90, 100, 110, 140])
    for (const T of [0.08, 0.5, 2])
      for (const v of [0.12, 0.3, 0.7])
        for (const [r, q] of [
          [0, 0],
          [0.05, 0.02],
          [0.08, 0],
        ] as const)
          for (const right of ['C', 'P'] as const) cases.push({ S: 100, K, T, r, q, v, right });

  for (const key of Object.keys(TOL)) {
    it(`${key} matches (${cases.length} contracts)`, () => {
      const [rt, at] = TOL[key];
      let worst = 0;
      for (const c of cases) {
        const a = bsmGreeks(c.S, c.K, c.T, c.r, c.q, c.v, c.right)[key as keyof Greeks];
        const { value: n, noise } = fd(c)[key as Key];
        const err = Math.abs(a - n);
        const lim = rt * Math.abs(a) + at + noise;
        worst = Math.max(worst, err / lim);
        if (err > lim) {
          throw new Error(`${key} mismatch for ${JSON.stringify(c)}: analytic ${a}, numeric ${n}, err ${err}, limit ${lim}`);
        }
      }
      expect(worst).toBeLessThanOrEqual(1);
    });
  }

  it('thetaDay is theta per calendar day', () => {
    const g = bsmGreeks(100, 105, 0.3, 0.04, 0.01, 0.22, 'C');
    expect(g.thetaDay).toBeCloseTo(g.theta / 365, 14);
  });

  it('degenerates cleanly at expiry and zero vol (no NaN)', () => {
    for (const right of ['C', 'P'] as const) {
      for (const T of [0, -1, 1e-12]) {
        const g = bsmGreeks(100, 95, T, 0.05, 0, 0.3, right);
        for (const v of Object.values(g)) expect(Number.isNaN(v)).toBe(false);
      }
      const z = bsmGreeks(100, 95, 1, 0.05, 0, 0, right);
      expect(Number.isFinite(z.price)).toBe(true);
    }
  });
});
