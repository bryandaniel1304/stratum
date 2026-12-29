/**
 * IndexedDB persistence (Dexie): saved portfolios, edited strategies,
 * backtest runs and preferences. Every call degrades to a no-op when
 * IndexedDB is unavailable (private browsing, blocked storage).
 */
import Dexie, { type EntityTable } from 'dexie';
import type { BacktestConfig, BacktestResult } from '../quant/backtester';
import type { Leg } from '../quant/portfolio';

export interface SavedPortfolio {
  id: string;
  name: string;
  underlying: string;
  legs: Leg[];
  createdAt: number;
  updatedAt: number;
}

export interface SavedStrategy {
  /** Strategy definition id (one edited copy per built-in strategy). */
  id: string;
  source: string;
  params: Record<string, number>;
  updatedAt: number;
}

export interface SavedRun {
  id: string;
  createdAt: number;
  strategyName: string;
  dataLabel: string;
  sharpe: number;
  totalReturn: number;
  maxDrawdown: number;
  config: BacktestConfig;
  result: BacktestResult;
}

export interface PrefRow {
  key: string;
  value: unknown;
}

export const db = new Dexie('stratum') as Dexie & {
  portfolios: EntityTable<SavedPortfolio, 'id'>;
  strategies: EntityTable<SavedStrategy, 'id'>;
  runs: EntityTable<SavedRun, 'id'>;
  prefs: EntityTable<PrefRow, 'key'>;
};

db.version(1).stores({
  portfolios: 'id, updatedAt, name',
  strategies: 'id, updatedAt',
  runs: 'id, createdAt, strategyName',
  prefs: 'key',
});

export const MAX_RUNS = 24;

export async function safe<T>(op: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await op();
  } catch {
    return fallback;
  }
}

export function newId(prefix: string): string {
  const rnd = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}${rnd}`;
}

export async function saveRun(run: SavedRun): Promise<void> {
  await safe(async () => {
    await db.runs.put(run);
    const all = await db.runs.orderBy('createdAt').reverse().primaryKeys();
    if (all.length > MAX_RUNS) await db.runs.bulkDelete(all.slice(MAX_RUNS));
  }, undefined);
}

export async function loadPrefs(): Promise<Record<string, unknown>> {
  return safe(async () => Object.fromEntries((await db.prefs.toArray()).map((p) => [p.key, p.value])), {});
}

export async function savePref(key: string, value: unknown): Promise<void> {
  await safe(() => db.prefs.put({ key, value }), '');
}
