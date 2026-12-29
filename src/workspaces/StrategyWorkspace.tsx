import { Save, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { nearestExpiry, usePosition } from '../app/derive';
import { tick } from '../audio/tactileSound';
import { Fader } from '../components/Fader';
import { Odometer } from '../components/Odometer';
import { Empty, Panel, Stat } from '../components/Panel';
import { Plot, type PlotMarker, type PlotSeries } from '../components/Plot';
import { Segmented, type SegOption } from '../components/Segmented';
import { dte as fmtDte, greek, niceTicks, num, pct, smoney, strike as fmtStrike, susd, vol, volPts } from '../design/format';
import { usePalette, type Palette } from '../design/palette';
import { breakevens, describeLeg, lognormalPdf, netPremium, payoffCurves, profitStats, TEMPLATES, type Leg } from '../quant/portfolio';
import { surfacePoint, surfaceSpotDensity } from '../quant/svi';
import { MS_PER_YEAR, type OptionQuote } from '../quant/types';
import { Terrain, symmetricRange } from '../scene/Terrain';
import type { AxisTick } from '../scene/FieldDecor';
import { useMarket } from '../store/market';
import { useStrategy, type PayoffView } from '../store/strategy';
import { valuationContext } from '../store/valuation';

const priceDp = (p: number): number => (p >= 1000 ? 0 : p >= 100 ? 1 : 2);

const VIEWS: SegOption<PayoffView>[] = [
  { value: 'pnl', label: 'P&L' },
  { value: 'delta', label: 'Δ', title: 'Delta (shares)' },
  { value: 'gamma', label: 'Γ', title: 'Gamma (Δ per point)' },
  { value: 'vega', label: 'Vega', title: '$ per vol point' },
  { value: 'thetaDay', label: 'Θ', title: '$ per day' },
  { value: 'vanna', label: 'Vanna', title: 'Δ per vol point' },
  { value: 'charm', label: 'Charm', title: 'Δ per day' },
  { value: 'volga', label: 'Volga', title: 'Vega per vol point' },
];

function greekColor(v: PayoffView, p: Palette): string {
  if (v === 'delta') return p.cyan;
  if (v === 'gamma') return p.emerald;
  if (v === 'vega' || v === 'thetaDay') return p.amber;
  return p.violet;
}

// ─────────────────────────── Chain ───────────────────────────

function ChainPanel() {
  const snapshot = useMarket((s) => s.snapshot);
  const legs = useStrategy((s) => s.legs);
  const addLeg = useStrategy((s) => s.addLeg);
  const [pick, setPick] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const expiries = useMemo(() => snapshot?.expiries.filter((e) => e.T > 0) ?? [], [snapshot]);
  const e = expiries.find((x) => x.id === pick) ?? (snapshot ? nearestExpiry(snapshot, 30) : null);
  const rows = useMemo(() => {
    if (!e) return [];
    const map = new Map<string, OptionQuote>();
    for (const q of e.quotes) map.set(`${q.strike}${q.right}`, q);
    return e.strikes.map((K) => ({ K, c: map.get(`${K}C`), p: map.get(`${K}P`) }));
  }, [e]);
  const atmK = e ? e.strikes.reduce((a, b) => (Math.abs(b - e.forward) < Math.abs(a - e.forward) ? b : a), e.strikes[0]) : 0;
  const held = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of legs) m.set(`${l.expiryId}:${l.strike}${l.right}`, l.qty);
    return m;
  }, [legs]);

  useEffect(() => {
    const box = scroller.current;
    const row = box?.querySelector<HTMLElement>('[data-atm="true"]');
    if (box && row) box.scrollTop = row.offsetTop - box.clientHeight / 2 + row.offsetHeight;
  }, [e?.id]);

  if (!snapshot || !e)
    return (
      <Panel title="Chain">
        <Empty title="Waiting for the chain" />
      </Panel>
    );

  const trade = (q: OptionQuote | undefined, qty: number): void => {
    if (!q) return;
    tick('press');
    addLeg(e.id, q.strike, q.right, qty);
  };
  const cell = (q: OptionQuote | undefined, side: 'bid' | 'ask'): React.ReactNode => {
    if (!q) return <td />;
    const px = side === 'bid' ? q.bid : q.ask;
    const verb = side === 'bid' ? 'Sell' : 'Buy';
    return (
      <td className="p-0">
        <button type="button" data-side={side} className="chain-cell" aria-label={`${verb} 1 ${e.label} ${fmtStrike(q.strike)} ${q.right === 'C' ? 'call' : 'put'} at ${num(px, priceDp(px))}`} onClick={() => trade(q, side === 'bid' ? -1 : 1)}>
          {num(px, priceDp(px))}
        </button>
      </td>
    );
  };
  const heldMark = (K: number, right: 'C' | 'P'): React.ReactNode => {
    const q = held.get(`${e.id}:${K}${right}`);
    if (!q) return null;
    return (
      <span className="num ml-1 rounded-[3px] px-1 text-[11px]" style={{ background: q > 0 ? 'color-mix(in srgb, var(--emerald) 22%, transparent)' : 'color-mix(in srgb, var(--crimson) 22%, transparent)' }}>
        {q > 0 ? `+${q}` : `−${-q}`}
      </span>
    );
  };

  return (
    <Panel title="Chain" meta={`F ${fmtStrike(Math.round(e.forward * 100) / 100)}, ATM ${vol(e.atmIv, 1)}`} bodyClassName="flex min-h-0 flex-col" className="max-lg:min-h-[420px]">
      <div className="no-scrollbar overflow-x-auto px-3 pb-2">
        <Segmented size="sm" label="Expiry" value={e.id} options={expiries.map((x) => ({ value: x.id, label: x.label, title: `${fmtDte(x.dte)} to expiry` }))} onChange={setPick} />
      </div>
      <div ref={scroller} className="relative min-h-0 flex-1 overflow-auto max-lg:max-h-[480px]">
        <table className="dense-table chain-table w-full min-w-[420px]">
          <thead className="sticky top-0 z-10 bg-panel">
            <tr>
              <th scope="col">Δ</th>
              <th scope="col">IV</th>
              <th scope="col" className="text-right">Bid</th>
              <th scope="col" className="text-right">Ask</th>
              <th scope="col" className="text-center">Strike</th>
              <th scope="col" className="text-right">Bid</th>
              <th scope="col" className="text-right">Ask</th>
              <th scope="col">IV</th>
              <th scope="col">Δ</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ K, c, p }) => {
              const atm = K === atmK;
              const callItm = K < e.forward;
              return (
                <tr key={K} data-atm={atm} style={atm ? { boxShadow: 'inset 2px 0 0 var(--cyan)' } : undefined}>
                  <td className={`num ${callItm ? 'bg-raise' : ''}`}>{c ? num(c.delta, 2) : ''}</td>
                  <td className={`num ${callItm ? 'bg-raise' : ''}`}>{c ? vol(c.iv, 1) : ''}</td>
                  {cell(c, 'bid')}
                  {cell(c, 'ask')}
                  <td className="num text-center whitespace-nowrap text-ink" style={atm ? { color: 'var(--cyan)' } : undefined}>
                    {heldMark(K, 'C')}
                    <span className="px-1">{fmtStrike(K)}</span>
                    {heldMark(K, 'P')}
                  </td>
                  {cell(p, 'bid')}
                  {cell(p, 'ask')}
                  <td className={`num ${!callItm ? 'bg-raise' : ''}`}>{p ? vol(p.iv, 1) : ''}</td>
                  <td className={`num ${!callItm ? 'bg-raise' : ''}`}>{p ? num(p.delta, 2) : ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="border-t border-line px-3 py-2 text-[12px] text-ink-3">Click a bid to sell one contract, an ask to buy one. Calls left, puts right; shaded cells are in the money.</p>
    </Panel>
  );
}

// ─────────────────────────── Book ───────────────────────────

function BookPanel() {
  const snapshot = useMarket((s) => s.snapshot);
  const legs = useStrategy((s) => s.legs);
  const portfolios = useStrategy((s) => s.portfolios);
  const st = useStrategy.getState();
  const [name, setName] = useState('');
  const marks = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of snapshot?.expiries ?? []) for (const q of e.quotes) m.set(`${q.expiryId}:${q.strike}${q.right}`, q.mark);
    return m;
  }, [snapshot]);
  const premium = netPremium(legs);
  return (
    <Panel
      title="Position"
      meta={legs.length ? `${legs.length} legs, ${premium >= 0 ? 'debit' : 'credit'} ${smoney(Math.abs(premium))}` : undefined}
      actions={
        legs.length > 0 && (
          <button type="button" className="btn btn-ghost" onClick={() => st.clear()}>
            <Trash2 size={14} /> Clear
          </button>
        )
      }
      bodyClassName="flex min-h-0 flex-col gap-3 overflow-y-auto px-3 pb-3"
    >
      {legs.length === 0 ? (
        <p className="rounded-[8px] border border-dashed border-line-2 px-3 py-4 text-center text-[13px] text-ink-3">No legs yet. Trade from the chain or start from a template below.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {legs.map((l: Leg) => {
            const mark = marks.get(`${l.expiryId}:${l.strike}${l.right}`) ?? l.entryPrice;
            const pnl = (mark - l.entryPrice) * l.qty * l.multiplier;
            return (
              <li key={l.id} className="flex items-center gap-2 rounded-[8px] bg-raise px-2 py-1.5">
                <div className="flex items-center rounded-[6px] border border-line-2">
                  <button type="button" className="flex h-7 w-7 items-center justify-center text-ink-2 hover:text-ink" aria-label={`Decrease ${describeLeg(l)}`} onClick={() => st.setQty(l.id, l.qty - 1)}>
                    −
                  </button>
                  <span className="num w-8 text-center text-[13px]" style={{ color: l.qty > 0 ? 'var(--emerald)' : 'var(--crimson)' }}>
                    {l.qty > 0 ? `+${l.qty}` : `−${-l.qty}`}
                  </span>
                  <button type="button" className="flex h-7 w-7 items-center justify-center text-ink-2 hover:text-ink" aria-label={`Increase ${describeLeg(l)}`} onClick={() => st.setQty(l.id, l.qty + 1)}>
                    +
                  </button>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="num truncate text-[13px] text-ink">
                    {l.expiryLabel} {fmtStrike(l.strike)}
                    {l.right}
                  </div>
                  <div className="num text-[11px] text-ink-3">
                    in {num(l.entryPrice, priceDp(l.entryPrice))} now {num(mark, priceDp(mark))}
                  </div>
                </div>
                <span className="num text-[13px]" style={{ color: pnl >= 0 ? 'var(--emerald)' : 'var(--crimson)' }}>
                  {smoney(pnl)}
                </span>
                <button type="button" className="btn btn-ghost icon-btn h-7 w-7" aria-label={`Remove ${describeLeg(l)}`} onClick={() => st.removeLeg(l.id)}>
                  <X size={14} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div>
        <div className="label mb-1.5">Templates</div>
        <div className="grid grid-cols-2 gap-1.5">
          {TEMPLATES.map((t) => (
            <button key={t.id} type="button" className="btn justify-start text-left" title={t.blurb} onClick={() => st.applyTemplate(t.id)}>
              {t.name}
            </button>
          ))}
        </div>
      </div>
      <div>
        <div className="label mb-1.5">Saved positions</div>
        <form
          className="flex gap-1.5"
          onSubmit={(ev) => {
            ev.preventDefault();
            if (!name.trim() || !legs.length) return;
            void st.savePortfolio(name.trim()).then(() => setName(''));
          }}
        >
          <input className="field min-w-0 flex-1" placeholder="Name this position" aria-label="Position name" value={name} onChange={(ev) => setName(ev.target.value)} maxLength={60} />
          <button type="submit" className="btn" disabled={!legs.length || !name.trim()}>
            <Save size={14} /> Save
          </button>
        </form>
        {portfolios.length > 0 && (
          <ul className="mt-1.5 flex flex-col">
            {portfolios.map((pf) => (
              <li key={pf.id} className="flex items-center gap-2 border-b border-line py-1 last:border-b-0">
                <button type="button" className="min-w-0 flex-1 truncate py-1.5 text-left text-[13px] text-ink-2 hover:text-ink" onClick={() => st.loadPortfolio(pf.id)} title="Load into the book">
                  {pf.name}
                  <span className="ml-2 text-[12px] text-ink-3">
                    {pf.underlying}, {pf.legs.length} legs
                  </span>
                </button>
                <button type="button" className="btn btn-ghost icon-btn h-7 w-7" aria-label={`Delete ${pf.name}`} onClick={() => void st.deletePortfolio(pf.id)}>
                  <Trash2 size={13} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}

// ─────────────────────────── Payoff ───────────────────────────

function usePayoff() {
  const snapshot = useMarket((s) => s.snapshot);
  const surface = useMarket((s) => s.surface);
  const legs = useStrategy((s) => s.legs);
  const daysForward = useStrategy((s) => s.daysForward);
  const ivShift = useStrategy((s) => s.ivShift);
  const range = useRef<{ lo: number; hi: number; key: string } | null>(null);
  return useMemo(() => {
    if (!snapshot || !legs.length) return null;
    const ctx = valuationContext(snapshot);
    const S = snapshot.spot;
    const first = legs.reduce((a, b) => (a.expiryMs <= b.expiryMs ? a : b));
    const Th = Math.max((first.expiryMs - snapshot.t) / MS_PER_YEAR, 1 / (365 * 24));
    // Horizon distribution from the fitted smile (skew-consistent); ATM log-normal only without a fit.
    const slices = surface?.slices ?? [];
    const atmW = slices.length ? surfacePoint(slices, 0, Th).w : 0;
    const ivH = atmW > 0 ? Math.sqrt(atmW / Th) : Math.max(ctx.ivOf(first), 0.02);
    const sd = Math.max(ivH * Math.sqrt(Th), 0.025);
    const key = legs.map((l) => `${l.id}${l.qty}`).join(',');
    const want: [number, number] = [S * Math.exp(-3.2 * sd), S * Math.exp(3.2 * sd)];
    let r = range.current;
    const width = r ? r.hi - r.lo : 0;
    if (!r || r.key !== key || S < r.lo + 0.3 * width || S > r.hi - 0.3 * width || Math.abs(Math.log(r.hi / r.lo / (want[1] / want[0]))) > 0.3) {
      r = { lo: want[0], hi: want[1], key };
      range.current = r;
    }
    const curves = payoffCurves(legs, ctx, { lo: r.lo, hi: r.hi, points: 161, daysForward, ivShift });
    const F = S * Math.exp((snapshot.r - snapshot.q) * Th);
    const stats = profitStats(curves.spots, curves.expiry, slices.length ? surfaceSpotDensity(slices, F, Th) : lognormalPdf(F, ivH * ivH * Th));
    const m1 = ivH * Math.sqrt(Th);
    return {
      ctx,
      curves,
      stats,
      bes: breakevens(curves.spots, curves.expiry),
      lo: r.lo,
      hi: r.hi,
      spot: S,
      horizonDays: Th * 365,
      horizonLabel: first.expiryLabel,
      s1: [S * Math.exp(-m1), S * Math.exp(m1)] as [number, number],
      s2: [S * Math.exp(-2 * m1), S * Math.exp(2 * m1)] as [number, number],
    };
  }, [snapshot, surface, legs, daysForward, ivShift]);
}

type PayoffData = NonNullable<ReturnType<typeof usePayoff>>;

function Payoff3D({ data }: { data: PayoffData }) {
  const legs = useStrategy((s) => s.legs);
  const ivShift = useStrategy((s) => s.ivShift);
  const daysForward = useStrategy((s) => s.daysForward);
  const nx = 64;
  const nt = 22;
  const H = data.horizonDays;
  const values = useMemo(() => {
    const out = new Float32Array(nx * nt);
    for (let j = 0; j < nt; j++) {
      const c = payoffCurves(legs, data.ctx, { lo: data.lo, hi: data.hi, points: nx, daysForward: (H * j) / (nt - 1), ivShift });
      for (let i = 0; i < nx; i++) out[j * nx + i] = c.tplus[i];
    }
    return out;
  }, [legs, data.ctx, data.lo, data.hi, H, ivShift]);
  const s = symmetricRange(values, 1);
  const xTicks: AxisTick[] = niceTicks(data.lo, data.hi, 5).map((K) => ({ at: (K - data.lo) / (data.hi - data.lo), label: fmtStrike(K) }));
  const zTicks: AxisTick[] = [0, 0.5, 1].map((f) => ({ at: f, label: f === 0 ? 'Today' : f === 1 ? data.horizonLabel : `T+${Math.round(H * f)}d` }));
  return (
    <Terrain
      label="Position P&L over spot and time to the first expiry"
      nx={nx}
      nt={nt}
      values={values}
      mode="diverging"
      lo={-s}
      hi={s}
      xTicks={xTicks}
      zTicks={zTicks}
      yFormat={susd}
      xTitle="Spot"
      zTitle="Time"
      yTitle="P&L"
      markU={(data.spot - data.lo) / (data.hi - data.lo)}
      focusV={H > 0 ? Math.min(1, daysForward / H) : null}
    />
  );
}

function PayoffPanel() {
  const view = useStrategy((s) => s.view);
  const setView = useStrategy((s) => s.setView);
  const daysForward = useStrategy((s) => s.daysForward);
  const p = usePalette();
  const data = usePayoff();
  const [mode, setMode] = useState<'2d' | '3d'>('2d');

  const plot = useMemo(() => {
    if (!data) return null;
    const { curves } = data;
    const markers: PlotMarker[] = [{ x: data.spot, color: p.cyan, label: 'Spot' }];
    for (const b of data.bes) markers.push({ x: b, color: p.ink3, label: fmtStrike(Math.round(b)), dash: true });
    let series: PlotSeries[];
    if (view === 'pnl') {
      series = [
        { id: 'exp', label: `At ${data.horizonLabel}`, x: curves.spots, y: curves.expiry, color: p.ink2, width: 1.25, dash: '5 4' },
        { id: 'now', label: daysForward > 0 ? `T+${num(daysForward, daysForward % 1 ? 1 : 0)}d` : 'Today', x: curves.spots, y: curves.tplus, color: p.emerald, negColor: p.crimson, fill: true, width: 2 },
      ];
    } else {
      const c = greekColor(view, p);
      series = [{ id: view, label: VIEWS.find((v) => v.value === view)?.title ?? view, x: curves.spots, y: curves.greeks[view], color: c, negColor: view === 'gamma' ? p.crimson : undefined, fill: true, width: 1.75 }];
    }
    return { series, markers };
  }, [data, view, daysForward, p]);

  return (
    <Panel
      title="Payoff"
      meta={data ? `to ${data.horizonLabel}, ${fmtDte(data.horizonDays)}` : undefined}
      actions={
        <>
          <Segmented size="sm" label="Curve" value={view} options={VIEWS} onChange={setView} className="max-sm:hidden" />
          <Segmented
            size="sm"
            label="Dimensions"
            value={mode}
            options={[
              { value: '2d', label: '2D' },
              { value: '3d', label: '3D' },
            ]}
            onChange={setMode}
          />
        </>
      }
      className="max-lg:min-h-[360px]"
      bodyClassName="relative px-1 pb-2"
    >
      {!data || !plot ? (
        <Empty title="Build a position to see its payoff">Trade from the chain or apply a template; expiry and today curves, break-evens and Greek profiles appear here.</Empty>
      ) : mode === '3d' ? (
        <div className="absolute inset-0">
          <Payoff3D data={data} />
        </div>
      ) : (
        <Plot
          ariaLabel={view === 'pnl' ? 'Profit and loss by spot, at expiry and at the chosen horizon' : `${view} by spot`}
          series={plot.series}
          markers={plot.markers}
          bands={[
            { x0: data.s2[0], x1: data.s2[1], color: p.cyan, opacity: 0.035 },
            { x0: data.s1[0], x1: data.s1[1], color: p.cyan, opacity: 0.06 },
          ]}
          xDomain={[data.lo, data.hi]}
          zero
          xFormat={fmtStrike}
          yFormat={view === 'pnl' || view === 'vega' || view === 'thetaDay' || view === 'volga' ? susd : greek}
        />
      )}
    </Panel>
  );
}

// ─────────────────────────── Analytics ───────────────────────────

function AnalyticsPanel() {
  const daysForward = useStrategy((s) => s.daysForward);
  const ivShift = useStrategy((s) => s.ivShift);
  const legs = useStrategy((s) => s.legs);
  const st = useStrategy.getState();
  const data = usePayoff();
  const { greeks } = usePosition();
  const H = data ? Math.max(1, Math.ceil(data.horizonDays)) : 30;
  const premium = netPremium(legs);
  const s = data?.stats;
  const gr = greeks ?? { delta: 0, gamma: 0, vega: 0, thetaDay: 0, vanna: 0, charm: 0, volga: 0, value: 0, pnl: 0, rho: 0 };
  const odo: [string, number, (v: number) => string, string][] = [
    ['Δ shares', gr.delta, (v) => num(v, 1), 'var(--cyan)'],
    ['Γ per pt', gr.gamma, greek, gr.gamma >= 0 ? 'var(--emerald)' : 'var(--crimson)'],
    ['Vega $/vp', gr.vega, (v) => smoney(v, 0), 'var(--amber)'],
    ['Θ $/day', gr.thetaDay, (v) => smoney(v, 0), 'var(--amber)'],
    ['Vanna', gr.vanna, greek, 'var(--violet)'],
    ['Charm', gr.charm, greek, 'var(--violet)'],
    ['Volga', gr.volga, (v) => smoney(v, 0), 'var(--violet)'],
  ];
  return (
    <Panel title="Scenario" meta={legs.length ? undefined : 'No position'} bodyClassName="flex flex-col gap-4 overflow-y-auto px-3.5 pb-3.5">
      <div className="grid gap-4 sm:grid-cols-2">
        <Fader label="Days forward" value={Math.min(daysForward, H)} min={0} max={H} step={1} fineStep={0.1} defaultValue={0} tone="violet" format={(v) => `T+${num(v, Number.isInteger(v) ? 0 : 1)}d`} onChange={st.setDaysForward} />
        <Fader label="IV shift" value={ivShift} min={-0.3} max={0.5} step={0.01} fineStep={0.001} defaultValue={0} tone="amber" format={(v) => volPts(v, 1)} onChange={st.setIvShift} />
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <Stat label={premium >= 0 ? 'Net debit' : 'Net credit'} value={legs.length ? smoney(Math.abs(premium)) : '—'} />
        <Stat label="Max profit" value={s ? (s.unboundedProfit ? 'Unbounded' : smoney(s.maxProfit)) : '—'} tone="var(--emerald)" />
        <Stat label="Max loss" value={s ? (s.unboundedLoss ? 'Unbounded' : smoney(s.maxLoss)) : '—'} tone="var(--crimson)" />
        <Stat label="Break-evens" value={data && data.bes.length ? data.bes.map((b) => fmtStrike(Math.round(b))).join(', ') : '—'} />
        <Stat label="Prob. of profit" value={s ? pct(s.pop, 1) : '—'} sub="risk-neutral" />
        <Stat label="Expected P&L" value={s ? smoney(s.expectedValue) : '—'} tone={s && s.expectedValue < 0 ? 'var(--crimson)' : undefined} />
        <Stat label="Position value" value={greeks ? smoney(greeks.value) : '—'} />
        <Stat label="Open P&L" value={greeks ? smoney(greeks.pnl) : '—'} tone={greeks ? (greeks.pnl >= 0 ? 'var(--emerald)' : 'var(--crimson)') : undefined} />
      </div>
      <div className="grid grid-cols-2 gap-3 border-t border-line pt-3 sm:grid-cols-4 xl:grid-cols-7">
        {odo.map(([label, v, f, c]) => (
          <div key={label} className="min-w-0">
            <div className="label truncate">{label}</div>
            <Odometer value={v} format={f} className="text-[15px]" style={{ color: c }} />
          </div>
        ))}
      </div>
    </Panel>
  );
}

export function StrategyWorkspace() {
  return (
    <div className="ws grid grid-cols-1 gap-3 lg:h-full lg:min-h-[calc(680px_+_var(--dock-clear))] lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1.25fr)_minmax(0,1fr)] xl:grid-cols-[minmax(460px,520px)_minmax(0,1fr)]">
      <ChainPanel />
      <PayoffPanel />
      <BookPanel />
      <AnalyticsPanel />
    </div>
  );
}
