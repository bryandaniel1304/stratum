/** Risk worker: Monte Carlo VaR / expected shortfall off the UI thread. */
import type { Leg } from '../quant/portfolio';
import { monteCarloVar } from '../quant/risk';
import type { RiskCommand, RiskEvent } from './protocol';

const send = (msg: RiskEvent): void => self.postMessage(msg);

self.onmessage = (e: MessageEvent<RiskCommand>) => {
  const { id, legs, ctx, opts } = e.data;
  try {
    const ivOf = (l: Leg): number => ctx.ivs[l.id] ?? l.entryIv;
    const result = monteCarloVar(legs, { spot: ctx.spot, r: ctx.r, q: ctx.q, nowMs: ctx.nowMs, ivOf }, opts);
    send({ type: 'var', id, result });
  } catch (err) {
    send({ type: 'error', id, message: err instanceof Error ? err.message : String(err) });
  }
};
