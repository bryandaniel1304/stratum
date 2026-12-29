import { useMemo } from 'react';
import { portfolioGreeks, type PositionGreeks, type ValuationContext } from '../quant/portfolio';
import type { ExpirySlice, MarketSnapshot, OptionQuote } from '../quant/types';
import { useMarket } from '../store/market';
import { useStrategy } from '../store/strategy';
import { valuationContext } from '../store/valuation';

/** ATM implied vol at a constant maturity, interpolating total variance linearly in T. */
export function atmIvAt(snapshot: MarketSnapshot, days: number): number {
  const ex = snapshot.expiries.filter((e) => e.T > 0 && e.atmIv > 0 && Number.isFinite(e.atmIv)).sort((a, b) => a.T - b.T);
  if (!ex.length) return Number.NaN;
  const T = days / 365;
  if (T <= ex[0].T) return ex[0].atmIv;
  const last = ex[ex.length - 1];
  if (T >= last.T) return last.atmIv;
  for (let i = 0; i < ex.length - 1; i++) {
    const a = ex[i];
    const b = ex[i + 1];
    if (T >= a.T && T <= b.T) {
      const wa = a.atmIv ** 2 * a.T;
      const wb = b.atmIv ** 2 * b.T;
      const w = wa + ((wb - wa) * (T - a.T)) / (b.T - a.T);
      return Math.sqrt(Math.max(w, 0) / T);
    }
  }
  return Number.NaN;
}

export function nearestExpiry(snapshot: MarketSnapshot, days: number): ExpirySlice | null {
  let best: ExpirySlice | null = null;
  for (const e of snapshot.expiries) {
    if (e.T <= 0) continue;
    if (!best || Math.abs(e.dte - days) < Math.abs(best.dte - days)) best = e;
  }
  return best;
}

/** 25-delta risk reversal and butterfly from the listed quotes of one expiry. */
export function skew25(e: ExpirySlice): { rr: number; bf: number } | null {
  let c: OptionQuote | null = null;
  let p: OptionQuote | null = null;
  for (const q of e.quotes) {
    if (!(q.iv > 0)) continue;
    if (q.right === 'C' && q.delta > 0 && (!c || Math.abs(q.delta - 0.25) < Math.abs(c.delta - 0.25))) c = q;
    if (q.right === 'P' && q.delta < 0 && (!p || Math.abs(q.delta + 0.25) < Math.abs(p.delta + 0.25))) p = q;
  }
  if (!c || !p) return null;
  return { rr: c.iv - p.iv, bf: 0.5 * (c.iv + p.iv) - e.atmIv };
}

export interface PositionState {
  ctx: ValuationContext | null;
  greeks: PositionGreeks | null;
}

/** Live valuation of the strategy book against the latest snapshot. */
export function usePosition(): PositionState {
  const snapshot = useMarket((s) => s.snapshot);
  const legs = useStrategy((s) => s.legs);
  return useMemo(() => {
    if (!snapshot) return { ctx: null, greeks: null };
    const ctx = valuationContext(snapshot);
    return { ctx, greeks: legs.length ? portfolioGreeks(legs, ctx) : null };
  }, [snapshot, legs]);
}
