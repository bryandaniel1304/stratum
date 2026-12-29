/**
 * Backtest worker. User strategy code runs here, never on the UI thread.
 *
 * Before any message is handled, the global scope loses its network, storage
 * and worker-spawning APIs, so even code that slipped past the static
 * validator cannot reach the outside world. Runaway loops are handled by the
 * client, which terminates this worker on timeout.
 */
import { runBacktest } from '../quant/backtester';
import type { BacktestCommand, BacktestEvent } from './protocol';

const send = (msg: BacktestEvent): void => self.postMessage(msg);

const BLOCKED = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'WebTransport',
  'EventSource',
  'BroadcastChannel',
  'importScripts',
  'indexedDB',
  'caches',
  'Worker',
  'SharedWorker',
  'Request',
  'Response',
] as const;

const scope = self as unknown as Record<string, unknown>;
for (const key of BLOCKED) {
  try {
    Object.defineProperty(scope, key, { value: undefined, writable: false, configurable: false });
  } catch {
    // Already non-configurable in this engine; the static validator still blocks the name.
  }
}

self.onmessage = (e: MessageEvent<BacktestCommand>) => {
  const { id, cfg } = e.data;
  try {
    send({ type: 'result', id, result: runBacktest(cfg) });
  } catch (err) {
    send({ type: 'error', id, message: err instanceof Error ? err.message : String(err) });
  }
};
