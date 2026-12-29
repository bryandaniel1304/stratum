/** Valuation context for the current position against the live chain. */
import type { Leg, ValuationContext } from '../quant/portfolio';
import type { MarketSnapshot } from '../quant/types';
import type { ValuationInput } from '../workers/protocol';

export function legKey(expiryId: string, strike: number, right: string): string {
  return `${expiryId}:${strike}${right}`;
}

export function ivIndex(snapshot: MarketSnapshot): Map<string, number> {
  const m = new Map<string, number>();
  for (const e of snapshot.expiries) for (const q of e.quotes) m.set(legKey(e.id, q.strike, q.right), q.iv);
  return m;
}

export function valuationContext(snapshot: MarketSnapshot, index: Map<string, number> = ivIndex(snapshot)): ValuationContext {
  return {
    spot: snapshot.spot,
    r: snapshot.r,
    q: snapshot.q,
    nowMs: snapshot.t,
    ivOf: (l: Leg) => index.get(legKey(l.expiryId, l.strike, l.right)) ?? l.entryIv,
  };
}

/** Serializable form for the risk worker. */
export function valuationInput(snapshot: MarketSnapshot, legs: readonly Leg[]): ValuationInput {
  const ctx = valuationContext(snapshot);
  return { spot: ctx.spot, r: ctx.r, q: ctx.q, nowMs: ctx.nowMs, ivs: Object.fromEntries(legs.map((l) => [l.id, ctx.ivOf(l)])) };
}
