/** Algo lab: strategy, knobs, editable onTick code, data and execution settings, runs and history. */
import { create } from 'zustand';
import { DEFAULT_EXECUTION, DEFAULT_HEDGE, type BacktestConfig, type BacktestResult, type ExecutionConfig, type HedgeConfig } from '../quant/backtester';
import type { CsvRow } from '../quant/csv';
import { REGIMES } from '../quant/regimes';
import { validateSource, type ValidationIssue } from '../quant/sandbox';
import { paramValues, STRATEGIES, type StrategyDef } from '../quant/strategies';
import type { RegimeId } from '../quant/types';
import { BacktestRunner, CancelledError } from '../workers/client';
import { db, newId, safe, saveRun, type SavedRun, type SavedStrategy } from './db';
import { toast } from './toasts';

export type AlgoData = { kind: 'synthetic'; regime: RegimeId; seed: number; months: number } | { kind: 'csv'; label: string; rows: CsvRow[] };

export type RunMeta = Omit<SavedRun, 'config' | 'result'>;

export interface AlgoError {
  message: string;
  line: number | null;
  step: number | null;
}

interface AlgoState {
  strategyId: string;
  params: Record<string, Record<string, number>>;
  sources: Record<string, string>;
  data: AlgoData;
  execution: ExecutionConfig;
  hedge: HedgeConfig;
  capital: number;
  autoRun: boolean;
  status: 'idle' | 'running' | 'done' | 'error';
  error: AlgoError | null;
  result: BacktestResult | null;
  replayStep: number;
  history: RunMeta[];
  hydrate: () => Promise<void>;
  select: (id: string) => void;
  setParam: (key: string, value: number) => void;
  setSource: (code: string) => void;
  resetSource: () => void;
  setData: (data: AlgoData) => void;
  setExecution: (patch: Partial<ExecutionConfig>) => void;
  setHedge: (patch: Partial<HedgeConfig>) => void;
  setCapital: (c: number) => void;
  setAutoRun: (on: boolean) => void;
  run: () => Promise<void>;
  cancel: () => void;
  setReplayStep: (i: number) => void;
  refreshHistory: () => Promise<void>;
  loadRun: (id: string) => Promise<void>;
  deleteRun: (id: string) => Promise<void>;
}

const runner = new BacktestRunner();

export function strategyDef(id: string): StrategyDef {
  return STRATEGIES.find((s) => s.id === id) ?? STRATEGIES[0];
}

/** Parses without executing: reports syntax errors with a line number where the engine gives one. */
export function checkSource(src: string): ValidationIssue | null {
  const issue = validateSource(src);
  if (issue) return issue;
  try {
    // Constructing (not calling) the function only parses the code.
    new Function(`"use strict";\n${src}\n;return typeof onTick === "function" ? onTick : null;`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { message: `Syntax error: ${msg}`, line: null };
  }
  if (!/\bfunction\s+onTick\s*\(|\bonTick\s*=/.test(src)) return { message: 'Define function onTick(ctx) { … }', line: null };
  return null;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function persistStrategy(id: string, source: string, params: Record<string, number>): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const row: SavedStrategy = { id, source, params, updatedAt: Date.now() };
    void safe(() => db.strategies.put(row), '');
  }, 600);
}

function dataLabel(d: AlgoData): string {
  return d.kind === 'csv' ? d.label : `${REGIMES[d.regime].name}, ${d.months} mo, seed ${d.seed}`;
}

const initialParams = Object.fromEntries(STRATEGIES.map((s) => [s.id, paramValues(s)]));
const initialSources = Object.fromEntries(STRATEGIES.map((s) => [s.id, s.source]));

export const useAlgo = create<AlgoState>()((set, get) => ({
  strategyId: STRATEGIES[0].id,
  params: initialParams,
  sources: initialSources,
  data: { kind: 'synthetic', regime: STRATEGIES[0].regime, seed: 42, months: 3 },
  execution: { ...DEFAULT_EXECUTION },
  hedge: { ...DEFAULT_HEDGE },
  capital: 1_000_000,
  autoRun: true,
  status: 'idle',
  error: null,
  result: null,
  replayStep: 0,
  history: [],

  hydrate: async () => {
    const saved = await safe(() => db.strategies.toArray(), [] as SavedStrategy[]);
    if (saved.length) {
      const params = { ...get().params };
      const sources = { ...get().sources };
      for (const s of saved) {
        if (!(s.id in sources)) continue;
        sources[s.id] = s.source;
        params[s.id] = { ...params[s.id], ...s.params };
      }
      set({ params, sources });
    }
    await get().refreshHistory();
  },
  select: (id) => {
    const def = strategyDef(id);
    const d = get().data;
    set({ strategyId: def.id, error: null, data: d.kind === 'synthetic' ? { ...d, regime: def.regime } : d });
  },
  setParam: (key, value) => {
    const { strategyId, params, sources } = get();
    const next = { ...params[strategyId], [key]: value };
    set({ params: { ...params, [strategyId]: next } });
    persistStrategy(strategyId, sources[strategyId], next);
  },
  setSource: (code) => {
    const { strategyId, sources, params } = get();
    set({ sources: { ...sources, [strategyId]: code } });
    persistStrategy(strategyId, code, params[strategyId]);
  },
  resetSource: () => {
    const def = strategyDef(get().strategyId);
    const { sources, params } = get();
    set({ sources: { ...sources, [def.id]: def.source }, params: { ...params, [def.id]: paramValues(def) }, error: null });
    persistStrategy(def.id, def.source, paramValues(def));
  },
  setData: (data) => set({ data }),
  setExecution: (patch) => set((s) => ({ execution: { ...s.execution, ...patch } })),
  setHedge: (patch) => set((s) => ({ hedge: { ...s.hedge, ...patch } })),
  setCapital: (capital) => set({ capital }),
  setAutoRun: (autoRun) => set({ autoRun }),
  run: async () => {
    const st = get();
    const def = strategyDef(st.strategyId);
    const source = st.sources[def.id];
    const issue = checkSource(source);
    if (issue) {
      set({ status: 'error', error: { message: issue.message, line: issue.line, step: null } });
      return;
    }
    const cfg: BacktestConfig = {
      strategyName: def.name,
      source,
      params: st.params[def.id],
      data: st.data.kind === 'csv' ? { kind: 'csv', rows: st.data.rows, label: st.data.label } : { ...st.data },
      execution: st.execution,
      hedge: st.hedge,
      initialCapital: st.capital,
      stepMinutes: 60,
      maxFrames: 160,
    };
    set({ status: 'running', error: null });
    try {
      const result = await runner.run(cfg);
      if (!result.ok) {
        const err = result.error;
        set({ status: 'error', error: { message: err?.message ?? 'Backtest failed', line: err?.line ?? null, step: err?.step ?? null }, result: null });
        return;
      }
      set({ status: 'done', result, replayStep: Math.max(0, result.frames.length - 1) });
      const run: SavedRun = {
        id: newId('run'),
        createdAt: Date.now(),
        strategyName: def.short,
        dataLabel: dataLabel(st.data),
        sharpe: result.metrics.sharpe,
        totalReturn: result.metrics.totalReturn,
        maxDrawdown: result.metrics.maxDrawdownPct,
        config: cfg.data.kind === 'csv' ? { ...cfg, data: { kind: 'csv', rows: [], label: cfg.data.label } } : cfg,
        result: { ...result, frames: result.frames.slice(-60) },
      };
      // A re-run of an unchanged configuration replaces its previous entry instead of piling up.
      const key = JSON.stringify(run.config);
      void (async () => {
        const newest = await safe(() => db.runs.orderBy('createdAt').last(), undefined);
        if (newest && JSON.stringify(newest.config) === key) await safe(() => db.runs.delete(newest.id), undefined);
        await saveRun(run);
        await get().refreshHistory();
      })();
    } catch (e) {
      if (e instanceof CancelledError) return;
      set({ status: 'error', error: { message: e instanceof Error ? e.message : String(e), line: null, step: null } });
    }
  },
  cancel: () => {
    runner.cancel();
    set({ status: 'idle' });
  },
  setReplayStep: (replayStep) => set({ replayStep }),
  refreshHistory: async () => {
    const rows = await safe(() => db.runs.orderBy('createdAt').reverse().toArray(), [] as SavedRun[]);
    set({ history: rows.map(({ config: _c, result: _r, ...meta }) => meta) });
  },
  loadRun: async (id) => {
    const run = await safe(() => db.runs.get(id), undefined);
    if (!run) return;
    set({ result: run.result, status: 'done', error: null, replayStep: Math.max(0, run.result.frames.length - 1) });
    toast(`Loaded run: ${run.strategyName}, ${run.dataLabel}`);
  },
  deleteRun: async (id) => {
    await safe(() => db.runs.delete(id), undefined);
    await get().refreshHistory();
  },
}));
