import { describe, expect, it } from 'vitest';
import { bsmGreeks, bsmPrice } from '../../quant/bsm';
import { computePositioning, gammaBook, gexFromBook, dealerSign } from '../../quant/positioning';
import { fitSurface } from '../../quant/surfaceFit';
import { buildSurfaceMesh } from '../../quant/surfaceMesh';
import { MS_PER_YEAR } from '../../quant/types';
import { buildDeribitSnapshot, deribitTradeToTape, parseInstrument, type BookSummary } from '../deribit';
import { SyntheticFeed } from '../synthetic';

const START = Date.UTC(2026, 11, 15, 15, 0);

describe('Deribit parsing', () => {
  it('parses instrument names', () => {
    expect(parseInstrument('BTC-27DEC24-100000-C')).toEqual({ currency: 'BTC', expiryMs: Date.UTC(2024, 11, 27, 8), expiryId: '20241227', strike: 100000, right: 'C' });
    expect(parseInstrument('ETH-3JAN25-3500-P')?.expiryMs).toBe(Date.UTC(2025, 0, 3, 8));
    expect(parseInstrument('XRP_USDC-27DEC24-2d5-C')).toBeNull();
    expect(parseInstrument('BTC-PERPETUAL')).toBeNull();
    expect(parseInstrument('BTC-27XYZ24-100000-C')).toBeNull();
  });

  it('builds a Black-76 consistent chain from book summaries', () => {
    const now = Date.UTC(2026, 11, 15, 12);
    const index = 100_000;
    const rows: BookSummary[] = [];
    const exps = [{ id: '26DEC26', ms: Date.UTC(2026, 11, 26, 8), F: 100_400 }, { id: '26MAR27', ms: Date.UTC(2027, 2, 26, 8), F: 102_100 }];
    for (const e of exps) {
      const T = (e.ms - now) / MS_PER_YEAR;
      for (let K = 70_000; K <= 140_000; K += 5_000) {
        for (const right of ['C', 'P'] as const) {
          const iv = 0.5 + 0.08 * Math.log(e.F / K) ** 2 * 10;
          const usd = bsmPrice(e.F, K, T, 0, 0, iv, right);
          rows.push({ instrument_name: `BTC-${e.id}-${K}-${right}`, mark_price: usd / index, mark_iv: iv * 100, bid_price: (usd * 0.98) / index, ask_price: (usd * 1.02) / index, open_interest: 100, volume: 5, underlying_price: e.F });
        }
      }
    }
    rows.push({ instrument_name: 'BTC-PERPETUAL', mark_price: 1, mark_iv: 0, bid_price: null, ask_price: null, open_interest: 0, volume: 0, underlying_price: index });
    const snap = buildDeribitSnapshot(rows, index, 'BTC', now, 1, 0.45);
    expect(snap).not.toBeNull();
    if (!snap) return;
    expect(snap.expiries.map((e) => e.id)).toEqual(['20261226', '20270326']);
    for (const e of snap.expiries) {
      const F = e.id === '20261226' ? 100_400 : 102_100;
      expect(index * Math.exp((e.r - e.q) * e.T)).toBeCloseTo(F, 6);
      for (const q of e.quotes) {
        // Mark recomputed from mark IV equals the Black-76 price on the expiry forward.
        expect(q.mark).toBeCloseTo(bsmPrice(F, q.strike, e.T, 0, 0, q.iv, q.right), 6);
        expect(q.bid).toBeLessThan(q.mark);
        expect(q.ask).toBeGreaterThan(q.mark);
      }
    }
    const tape = deribitTradeToTape({ trade_id: 'X1', timestamp: now, instrument_name: 'BTC-26DEC26-100000-C', price: 0.03, iv: 55, index_price: index, direction: 'buy', amount: 200 }, 0.5, 100);
    expect(tape?.price).toBeCloseTo(3000, 9);
    expect(tape?.ivEdge).toBeCloseTo(0.05, 12);
    expect(tape?.flags).toEqual(['block', 'unusual']);
  });
});

describe('Synthetic feed', () => {
  it('is deterministic for a seed', () => {
    const a = new SyntheticFeed({ regime: 'volmageddon', seed: 11, startMs: START });
    const b = new SyntheticFeed({ regime: 'volmageddon', seed: 11, startMs: START });
    let ta, tb;
    for (let i = 0; i < 25; i++) {
      ta = a.tick(5 * 60_000);
      tb = b.tick(5 * 60_000);
    }
    expect(JSON.stringify(ta)).toBe(JSON.stringify(tb));
    const c = new SyntheticFeed({ regime: 'volmageddon', seed: 12, startMs: START });
    for (let i = 0; i < 25; i++) c.tick(5 * 60_000);
    expect(c.tick(0).snapshot.spot).not.toBe(ta?.snapshot.spot);
  });

  it('produces coherent chains, prints and an arbitrage-free calm surface', () => {
    const feed = new SyntheticFeed({ regime: 'calm', seed: 3, startMs: START });
    let prints = 0;
    let tk = feed.tick(0);
    for (let i = 0; i < 30; i++) {
      tk = feed.tick(2 * 60_000);
      prints += tk.tape.length;
    }
    const snap = tk.snapshot;
    expect(prints).toBeGreaterThan(50);
    expect(snap.expiries.length).toBeGreaterThan(8);
    for (const e of snap.expiries) {
      expect(e.quotes.length).toBe(e.strikes.length * 2);
      for (const q of e.quotes) {
        expect(q.bid).toBeLessThanOrEqual(q.ask);
        expect(Number.isFinite(q.iv) && q.iv > 0).toBe(true);
      }
    }
    const surf = fitSurface(snap, null);
    expect(surf.slices.length).toBe(snap.expiries.length);
    for (const d of surf.diagnostics) {
      expect(d.rmseVol).toBeLessThan(0.01);
      expect(d.butterflyFree).toBe(true);
    }
    expect(surf.calendarViolations.length).toBe(0);
    const mesh = buildSurfaceMesh(snap, surf, { layer: 'svi' });
    expect(mesh?.arbCount).toBe(0);
    // A heavy curvature shock breaks the butterfly condition and lights the overlay.
    const shocked = buildSurfaceMesh(snap, surf, { layer: 'svi', shock: { spotPct: 0, ivShift: 0, skewTilt: 0.9, curvature: 3, timeWarpDays: 0 } });
    expect(shocked?.arbCount ?? 0).toBeGreaterThan(0);
  });
});

describe('Positioning', () => {
  it('gamma book matches the analytical Greeks and the flip is a root', () => {
    const feed = new SyntheticFeed({ regime: 'squeeze', seed: 5, startMs: START });
    const snap = feed.tick(30 * 60_000).snapshot;
    const slices = snap.expiries.filter((e) => e.T > 0 && e.dte <= 90);
    for (const S of [snap.spot * 0.95, snap.spot, snap.spot * 1.04]) {
      let brute = 0;
      for (const e of slices)
        for (const q of e.quotes) if (q.oi > 0) brute += dealerSign('inverse', q.right) * bsmGreeks(S, q.strike, e.T, e.r, e.q, q.iv, q.right).gamma * q.oi * snap.multiplier * S * S * 0.01;
      expect(gexFromBook(gammaBook(slices, 'inverse', snap.multiplier), S)).toBeCloseTo(brute, -2);
      expect(Math.abs(gexFromBook(gammaBook(slices, 'inverse', snap.multiplier), S) - brute)).toBeLessThan(1e-9 * Math.abs(brute) + 1);
    }
    const rep = computePositioning(snap, { convention: 'inverse' });
    expect(rep.regime).toBe('short-gamma');
    if (rep.zeroGamma !== null) {
      const g = gexFromBook(gammaBook(slices, 'inverse', snap.multiplier), rep.zeroGamma);
      expect(Math.abs(g)).toBeLessThan(1e-3 * Math.abs(rep.totalGex));
    }
    expect(rep.callWall).not.toBeNull();
    expect(rep.expectedMove?.sigma1[0]).toBeLessThan(snap.spot);
  });
});
