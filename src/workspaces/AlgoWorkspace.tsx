import { CircleStop, FileUp, LoaderCircle, Pause, Play, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { tick } from '../audio/tactileSound';
import { Fader } from '../components/Fader';
import { FileButton } from '../components/FileButton';
import { Empty, Panel, Stat } from '../components/Panel';
import { Plot } from '../components/Plot';
import { Segmented, Toggle, type SegOption } from '../components/Segmented';
import { Waterfall } from '../components/Waterfall';
import { money, num, pct, smoney, spct, spot as fmtSpot, usd, vol } from '../design/format';
import { usePalette } from '../design/palette';
import { BUCKETS, type BacktestResult, type Bucket, type HedgeConfig } from '../quant/backtester';
import { parseChainCsv } from '../quant/csv';
import { REGIME_ORDER, REGIMES } from '../quant/regimes';
import { STRATEGIES, type ParamSpec } from '../quant/strategies';
import type { RegimeId } from '../quant/types';
import { adaptRange } from '../scene/mapping';
import { sviGrid } from '../scene/grids';
import { Terrain } from '../scene/Terrain';
import { checkSource, strategyDef, useAlgo } from '../store/algo';
import { toast } from '../store/toasts';

const BUCKET_LABEL: Record<Bucket, string> = { delta: 'Δ', gamma: 'Γ', theta: 'Θ', vega: 'Vega', vanna: 'Vanna', volga: 'Volga', residual: 'Resid.', costs: 'Costs' };

const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const fmtDate = (ms: number): string => dateFmt.format(new Date(ms));

function paramFormat(p: ParamSpec): (v: number) => string {
  switch (p.unit) {
    case '%':
      return (v) => pct(v, 0);
    case 'Δ':
      return (v) => `${num(v, 2)}Δ`;
    case 'd':
      return (v) => `${num(v, 0)}d`;
    case '×':
      return (v) => `${num(v, 2)}×`;
    case 'σ':
      return (v) => `${num(v, 2)}σ`;
    case 'ct':
      return (v) => `${num(v, 0)} ct`;
    case 'steps':
      return (v) => `${num(v, 0)} steps`;
    default:
      return (v) => num(v, p.step < 1 ? 2 : 0);
  }
}

/** Re-run the backtest shortly after any input settles (skipped while the code does not parse). */
function useAutoRun(): void {
  const strategyId = useAlgo((s) => s.strategyId);
  const params = useAlgo((s) => s.params[s.strategyId]);
  const source = useAlgo((s) => s.sources[s.strategyId]);
  const data = useAlgo((s) => s.data);
  const execution = useAlgo((s) => s.execution);
  const hedge = useAlgo((s) => s.hedge);
  const capital = useAlgo((s) => s.capital);
  const autoRun = useAlgo((s) => s.autoRun);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      if (useAlgo.getState().result) return;
    }
    if (!autoRun || checkSource(source)) return;
    const t = setTimeout(() => void useAlgo.getState().run(), 420);
    return () => clearTimeout(t);
  }, [strategyId, params, source, data, execution, hedge, capital, autoRun]);
}

// ─────────────────────────── Left column ───────────────────────────

function StrategyPicker() {
  const id = useAlgo((s) => s.strategyId);
  const select = useAlgo((s) => s.select);
  return (
    <Panel title="Strategy">
      <div role="radiogroup" aria-label="Strategy" className="flex flex-col gap-1 px-2 pb-2">
        {STRATEGIES.map((s) => {
          const active = s.id === id;
          return (
            <button
              key={s.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => {
                if (active) return;
                tick('detent');
                select(s.id);
              }}
              className={`rounded-[8px] border px-2.5 py-2 text-left transition-colors ${active ? 'border-[color-mix(in_srgb,var(--amber)_55%,transparent)] bg-raise' : 'border-transparent hover:bg-raise'}`}
            >
              <span className="flex items-baseline justify-between gap-2">
                <span className={`shrink-0 text-[13px] font-medium ${active ? 'text-ink' : 'text-ink-2'}`}>{s.short}</span>
                <span className="label min-w-0 truncate" title={REGIMES[s.regime].name}>
                  {REGIMES[s.regime].name}
                </span>
              </span>
              <span className="mt-0.5 block text-[12px] leading-4 text-ink-3">{s.name}</span>
            </button>
          );
        })}
      </div>
    </Panel>
  );
}

function Knobs() {
  const id = useAlgo((s) => s.strategyId);
  const values = useAlgo((s) => s.params[s.strategyId]);
  const setParam = useAlgo((s) => s.setParam);
  const def = strategyDef(id);
  return (
    <Panel title="Knobs" meta={def.blurb} bodyClassName="flex flex-col gap-3 px-3.5 pb-3.5">
      {def.params.map((p) => (
        <Fader key={p.key} label={p.label} value={values[p.key] ?? p.value} min={p.min} max={p.max} step={p.step} fineStep={p.step / 10} defaultValue={p.value} format={paramFormat(p)} tone="amber" onChange={(v) => setParam(p.key, v)} />
      ))}
    </Panel>
  );
}

const HEDGE_MODES: SegOption<HedgeConfig['mode']>[] = [
  { value: 'none', label: 'Unhedged' },
  { value: 'interval', label: 'Interval' },
  { value: 'band', label: 'Delta band' },
];

function DataAndExecution() {
  const data = useAlgo((s) => s.data);
  const execution = useAlgo((s) => s.execution);
  const hedge = useAlgo((s) => s.hedge);
  const capital = useAlgo((s) => s.capital);
  const a = useAlgo.getState();
  const regime: RegimeId = data.kind === 'synthetic' ? data.regime : 'calm';
  return (
    <Panel title="Data and execution" bodyClassName="flex flex-col gap-3 px-3.5 pb-3.5">
      <div className="flex flex-col gap-1.5">
        <span className="label">History</span>
        <Segmented
          size="sm"
          label="Backtest data"
          value={data.kind}
          options={[
            { value: 'synthetic', label: 'Synthetic' },
            { value: 'csv', label: 'CSV file', title: 'Load a multi-timestamp option chain CSV' },
          ]}
          onChange={(k) => {
            if (k === 'synthetic') a.setData({ kind: 'synthetic', regime, seed: data.kind === 'synthetic' ? data.seed : 42, months: data.kind === 'synthetic' ? data.months : 3 });
            else toast('Choose a CSV with several timestamps to backtest on it', 'neutral');
          }}
        />
      </div>
      {data.kind === 'synthetic' ? (
        <>
          <label className="flex flex-col gap-1.5">
            <span className="label">Regime</span>
            <select className="field" value={data.regime} onChange={(e) => a.setData({ ...data, regime: e.target.value as RegimeId })}>
              {REGIME_ORDER.map((r) => (
                <option key={r} value={r}>
                  {REGIMES[r].name}
                </option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1.5">
              <span className="label">Seed</span>
              <input
                className="field num"
                inputMode="numeric"
                value={data.seed}
                onChange={(e) => {
                  const v = Number(e.target.value.replace(/\D/g, '').slice(0, 9));
                  if (Number.isFinite(v)) a.setData({ ...data, seed: v });
                }}
              />
            </label>
            <Fader label="Months" value={data.months} min={1} max={12} step={1} defaultValue={3} format={(v) => `${v} mo`} tone="cyan" detents={11} onChange={(v) => a.setData({ ...data, months: v })} />
          </div>
        </>
      ) : (
        <p className="text-[12px] text-ink-2">
          Using <span className="num text-ink">{data.label}</span>, {data.rows.length.toLocaleString('en-US')} rows.
        </p>
      )}
      <FileButton
        accept=".csv,text/csv"
        className="btn"
        onText={(text, name) => {
          const res = parseChainCsv(text);
          if (res.timestamps < 2) {
            toast(`${name} has ${res.timestamps} timestamp${res.timestamps === 1 ? '' : 's'}; a backtest needs at least two`, 'negative');
            return;
          }
          a.setData({ kind: 'csv', label: name, rows: res.rows });
          toast(`Backtesting on ${name}: ${res.timestamps} timestamps`, 'positive');
        }}
      >
        <FileUp size={14} /> Backtest a CSV
      </FileButton>
      <div className="h-px bg-line" />
      <Fader label="Slippage" value={execution.slippage} min={0} max={1} step={0.05} defaultValue={0.1} format={(v) => `${pct(v, 0)} of half-spread`} tone="crimson" onChange={(v) => a.setExecution({ slippage: v })} />
      <Fader label="Commission" value={execution.commission} min={0} max={3} step={0.05} defaultValue={0.65} format={(v) => `${money(v, 2)} / contract`} tone="crimson" onChange={(v) => a.setExecution({ commission: v })} />
      <div className="flex flex-col gap-1.5">
        <span className="label">Delta hedge</span>
        <Segmented size="sm" label="Delta hedge" value={hedge.mode} options={HEDGE_MODES} onChange={(mode) => a.setHedge({ mode })} />
      </div>
      {hedge.mode === 'interval' && <Fader label="Hedge every" value={hedge.intervalSteps} min={1} max={16} step={1} defaultValue={4} format={(v) => `${v} steps`} tone="cyan" detents={15} onChange={(v) => a.setHedge({ intervalSteps: v })} />}
      {hedge.mode === 'band' && <Fader label="Band" value={hedge.band} min={25} max={2000} step={25} defaultValue={200} format={(v) => `±${num(v, 0)} Δ`} tone="cyan" onChange={(v) => a.setHedge({ band: v })} />}
      <label className="flex flex-col gap-1.5">
        <span className="label">Capital</span>
        <select className="field" value={capital} onChange={(e) => a.setCapital(Number(e.target.value))}>
          {[250_000, 500_000, 1_000_000, 2_500_000, 5_000_000].map((c) => (
            <option key={c} value={c}>
              {money(c)}
            </option>
          ))}
        </select>
      </label>
    </Panel>
  );
}

function RunBar() {
  const status = useAlgo((s) => s.status);
  const autoRun = useAlgo((s) => s.autoRun);
  const result = useAlgo((s) => s.result);
  const error = useAlgo((s) => s.error);
  const a = useAlgo.getState();
  return (
    <section aria-label="Run" className="slab flex flex-wrap items-center gap-2 px-3 py-2.5">
      {status === 'running' ? (
        <button type="button" className="btn" onClick={() => a.cancel()}>
          <CircleStop size={14} /> Cancel
        </button>
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => void a.run()} title="Run (⌘↵ in the editor)">
          <Play size={14} /> Run backtest
        </button>
      )}
      <Toggle label="Auto re-run" checked={autoRun} onChange={(v) => a.setAutoRun(v)} tone="amber" />
      <span className="ml-auto text-[12px]" role="status" aria-live="polite">
        {status === 'running' && (
          <span className="flex items-center gap-1.5 text-ink-2">
            <LoaderCircle size={13} className="animate-spin" /> Running in worker
          </span>
        )}
        {status === 'done' && result && (
          <span className="num text-ink-3">
            {result.steps} steps in {num(result.elapsedMs, 0)} ms
          </span>
        )}
        {status === 'error' && error && (
          <span style={{ color: 'var(--crimson)' }}>
            {error.line ? `Line ${error.line}: ` : ''}
            {error.step !== null ? `step ${error.step}: ` : ''}
            {error.message}
          </span>
        )}
      </span>
    </section>
  );
}

function History() {
  const history = useAlgo((s) => s.history);
  const a = useAlgo.getState();
  if (!history.length) return null;
  return (
    <Panel title="Saved runs" meta={`${history.length} kept`} bodyClassName="px-2 pb-2">
      <ul className="flex flex-col">
        {history.slice(0, 8).map((h) => (
          <li key={h.id} className="flex items-center gap-1 border-b border-line last:border-b-0">
            <button type="button" className="min-w-0 flex-1 py-1.5 pl-1 text-left" onClick={() => void a.loadRun(h.id)}>
              <span className="block truncate text-[13px] text-ink-2">{h.strategyName}</span>
              <span className="num block truncate text-[11px] text-ink-3">
                Sharpe {num(h.sharpe, 2)}, {spct(h.totalReturn, 1)}, DD {pct(h.maxDrawdown, 1)}
              </span>
            </button>
            <button type="button" className="btn btn-ghost icon-btn h-7 w-7" aria-label={`Delete run ${h.strategyName}`} onClick={() => void a.deleteRun(h.id)}>
              <Trash2 size={13} />
            </button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

// ─────────────────────────── Center column ───────────────────────────

function EquityPanel({ r }: { r: BacktestResult }) {
  const p = usePalette();
  const replayStep = useAlgo((s) => s.replayStep);
  const frame = r.frames[Math.min(replayStep, r.frames.length - 1)];
  const markers = frame ? [{ x: frame.t, color: p.violet, label: 'Replay' }] : [];
  return (
    <Panel title="Equity" meta={`${r.strategyName}, ${r.dataLabel}`} className="h-full min-h-[300px]" bodyClassName="flex min-h-0 flex-col px-1 pb-2">
      <div className="min-h-0 flex-[2.2]">
        <Plot ariaLabel="Equity curve" xTime series={[{ id: 'eq', label: 'Equity', x: r.times, y: r.equity, color: p.cyan, width: 1.75 }]} markers={markers} xFormat={fmtDate} yFormat={usd} />
      </div>
      <div className="min-h-0 flex-1">
        <Plot ariaLabel="Underwater drawdown" xTime series={[{ id: 'dd', label: 'Drawdown', x: r.times, y: r.drawdown, color: p.crimson, fill: true, fillOpacity: 0.22, width: 1.25 }]} markers={markers} yDomain={[Math.min(-0.005, Math.min(...r.drawdown) * 1.1), 0]} xFormat={fmtDate} yFormat={(v) => pct(v, 1)} yTicks={2} />
      </div>
    </Panel>
  );
}

function AttributionPanel({ r }: { r: BacktestResult }) {
  const steps = BUCKETS.map((b) => ({ id: b, label: BUCKET_LABEL[b], value: r.attribution[b] }));
  const explained = r.grossExplained > 0 ? 1 - Math.abs(r.attribution.residual) / r.grossExplained : 1;
  return (
    <Panel title="P&L attribution" meta={`Taylor terms explain ${pct(Math.max(0, explained), 1)} of gross`} className="min-h-[240px]" bodyClassName="px-2 pb-2">
      <Waterfall steps={steps} total={r.attribution.total} ariaLabel="P&L attribution waterfall by Greek" />
    </Panel>
  );
}

function MetricsPanel({ r }: { r: BacktestResult }) {
  const m = r.metrics;
  const good = (v: number, ok: boolean): string => (ok ? 'var(--emerald)' : v === 0 ? 'var(--ink)' : 'var(--crimson)');
  return (
    <Panel title="Performance" bodyClassName="@container px-3.5 pb-3.5">
      <div className="grid grid-cols-2 content-start gap-x-4 gap-y-3 @min-[300px]:grid-cols-3">
      <Stat label="Total return" value={spct(m.totalReturn, 2)} tone={good(m.totalReturn, m.totalReturn > 0)} />
      <Stat label="CAGR" value={spct(m.cagr, 1)} />
      <Stat label="Volatility" value={vol(m.volAnnual, 1)} />
      <Stat label="Sharpe" value={num(m.sharpe, 2)} tone={good(m.sharpe, m.sharpe > 1)} />
      <Stat label="Sortino" value={num(m.sortino, 2)} />
      <Stat label="Calmar" value={num(m.calmar, 2)} />
      <Stat label="Max drawdown" value={pct(m.maxDrawdownPct, 2)} tone="var(--crimson)" sub={usd(m.maxDrawdown)} />
      <Stat label="Win rate" value={pct(m.winRate, 1)} sub={`${m.trades} trades`} />
      <Stat label="Profit factor" value={Number.isFinite(m.profitFactor) ? num(m.profitFactor, 2) : '∞'} />
      <Stat label="Avg trade" value={smoney(m.avgTrade)} />
      <Stat label="Max margin" value={pct(m.maxMarginUtil, 1)} tone={m.maxMarginUtil > 0.8 ? 'var(--crimson)' : undefined} />
      <Stat label="End equity" value={usd(m.endEquity)} />
      </div>
    </Panel>
  );
}

type LogTab = 'trades' | 'fills' | 'logs';

function LogPanel({ r }: { r: BacktestResult }) {
  const [tab, setTab] = useState<LogTab>('trades');
  return (
    <Panel
      title="Blotter"
      actions={
        <Segmented
          size="sm"
          label="Blotter view"
          value={tab}
          options={[
            { value: 'trades', label: `Trades ${r.trades.length}` },
            { value: 'fills', label: `Fills ${r.fills.length}` },
            { value: 'logs', label: `Log ${r.logs.length}` },
          ]}
          onChange={setTab}
        />
      }
      className="h-full min-h-[220px]"
      bodyClassName="overflow-auto"
    >
      {tab === 'trades' && (
        <table className="dense-table w-full min-w-[640px]">
          <thead className="sticky top-0 bg-panel">
            <tr>
              <th scope="col">Opened</th>
              <th scope="col">Closed</th>
              <th scope="col">Legs</th>
              <th scope="col" className="text-right">Premium</th>
              <th scope="col" className="text-right">P&L</th>
              <th scope="col" className="text-right">Costs</th>
              <th scope="col">Reason</th>
            </tr>
          </thead>
          <tbody>
            {[...r.trades].reverse().map((t) => (
              <tr key={t.id}>
                <td className="num">{fmtDate(t.openedAt)}</td>
                <td className="num">{t.closedAt ? fmtDate(t.closedAt) : 'Open'}</td>
                <td className="num max-w-[220px] truncate" title={t.legs}>
                  {t.legs}
                </td>
                <td className="num text-right">{smoney(-t.entryPremium)}</td>
                <td className="num text-right" style={{ color: t.pnl >= 0 ? 'var(--emerald)' : 'var(--crimson)' }}>
                  {smoney(t.pnl)}
                </td>
                <td className="num text-right text-ink-3">{money(t.costs)}</td>
                <td className="max-w-[200px] truncate text-ink-3" title={t.reason}>
                  {t.reason}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {tab === 'fills' && (
        <table className="dense-table w-full min-w-[560px]">
          <thead className="sticky top-0 bg-panel">
            <tr>
              <th scope="col">Time</th>
              <th scope="col">Kind</th>
              <th scope="col">Instrument</th>
              <th scope="col" className="text-right">Qty</th>
              <th scope="col" className="text-right">Price</th>
              <th scope="col" className="text-right">Cost</th>
            </tr>
          </thead>
          <tbody>
            {r.fills
              .slice(-400)
              .reverse()
              .map((f, i) => (
                <tr key={`${f.step}-${i}`}>
                  <td className="num">{fmtDate(f.t)}</td>
                  <td>{f.kind}</td>
                  <td className="num max-w-[220px] truncate">{f.label}</td>
                  <td className="num text-right">{num(f.qty, Math.abs(f.qty) < 10 ? 2 : 0)}</td>
                  <td className="num text-right">{num(f.price, 2)}</td>
                  <td className="num text-right text-ink-3">{money(f.cost, 2)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      )}
      {tab === 'logs' && (
        <pre className="num px-3.5 py-2 text-[12px] leading-5 whitespace-pre-wrap text-ink-2">{r.logs.length ? r.logs.slice(-300).join('\n') : 'ctx.log(...) output appears here.'}</pre>
      )}
    </Panel>
  );
}

// ─────────────────────────── Right column ───────────────────────────

function CodeEditor() {
  const source = useAlgo((s) => s.sources[s.strategyId]);
  const runError = useAlgo((s) => s.error);
  const setSource = useAlgo((s) => s.setSource);
  const resetSource = useAlgo((s) => s.resetSource);
  const issue = useMemo(() => checkSource(source), [source]);
  const lines = source.split('\n').length;
  const errLine = issue?.line ?? runError?.line ?? null;
  const statusId = 'code-status';
  return (
    <Panel
      title="onTick(ctx)"
      meta="runs sandboxed in a worker"
      actions={
        <button type="button" className="btn btn-ghost" onClick={() => resetSource()}>
          <RotateCcw size={13} /> Reset
        </button>
      }
      className="h-full min-h-[320px]"
      bodyClassName="flex min-h-0 flex-col"
    >
      <div className="code-scroll mx-2 min-h-0 flex-1 overflow-auto rounded-[8px] border border-line bg-bg">
        <div className="flex min-w-max">
          <div className="code-gutter sticky left-0 z-10 shrink-0 bg-bg py-2 pl-2 select-none" aria-hidden="true">
            {Array.from({ length: lines }, (_, i) => (
              <div key={i} data-error={i + 1 === errLine}>
                {i + 1}
              </div>
            ))}
          </div>
          <textarea
            value={source}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            wrap="off"
            aria-label="Strategy source code"
            aria-invalid={issue !== null}
            aria-describedby={statusId}
            rows={lines}
            className="min-w-[520px] flex-1 py-2 pr-4 pl-1"
            style={{ height: lines * 19 + 16 }}
            onChange={(e) => setSource(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void useAlgo.getState().run();
                return;
              }
              if (e.key === 'Tab' && !e.shiftKey) {
                e.preventDefault();
                const el = e.currentTarget;
                const { selectionStart: a, selectionEnd: b, value } = el;
                const next = `${value.slice(0, a)}  ${value.slice(b)}`;
                setSource(next);
                requestAnimationFrame(() => {
                  el.selectionStart = el.selectionEnd = a + 2;
                });
              }
            }}
          />
        </div>
      </div>
      <p id={statusId} className="px-3.5 py-2 text-[12px]" style={{ color: issue || (runError && runError.line) ? 'var(--crimson)' : 'var(--ink-3)' }}>
        {issue ? `Line ${issue.line ?? '?'}: ${issue.message}` : runError?.line ? `Line ${runError.line}: ${runError.message}` : 'Parses cleanly. Edits re-run the backtest; ⌘↵ runs now, Tab indents.'}
      </p>
    </Panel>
  );
}

const EVENT_COLOR: Record<string, string> = { entry: 'var(--emerald)', exit: 'var(--amber)', hedge: 'var(--cyan)', expiry: 'var(--violet)' };

function ReplayPanel({ r }: { r: BacktestResult }) {
  const step = useAlgo((s) => s.replayStep);
  const setStep = useAlgo((s) => s.setReplayStep);
  const [playing, setPlaying] = useState(false);
  const frames = r.frames;
  const idx = Math.min(step, Math.max(0, frames.length - 1));
  const frame = frames[idx];
  const grid = useMemo(() => (frame ? sviGrid(frame.slices, 48, 24) : null), [frame]);
  const hiRef = useRef<number | null>(null);
  const hi = grid ? adaptRange(hiRef.current, grid.max, 0.1) : 1;
  hiRef.current = hi;

  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      const cur = useAlgo.getState().replayStep;
      if (cur >= frames.length - 1) {
        setPlaying(false);
        return;
      }
      useAlgo.getState().setReplayStep(cur + 1);
    }, 140);
    return () => clearInterval(t);
  }, [playing, frames.length]);

  const prevStep = idx > 0 ? frames[idx - 1].step : -1;
  const events = frame ? r.events.filter((e) => e.step > prevStep && e.step <= frame.step) : [];
  const eventFrame = (s: number): number => {
    let lo = 0;
    for (let i = 0; i < frames.length; i++) if (frames[i].step <= s) lo = i;
    return lo;
  };

  if (!frame || !grid) return <Panel title="Replay"><Empty title="No frames recorded" /></Panel>;
  const xTicks = [-2, -1, 0, 1, 2].map((z) => ({ at: (z - grid.zMin) / (grid.zMax - grid.zMin), label: z === 0 ? 'ATM' : `${z > 0 ? '+' : '−'}${Math.abs(z)}σ` }));
  const zTicks = [0, 0.5, 1].map((f) => ({ at: f, label: `${Math.round(grid.T[Math.round(f * (grid.nt - 1))] * 365)}d` }));
  return (
    <Panel title="Surface replay" meta={`${fmtDate(frame.t)}, spot ${fmtSpot(frame.spot)}`} className="h-full min-h-[340px]" bodyClassName="flex min-h-0 flex-col">
      <div className="relative min-h-[200px] flex-1">
        <div className="absolute inset-0">
          <Terrain label={`Replayed SVI surface on ${fmtDate(frame.t)}`} nx={grid.nx} nt={grid.nt} values={grid.values} mode="sequential" lo={0} hi={hi} xTicks={xTicks} zTicks={zTicks} yFormat={(v) => `${num(v * 100, 0)}%`} xTitle="Moneyness" zTitle="Expiry" yTitle="Implied vol" markU={(0 - grid.zMin) / (grid.zMax - grid.zMin)} />
        </div>
      </div>
      <div className="flex items-end gap-2 px-3.5 pt-2">
        <button
          type="button"
          className="btn icon-btn"
          aria-label={playing ? 'Pause replay' : 'Play replay'}
          onClick={() => {
            if (!playing && idx >= frames.length - 1) setStep(0);
            setPlaying((p) => !p);
          }}
        >
          {playing ? <Pause size={15} /> : <Play size={15} />}
        </button>
        <div className="min-w-0 flex-1">
          <svg className="block h-2 w-full" viewBox="0 0 100 2" preserveAspectRatio="none" aria-hidden="true">
            {r.events
              .filter((e) => e.kind !== 'hedge')
              .map((e, i) => (
                <rect key={i} x={(eventFrame(e.step) / Math.max(1, frames.length - 1)) * 100 - 0.25} y={0} width={0.5} height={2} fill={EVENT_COLOR[e.kind]} />
              ))}
          </svg>
          <Fader label="Step" value={idx} min={0} max={Math.max(1, frames.length - 1)} step={1} defaultValue={frames.length - 1} format={(v) => `${v + 1} / ${frames.length}`} tone="violet" onChange={setStep} />
        </div>
      </div>
      <ul className="flex h-8 shrink-0 items-center gap-x-4 overflow-hidden px-3.5 pb-1 text-[12px] whitespace-nowrap text-ink-2" aria-label="Events at this step">
        {events.length === 0 ? (
          <li className="text-ink-3">No trades or hedges at this step</li>
        ) : (
          events.slice(0, 3).map((e, i) => (
            <li key={i} className="flex min-w-0 items-center gap-1.5">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: EVENT_COLOR[e.kind] }} />
              <span className="truncate">{e.label}</span>
            </li>
          ))
        )}
      </ul>
    </Panel>
  );
}

export function AlgoWorkspace() {
  useAutoRun();
  const result = useAlgo((s) => s.result);
  const status = useAlgo((s) => s.status);
  return (
    <div className="ws grid grid-cols-1 gap-3 lg:grid-cols-[288px_minmax(0,1fr)] xl:h-full xl:grid-cols-[300px_minmax(0,1fr)_minmax(360px,0.85fr)]">
      <div className="flex min-h-0 flex-col gap-3 lg:row-span-2 xl:row-span-1 xl:overflow-y-auto">
        <StrategyPicker />
        <Knobs />
        <DataAndExecution />
        <History />
      </div>
      <div className="flex min-h-0 flex-col gap-3 xl:overflow-y-auto">
        <RunBar />
        {result ? (
          <>
            <div className="min-h-[300px] xl:min-h-0 xl:flex-[1.2]">
              <EquityPanel r={result} />
            </div>
            <div className="grid gap-3 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] xl:flex-1">
              <AttributionPanel r={result} />
              <MetricsPanel r={result} />
            </div>
            <div className="min-h-[220px] xl:flex-1">
              <LogPanel r={result} />
            </div>
          </>
        ) : (
          <Panel title="Results" className="min-h-[300px] flex-1">
            <Empty title={status === 'running' ? 'Running the first backtest' : 'No results yet'}>Results stream back from the backtest worker: equity, drawdown, Greek attribution and the trade blotter.</Empty>
          </Panel>
        )}
      </div>
      <div className="flex min-h-0 flex-col gap-3 lg:col-start-2 xl:col-start-3 xl:row-start-1 xl:overflow-y-auto">
        <div className="min-h-[320px] xl:min-h-0 xl:flex-1">
          <CodeEditor />
        </div>
        {result && (
          <div className="min-h-[360px] xl:min-h-0 xl:flex-1">
            <ReplayPanel r={result} />
          </div>
        )}
      </div>
    </div>
  );
}
