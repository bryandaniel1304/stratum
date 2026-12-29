import { Check, LoaderCircle, Play } from 'lucide-react';
import { useMemo, useState } from 'react';
import { tick } from '../audio/tactileSound';
import { Fader } from '../components/Fader';
import { Empty, Panel, Stat } from '../components/Panel';
import { Plot } from '../components/Plot';
import { Segmented } from '../components/Segmented';
import { money, num, pct, smoney, spct, susd } from '../design/format';
import { usePalette } from '../design/palette';
import { combineScenarios, MACRO_SHOCKS, riskMargin, scenarioPnl, stressGrid, type Scenario } from '../quant/risk';
import type { ValuationContext } from '../quant/portfolio';
import { Terrain, symmetricRange } from '../scene/Terrain';
import { useMarket } from '../store/market';
import { activeShocks, useRisk } from '../store/risk';
import { useStrategy } from '../store/strategy';
import { useUi } from '../store/ui';
import { valuationContext } from '../store/valuation';

const SPOT_SHOCKS = [-0.25, -0.2, -0.15, -0.1, -0.05, -0.025, 0, 0.025, 0.05, 0.1, 0.15, 0.2, 0.25];
const IV_SHOCKS = [1, 0.75, 0.5, 0.25, 0.1, 0, -0.1, -0.25, -0.4];

function describeScenario(s: Scenario): string {
  const parts: string[] = [];
  if (s.spot) parts.push(`spot ${spct(s.spot, 1)}`);
  if (s.iv) parts.push(`IV ${spct(s.iv, 0)}`);
  if (s.rate) parts.push(`rates ${s.rate > 0 ? '+' : '−'}${num(Math.abs(s.rate) * 10_000, 0)} bp`);
  if (s.days) parts.push(`${s.days} days of decay`);
  return parts.length ? parts.join(', ') : 'No shock applied';
}

/** Context after a scenario has happened: shocked spot, scaled vols, shifted rates, later clock. */
function shockedContext(ctx: ValuationContext, s: Scenario): ValuationContext {
  return { spot: ctx.spot * (1 + s.spot), r: ctx.r + s.rate, q: ctx.q, nowMs: ctx.nowMs + s.days * 86_400_000, ivOf: (l) => ctx.ivOf(l) * (1 + s.iv) };
}

function ShockBar({ base, pnl }: { base: Scenario; pnl: number | null }) {
  const shocks = useRisk((s) => s.shocks);
  const toggle = useRisk((s) => s.toggleShock);
  const clear = useRisk((s) => s.clearShocks);
  return (
    <section aria-label="Macro shocks" className="slab flex flex-wrap items-center gap-2 px-3 py-2.5 lg:col-span-2">
      <h2 className="title mr-2">Macro shocks</h2>
      {MACRO_SHOCKS.map((m) => {
        const on = shocks.includes(m.id);
        return (
          <button
            key={m.id}
            type="button"
            aria-pressed={on}
            title={m.detail}
            onClick={() => {
              tick('toggle');
              toggle(m.id);
            }}
            className={`flex h-9 items-center gap-2 rounded-[8px] border px-2.5 text-[13px] transition-colors ${on ? 'border-amber/60 bg-amber/12 text-ink' : 'border-line bg-raise text-ink-2 hover:text-ink'}`}
          >
            <span className={`flex h-3.5 w-3.5 items-center justify-center rounded-[3px] border ${on ? 'border-amber bg-amber text-bg' : 'border-line-2'}`}>{on && <Check size={10} strokeWidth={3.5} />}</span>
            {m.name}
            <span className="text-[12px] text-ink-3 max-xl:hidden">{m.detail}</span>
          </button>
        );
      })}
      {shocks.length > 0 && (
        <button type="button" className="btn btn-ghost" onClick={clear}>
          Clear
        </button>
      )}
      <span className="ml-auto text-[13px] text-ink-2">
        {describeScenario(base)}
        {pnl !== null && shocks.length > 0 && (
          <span className="num ml-3" style={{ color: pnl >= 0 ? 'var(--emerald)' : 'var(--crimson)' }}>
            {smoney(pnl)}
          </span>
        )}
      </span>
    </section>
  );
}

/** Matrix cell: signed and compact so 13 columns fit; dollars are implied by the caption. */
function cellText(v: number): string {
  const a = Math.abs(v);
  const sign = v > 0.5 ? '+' : v < -0.5 ? '−' : '';
  if (a >= 1000) return `${sign}${(a / 1000).toFixed(a >= 99_950 ? 0 : 1)}k`;
  return `${sign}${Math.round(a)}`;
}

const shockLabel = (s: number): string => spct(s, Math.round(s * 1000) % 50 !== 0 ? 1 : 0);

function cellColor(v: number, s: number): string {
  const t = Math.min(1, Math.abs(v) / (s || 1));
  const pctMix = Math.round(8 + t * 52);
  return `color-mix(in srgb, ${v >= 0 ? 'var(--emerald)' : 'var(--crimson)'} ${pctMix}%, transparent)`;
}

function MatrixPanel({ ctx, base }: { ctx: ValuationContext; base: Scenario }) {
  const legs = useStrategy((s) => s.legs);
  const [mode, setMode] = useState<'grid' | '3d'>('grid');
  const grid = useMemo(() => stressGrid(legs, ctx, SPOT_SHOCKS, IV_SHOCKS, base), [legs, ctx, base]);
  const scale = Math.max(Math.abs(grid.min), Math.abs(grid.max));
  const topo = useMemo(() => {
    if (mode !== '3d') return null;
    const nx = 41;
    const nt = 29;
    const xs = Array.from({ length: nx }, (_, i) => -0.25 + (0.5 * i) / (nx - 1));
    const zs = Array.from({ length: nt }, (_, j) => -0.4 + (1.4 * j) / (nt - 1));
    const g = stressGrid(legs, ctx, xs, zs, base);
    const values = new Float32Array(nx * nt);
    for (let j = 0; j < nt; j++) for (let i = 0; i < nx; i++) values[j * nx + i] = g.pnl[j][i];
    return { nx, nt, values, s: symmetricRange(values, 1) };
  }, [mode, legs, ctx, base]);
  return (
    <Panel
      title="Spot × IV matrix"
      meta="P&L in $ vs now, full revaluation"
      actions={
        <Segmented
          size="sm"
          label="Matrix view"
          value={mode}
          options={[
            { value: 'grid', label: 'Heatmap' },
            { value: '3d', label: '3D topology' },
          ]}
          onChange={setMode}
        />
      }
      className="h-full max-lg:min-h-[380px]"
      bodyClassName="relative overflow-auto px-3 pb-3"
    >
      {mode === 'grid' ? (
        <table className="w-full min-w-[680px] border-separate border-spacing-[2px] text-[12px]">
          <caption className="sr-only">Position P&L for each combination of spot move (columns) and relative implied-volatility move (rows)</caption>
          <thead>
            <tr>
              <th scope="col" className="label pr-2 text-right font-normal whitespace-nowrap">
                IV ↓ Spot →
              </th>
              {SPOT_SHOCKS.map((s) => (
                <th key={s} scope="col" className="num pb-1 font-normal whitespace-nowrap text-ink-3">
                  {shockLabel(s)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {IV_SHOCKS.map((iv, r) => (
              <tr key={iv}>
                <th scope="row" className="num pr-2 text-right font-normal text-ink-3">
                  {spct(iv, 0)}
                </th>
                {SPOT_SHOCKS.map((s, c) => {
                  const v = grid.pnl[r][c];
                  const origin = s === 0 && iv === 0;
                  return (
                    <td key={s} className="num h-9 rounded-[3px] px-1 text-center whitespace-nowrap text-ink" title={`Spot ${shockLabel(s)}, IV ${spct(iv, 0)}: ${smoney(v)}`} style={{ background: cellColor(v, scale), outline: origin ? '1.5px solid var(--cyan)' : undefined, outlineOffset: -1 }}>
                      {cellText(v)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        topo && (
          <div className="absolute inset-0">
            <Terrain
              label="Position P&L topology over spot and implied-volatility shocks"
              nx={topo.nx}
              nt={topo.nt}
              values={topo.values}
              mode="diverging"
              lo={-topo.s}
              hi={topo.s}
              xTicks={[-0.2, -0.1, 0, 0.1, 0.2].map((s) => ({ at: (s + 0.25) / 0.5, label: spct(s, 0) }))}
              zTicks={[-0.4, 0, 0.5, 1].map((v) => ({ at: (v + 0.4) / 1.4, label: spct(v, 0) }))}
              yFormat={susd}
              xTitle="Spot shock"
              zTitle="IV shock"
              yTitle="P&L"
              markU={0.5}
              focusV={0.4 / 1.4}
            />
          </div>
        )
      )}
    </Panel>
  );
}

function VarPanel() {
  const result = useRisk((s) => s.result);
  const status = useRisk((s) => s.status);
  const error = useRisk((s) => s.error);
  const horizon = useRisk((s) => s.horizonDays);
  const paths = useRisk((s) => s.paths);
  const risk = useRisk.getState();
  const p = usePalette();
  const hist = useMemo(() => {
    if (!result) return null;
    const { x0, dx, counts } = result.histogram;
    const total = counts.reduce((a, b) => a + b, 0) || 1;
    return { x: counts.map((_, i) => x0 + (i + 0.5) * dx), y: counts.map((c) => c / total) };
  }, [result]);
  return (
    <Panel
      title="Monte Carlo VaR"
      meta={result ? `${num(result.paths, 0)} Heston-jump paths` : 'Heston with jumps, vol-of-vol on IV'}
      actions={
        <button type="button" className="btn btn-primary" disabled={status === 'running'} onClick={() => void risk.runVar()}>
          {status === 'running' ? <LoaderCircle size={14} className="animate-spin" /> : <Play size={14} />}
          {status === 'running' ? 'Simulating' : 'Run'}
        </button>
      }
      className="h-full max-lg:min-h-[340px]"
      bodyClassName="flex min-h-0 flex-col gap-3 px-3.5 pb-3.5"
    >
      <div className="grid grid-cols-2 gap-4">
        <Fader label="Horizon" value={horizon} min={1} max={30} step={1} defaultValue={10} format={(v) => `${v} days`} tone="violet" detents={29} onChange={risk.setHorizon} />
        <div className="flex flex-col gap-1.5">
          <span className="label">Paths</span>
          <Segmented
            size="sm"
            label="Simulation paths"
            value={paths}
            options={[
              { value: 5000, label: '5k' },
              { value: 20000, label: '20k' },
              { value: 50000, label: '50k' },
            ]}
            onChange={(v) => useRisk.setState({ paths: v })}
          />
        </div>
      </div>
      {error && <p className="text-[12px]" style={{ color: 'var(--crimson)' }}>{error}</p>}
      {result && hist ? (
        <>
          <div className="grid grid-cols-3 gap-x-4 gap-y-2 sm:grid-cols-6">
            <Stat label="VaR 95" value={money(result.var95)} tone="var(--amber)" />
            <Stat label="VaR 99" value={money(result.var99)} tone="var(--crimson)" />
            <Stat label="CVaR 95" value={money(result.cvar95)} tone="var(--amber)" />
            <Stat label="CVaR 99" value={money(result.cvar99)} tone="var(--crimson)" />
            <Stat label="Mean" value={smoney(result.mean)} />
            <Stat label="Std dev" value={money(result.sd)} />
          </div>
          <div className="min-h-[140px] flex-1">
            <Plot
              ariaLabel={`Distribution of ${horizon}-day P&L with VaR thresholds`}
              series={[{ id: 'h', label: 'Share of paths', x: hist.x, y: hist.y, color: p.violet, fill: true, fillOpacity: 0.25, width: 1.25 }]}
              markers={[
                { x: -result.var95, color: p.amber, label: 'VaR 95' },
                { x: -result.var99, color: p.crimson, label: 'VaR 99' },
                { x: 0, color: p.ink3, dash: true },
              ]}
              xFormat={susd}
              yFormat={(v) => pct(v, 1)}
              yTicks={3}
            />
          </div>
        </>
      ) : (
        <Empty title={status === 'running' ? 'Simulating paths in a worker' : 'Run the simulation'}>{status === 'running' ? 'Results arrive in a moment.' : `Revalues the book at the ${horizon}-day horizon on every path, with IVs that move with the simulated variance.`}</Empty>
      )}
    </Panel>
  );
}

function Gauge({ current, stressed }: { current: number; stressed: number | null }) {
  const W = 240;
  const R = 86;
  const cx = W / 2;
  const cy = 112;
  const ang = (u: number): number => Math.PI * (1 - Math.min(1.2, Math.max(0, u)) / 1.2);
  const pt = (u: number, r: number): [number, number] => [cx + r * Math.cos(ang(u)), cy - r * Math.sin(ang(u))];
  const arc = (a: number, b: number, color: string) => {
    const [x0, y0] = pt(a, R);
    const [x1, y1] = pt(b, R);
    return <path d={`M ${x0} ${y0} A ${R} ${R} 0 0 1 ${x1} ${y1}`} stroke={color} strokeWidth={9} fill="none" strokeLinecap="butt" opacity={0.85} />;
  };
  const needle = (u: number, color: string, w: number) => {
    const [x, y] = pt(u, R - 16);
    return <line x1={cx} y1={cy} x2={x} y2={y} stroke={color} strokeWidth={w} strokeLinecap="round" />;
  };
  return (
    <svg viewBox={`0 0 ${W} 128`} className="mx-auto block w-full max-w-[280px]" role="img" aria-label={`Margin utilisation ${pct(current, 0)}${stressed !== null ? `, ${pct(stressed, 0)} under the shock` : ''}`}>
      {arc(0, 0.5, 'var(--emerald)')}
      {arc(0.5, 0.8, 'var(--amber)')}
      {arc(0.8, 1.2, 'var(--crimson)')}
      {[0, 0.5, 0.8, 1].map((u) => {
        const [x, y] = pt(u, R + 17);
        return (
          <text key={u} x={x} y={y} dy="0.34em" textAnchor="middle" fontSize={10} className="num" fill="var(--ink-3)">
            {pct(u, 0)}
          </text>
        );
      })}
      {stressed !== null && needle(stressed, 'var(--crimson)', 2)}
      {needle(current, 'var(--ink)', 2.5)}
      <circle cx={cx} cy={cy} r={5} fill="var(--raise)" stroke="var(--line-2)" />
    </svg>
  );
}

function MarginPanel({ ctx, base, active }: { ctx: ValuationContext; base: Scenario; active: boolean }) {
  const legs = useStrategy((s) => s.legs);
  const account = useRisk((s) => s.account);
  const setAccount = useRisk((s) => s.setAccount);
  const m = useMemo(() => {
    const now = riskMargin(legs, ctx);
    if (!active) return { now, stressed: null as null | { req: number; equity: number } };
    const loss = scenarioPnl(legs, ctx, base);
    const after = riskMargin(legs, shockedContext(ctx, base));
    return { now, stressed: { req: after.requirement, equity: account + loss } };
  }, [legs, ctx, base, active, account]);
  const util = m.now.requirement / account;
  const sUtil = m.stressed ? m.stressed.req / Math.max(m.stressed.equity, 1) : null;
  return (
    <Panel title="Margin stress" meta="portfolio-margin style" className="h-full max-lg:min-h-[300px]" bodyClassName="flex flex-col gap-3 px-3.5 pb-3.5">
      <Gauge current={util} stressed={sUtil} />
      <div className="grid grid-cols-2 gap-x-4 gap-y-2">
        <Stat label="Requirement" value={money(m.now.requirement)} sub={`${pct(util, 1)} of account`} />
        <Stat label="Worst grid point" value={smoney(m.now.worstPnl)} tone="var(--crimson)" sub={describeScenario(m.now.worst)} />
        {m.stressed && (
          <>
            <Stat label="After shock" value={money(m.stressed.req)} tone={sUtil !== null && sUtil > 0.8 ? 'var(--crimson)' : undefined} sub={`${pct(sUtil ?? 0, 1)} of ${money(m.stressed.equity)} equity`} />
            <Stat label="Headroom" value={money(m.stressed.equity - m.stressed.req)} tone={m.stressed.equity - m.stressed.req < 0 ? 'var(--crimson)' : 'var(--emerald)'} />
          </>
        )}
      </div>
      <label className="flex items-center justify-between gap-3">
        <span className="label">Account equity</span>
        <select className="field w-auto" value={account} onChange={(e) => setAccount(Number(e.target.value))}>
          {[50_000, 100_000, 250_000, 500_000, 1_000_000, 5_000_000].map((a) => (
            <option key={a} value={a}>
              {money(a)}
            </option>
          ))}
        </select>
      </label>
    </Panel>
  );
}

export function StressWorkspace() {
  const snapshot = useMarket((s) => s.snapshot);
  const legs = useStrategy((s) => s.legs);
  const shocks = useRisk((s) => s.shocks);
  const base = useMemo(() => combineScenarios(activeShocks(shocks).map((s) => s.scenario)), [shocks]);
  // Revalue on a 1-second cadence rather than every tick: the matrix is the expensive part.
  const seq = snapshot ? Math.floor(snapshot.t / 60_000) : 0;
  const ctx = useMemo(() => (snapshot ? valuationContext(snapshot) : null), [seq, snapshot?.underlying, legs.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const pnl = useMemo(() => (ctx && legs.length && shocks.length ? scenarioPnl(legs, ctx, base) : null), [ctx, legs, base, shocks.length]);

  if (!legs.length || !ctx)
    return (
      <div className="ws grid grid-cols-1 gap-3">
        <ShockBar base={base} pnl={null} />
        <Panel title="Stress matrix" className="min-h-[360px]">
          <Empty title="Stress needs a position">
            <span className="flex flex-col items-center gap-3">
              Build one in Strategy, or load a template here and come back to shock it.
              <span className="flex gap-2">
                <button type="button" className="btn btn-primary" onClick={() => useStrategy.getState().applyTemplate('iron-condor')}>
                  Load an iron condor
                </button>
                <button type="button" className="btn" onClick={() => useUi.getState().setWorkspace('strategy')}>
                  Open Strategy
                </button>
              </span>
            </span>
          </Empty>
        </Panel>
      </div>
    );

  return (
    <div className="ws grid grid-cols-1 gap-3 lg:h-full lg:min-h-[calc(700px_+_var(--dock-clear))] lg:grid-cols-[minmax(0,1.5fr)_minmax(320px,1fr)] lg:grid-rows-[auto_minmax(0,1.1fr)_minmax(0,1fr)]">
      <ShockBar base={base} pnl={pnl} />
      <div className="min-h-0 lg:row-span-1">
        <MatrixPanel ctx={ctx} base={base} />
      </div>
      <div className="min-h-0 lg:row-span-2">
        <MarginPanel ctx={ctx} base={base} active={shocks.length > 0} />
      </div>
      <div className="min-h-0">
        <VarPanel />
      </div>
    </div>
  );
}


