/** UI-side handles for the workers: the market stream and promise-based compute runners. */
import type { BacktestConfig, BacktestResult } from '../quant/backtester';
import type { Leg } from '../quant/portfolio';
import type { VarOptions, VarResult } from '../quant/risk';
import type { BacktestCommand, BacktestEvent, MarketCommand, MarketEvent, RiskCommand, RiskEvent, ValuationInput } from './protocol';

export interface MarketLink {
  send: (cmd: MarketCommand) => void;
  dispose: () => void;
}

export function connectMarketWorker(onEvent: (e: MarketEvent) => void): MarketLink {
  const worker = new Worker(new URL('./market.worker.ts', import.meta.url), { type: 'module', name: 'stratum-market' });
  worker.onmessage = (e: MessageEvent<MarketEvent>) => onEvent(e.data);
  worker.onerror = (e: ErrorEvent) => onEvent({ type: 'error', message: e.message || 'Market worker crashed' });
  return {
    send: (cmd) => worker.postMessage(cmd),
    dispose: () => worker.terminate(),
  };
}

interface Pending<T> {
  resolve: (v: T) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class TimeoutError extends Error {}
export class CancelledError extends Error {}

/**
 * One backtest at a time. A new run cancels the previous one by terminating
 * its worker, which is also how runaway strategy code is stopped.
 */
export class BacktestRunner {
  private worker: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, Pending<BacktestResult>>();

  private spawn(): Worker {
    const w = new Worker(new URL('./backtest.worker.ts', import.meta.url), { type: 'module', name: 'stratum-backtest' });
    w.onmessage = (e: MessageEvent<BacktestEvent>) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(e.data.id);
      if (e.data.type === 'result') p.resolve(e.data.result);
      else p.reject(new Error(e.data.message));
    };
    w.onerror = (e: ErrorEvent) => this.reset(new Error(e.message || 'Backtest worker crashed'));
    this.worker = w;
    return w;
  }

  run(cfg: BacktestConfig, timeoutMs = 45_000): Promise<BacktestResult> {
    if (this.pending.size) this.reset(new CancelledError('Superseded by a newer run'));
    const w = this.worker ?? this.spawn();
    this.seq += 1;
    const id = this.seq;
    return new Promise<BacktestResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.reset(new TimeoutError(`Stopped after ${Math.round(timeoutMs / 1000)} s. Check onTick for a loop that never ends.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const cmd: BacktestCommand = { type: 'run', id, cfg };
      w.postMessage(cmd);
    });
  }

  cancel(): void {
    this.reset(new CancelledError('Cancelled'));
  }

  private reset(err: Error): void {
    this.worker?.terminate();
    this.worker = null;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  dispose(): void {
    this.cancel();
  }
}

export class RiskRunner {
  private worker: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, Pending<VarResult>>();

  private get w(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./risk.worker.ts', import.meta.url), { type: 'module', name: 'stratum-risk' });
    w.onmessage = (e: MessageEvent<RiskEvent>) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(e.data.id);
      if (e.data.type === 'var') p.resolve(e.data.result);
      else p.reject(new Error(e.data.message));
    };
    this.worker = w;
    return w;
  }

  monteCarlo(legs: Leg[], ctx: ValuationInput, opts: VarOptions, timeoutMs = 30_000): Promise<VarResult> {
    this.seq += 1;
    const id = this.seq;
    const w = this.w;
    return new Promise<VarResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new TimeoutError('Monte Carlo run timed out'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const cmd: RiskCommand = { type: 'var', id, legs, ctx, opts };
      w.postMessage(cmd);
    });
  }
}
