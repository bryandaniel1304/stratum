import { describe, expect, it } from 'vitest';
import { DEFAULT_EXECUTION, DEFAULT_HEDGE, runBacktest, type BacktestConfig, type BacktestResult } from '../backtester';
import { exampleCsv, parseChainCsv } from '../csv';
import { compileStrategy, validateSource } from '../sandbox';
import { paramValues, STRATEGIES } from '../strategies';

function config(id: string, seed = 42, months = 3): BacktestConfig {
  const def = STRATEGIES.find((s) => s.id === id);
  if (!def) throw new Error(id);
  return {
    strategyName: def.name,
    source: def.source,
    params: paramValues(def),
    data: { kind: 'synthetic', regime: def.regime, seed, months },
    execution: DEFAULT_EXECUTION,
    hedge: DEFAULT_HEDGE,
    initialCapital: 1_000_000,
    stepMinutes: 60,
    maxFrames: 120,
  };
}

const strip = (r: BacktestResult): string => JSON.stringify({ ...r, elapsedMs: 0 });

describe('backtester determinism', () => {
  it('seeded Heston+jump runs are bit-identical', () => {
    const a = runBacktest(config('vrp', 1234));
    const b = runBacktest(config('vrp', 1234));
    expect(a.ok).toBe(true);
    expect(strip(a)).toBe(strip(b));
    const c = runBacktest(config('vrp', 1235));
    expect(strip(c)).not.toBe(strip(a));
  });
});

describe('Greek P&L attribution', () => {
  for (const def of STRATEGIES) {
    it(`${def.short}: buckets sum exactly to realised P&L; residual inside Taylor bounds`, () => {
      const r = runBacktest(config(def.id, 99, 4));
      if (!r.ok) throw new Error(r.error?.message);
      const pnl = r.equity[r.equity.length - 1] - 1_000_000;
      // Identity: Σ buckets (incl. residual and costs) equals realised equity change.
      expect(Math.abs(r.attribution.total - pnl)).toBeLessThan(1e-6 * 1_000_000);
      // The second-order expansion explains the bulk of the gross move: the residual is
      // third-order (speed·dS³, charm·dS·dt, …) plus expiry/gap effects.
      expect(Math.abs(r.attribution.residual)).toBeLessThan(0.12 * r.grossExplained + 1);
      for (const x of r.equity) expect(Number.isFinite(x)).toBe(true);
    });
  }

  it('the VRP harvester trades, records margin and closes trades', () => {
    const r = runBacktest(config('vrp', 7, 6));
    expect(r.ok).toBe(true);
    expect(r.metrics.trades).toBeGreaterThan(2);
    expect(r.metrics.maxMarginUtil).toBeGreaterThan(0);
    expect(r.attribution.theta).toBeGreaterThan(0);
    expect(r.attribution.gamma).toBeLessThan(0);
    expect(r.frames.length).toBeGreaterThan(10);
  });

  it('runs on an imported CSV chain', () => {
    const parsed = parseChainCsv(exampleCsv());
    expect(parsed.rows.length).toBeGreaterThan(50);
    const res = runBacktest({ ...config('vrp'), data: { kind: 'csv', rows: parsed.rows, label: 'example' } });
    // single timestamp ⇒ not enough data
    expect(res.ok).toBe(false);
  });
});

describe('strategy sandbox', () => {
  it('accepts the preloaded strategies', () => {
    for (const s of STRATEGIES) expect(validateSource(s.source)).toBeNull();
  });
  it('rejects network, globals and reflection', () => {
    for (const bad of [
      'function onTick(ctx){ fetch("x"); }',
      'function onTick(ctx){ return self; }',
      'function onTick(ctx){ return ctx.constructor; }',
      'function onTick(ctx){ return Date.now(); }',
      'function onTick(ctx){ eval("1"); }',
    ]) {
      expect(validateSource(bad)).not.toBeNull();
    }
    // forbidden words inside strings/comments are fine
    expect(validateSource('// fetch the strike\nfunction onTick(ctx){ return { reason: "self hedge" }; }')).toBeNull();
  });
  it('uses a seeded Math.random', () => {
    const src = 'function onTick(ctx){ return Math.random(); }';
    let n = 0;
    const res = compileStrategy(src, () => ++n / 10);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.fn({} as never)).toBe(0.1);
  });
});
