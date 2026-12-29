import { RotateCcw } from 'lucide-react';
import { Suspense, lazy, useMemo } from 'react';
import { atmIvAt, nearestExpiry, skew25 } from '../app/derive';
import { Empty, Panel } from '../components/Panel';
import { Plot } from '../components/Plot';
import { RotaryDial, type Tone } from '../components/RotaryDial';
import { Segmented, Toggle } from '../components/Segmented';
import { dte as fmtDte, num, signed, spct, strike as fmtStrike, vol, volPts } from '../design/format';
import { usePalette } from '../design/palette';
import { sviW, type SurfaceShock } from '../quant/svi';
import { SURFACE_LAYERS, type SurfaceLayer } from '../quant/surfaceMesh';
import type { FittedSurface, MarketSnapshot } from '../quant/types';
import { formatLayerValue, layerUnit } from '../scene/layers';
import { useMarket } from '../store/market';
import { useUi } from '../store/ui';

const VolSurface = lazy(() => import('../scene/VolSurface').then((m) => ({ default: m.VolSurface })));

const LAYER_SHORT: Record<SurfaceLayer, string> = { market: 'Market', svi: 'SVI', localvol: 'Local vol', density: 'Density', gamma: 'Gamma', vanna: 'Vanna' };
const LAYER_OPTIONS = SURFACE_LAYERS.map((l) => ({ value: l.id, label: LAYER_SHORT[l.id], title: l.name }));

interface DialSpec {
  key: keyof SurfaceShock;
  label: string;
  min: number;
  max: number;
  step: number;
  fine: number;
  tone: Tone;
  format: (v: number) => string;
}

const DIALS: DialSpec[] = [
  { key: 'spotPct', label: 'Spot', min: -0.25, max: 0.25, step: 0.005, fine: 0.0005, tone: 'cyan', format: (v) => spct(v, 1) },
  { key: 'ivShift', label: 'Parallel IV', min: -0.2, max: 0.4, step: 0.005, fine: 0.0005, tone: 'amber', format: (v) => volPts(v, 1) },
  { key: 'skewTilt', label: 'Skew tilt ρ', min: -0.9, max: 0.9, step: 0.02, fine: 0.002, tone: 'amber', format: (v) => signed(v, 2) },
  { key: 'curvature', label: 'Vol of vol', min: -0.8, max: 3, step: 0.05, fine: 0.005, tone: 'violet', format: (v) => `×${num(1 + v, 2)}` },
  { key: 'timeWarpDays', label: 'Time warp', min: 0, max: 60, step: 1, fine: 0.25, tone: 'violet', format: (v) => `+${num(v, Number.isInteger(v) ? 0 : 2)}d` },
];

function isShocked(s: SurfaceShock): boolean {
  return s.spotPct !== 0 || s.ivShift !== 0 || s.skewTilt !== 0 || s.curvature !== 0 || s.timeWarpDays !== 0;
}

function useSliceId(): string | null {
  const hover = useUi((s) => s.hover);
  const focus = useUi((s) => s.focusExpiry);
  const snapshot = useMarket((s) => s.snapshot);
  if (hover) return hover.expiryId;
  if (focus && snapshot?.expiries.some((e) => e.id === focus)) return focus;
  return snapshot ? (nearestExpiry(snapshot, 30)?.id ?? null) : null;
}

function Cell({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="shrink-0">
      <div className="label whitespace-nowrap" style={tone ? { color: tone } : undefined}>
        {label}
      </div>
      <div className="num text-[14px] leading-6 whitespace-nowrap" style={tone ? { color: tone } : undefined}>
        {value}
      </div>
    </div>
  );
}

/** Pointer readout: the contract under the crosshair, or a hint while idle. Never changes the strip's height. */
function HoverReadout() {
  const hover = useUi((s) => s.hover);
  const layer = useMarket((s) => s.layer);
  if (!hover)
    return (
      <p className="flex min-h-11 min-w-0 grow basis-[220px] items-center text-[12px] leading-4 text-ink-3">
        Point at the surface, or focus it and use the arrow keys, to read a contract. Click, tap or Enter pins its expiry.
      </p>
    );
  const unit = layerUnit(layer);
  const derived = layer !== 'market' && layer !== 'svi';
  return (
    <div className="flex min-h-11 min-w-0 grow basis-[220px] items-end gap-x-4 overflow-hidden">
      <Cell label="Strike" value={fmtStrike(hover.strike)} tone="var(--cyan)" />
      <Cell label={`Expiry ${fmtDte(hover.T * 365)}`} value={hover.expiryLabel} />
      <Cell label={hover.arb ? 'SVI IV, arbitrage' : 'SVI IV'} value={vol(hover.iv, 2)} tone={hover.arb ? 'var(--crimson)' : 'var(--amber)'} />
      {derived && <Cell label={LAYER_SHORT[layer]} value={formatLayerValue(hover.value, unit)} />}
    </div>
  );
}

function SurfaceStats() {
  const snapshot = useMarket((s) => s.snapshot);
  const surface = useMarket((s) => s.surface);
  const mesh = useMarket((s) => s.mesh);
  if (!snapshot) return null;
  const iv30 = atmIvAt(snapshot, 30);
  const e30 = nearestExpiry(snapshot, 30);
  const sk = e30 ? skew25(e30) : null;
  const arb = mesh?.arbCount ?? 0;
  const cal = surface?.calendarViolations.length ?? 0;
  // Arbitrage counts also show on the surface and in the calibration table, so they yield first on narrow stages.
  const rows: [string, string, string | undefined, boolean][] = [
    ['ATM 30d', vol(iv30, 2), 'var(--amber)', false],
    ['25Δ RR', sk ? volPts(sk.rr, 2) : '—', undefined, false],
    ['25Δ fly', sk ? volPts(sk.bf, 2) : '—', undefined, false],
    ['VRP', volPts(iv30 - snapshot.realizedVol, 1), undefined, false],
    ['Arb points', String(arb), arb ? 'var(--crimson)' : undefined, true],
    ['Calendar', cal ? `${cal} breaks` : 'Clean', cal ? 'var(--crimson)' : undefined, true],
  ];
  return (
    <dl className="flex shrink-0 items-end gap-x-4">
      {rows.map(([k, v, c, wide]) => (
        <div key={k} className={wide ? 'max-xl:hidden' : undefined}>
          <dt className="label whitespace-nowrap">{k}</dt>
          <dd className="num text-[14px] leading-6 whitespace-nowrap" style={c ? { color: c } : undefined}>
            {v}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Stage() {
  const layer = useMarket((s) => s.layer);
  const shock = useMarket((s) => s.shock);
  const showArb = useUi((s) => s.showArb);
  const showPoints = useUi((s) => s.showPoints);
  const shocked = isShocked(shock);
  return (
    <section aria-label="Volatility surface" className="slab flex min-h-[440px] flex-col overflow-hidden max-lg:h-[68svh] lg:min-h-0">
      <div className="flex flex-wrap items-center gap-2 px-3 pt-3">
        <div className="no-scrollbar max-w-full overflow-x-auto">
          <Segmented size="sm" label="Surface layer" value={layer} options={LAYER_OPTIONS} onChange={(l) => useMarket.getState().setLayer(l)} />
        </div>
        {shocked && (
          <button type="button" className="chip" style={{ color: 'var(--amber)' }} onClick={() => useMarket.getState().resetShock()}>
            Dials active: reset
          </button>
        )}
        <div className="ml-auto flex items-center gap-0.5">
          <Toggle label="Arbitrage" checked={showArb} onChange={(v) => useUi.getState().setShowArb(v)} tone="crimson" />
          <Toggle label="Quotes" checked={showPoints} onChange={(v) => useUi.getState().setShowPoints(v)} tone="cyan" />
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-0">
          <Suspense fallback={<div className="flex h-full items-center justify-center text-[13px] text-ink-3">Loading the 3D surface</div>}>
            <VolSurface />
          </Suspense>
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2 border-t border-line px-3.5 py-2">
        <HoverReadout />
        <SurfaceStats />
      </div>
    </section>
  );
}

function smileData(snapshot: MarketSnapshot, surface: FittedSurface | null, id: string) {
  const e = snapshot.expiries.find((x) => x.id === id);
  if (!e || e.T <= 0) return null;
  const sd = Math.max(e.atmIv, 0.05) * Math.sqrt(e.T);
  const lo = e.forward * Math.exp(-2.6 * sd);
  const hi = e.forward * Math.exp(2.2 * sd);
  const quotes = e.quotes.filter((q) => q.iv > 0 && q.strike >= lo && q.strike <= hi && (q.right === 'C' ? q.strike >= e.forward : q.strike < e.forward)).sort((a, b) => a.strike - b.strike);
  const sl = surface?.slices.find((s) => s.id === id);
  const fx: number[] = [];
  const fy: number[] = [];
  if (sl) {
    for (let i = 0; i <= 120; i++) {
      const K = lo + ((hi - lo) * i) / 120;
      fx.push(K);
      fy.push(Math.sqrt(Math.max(sviW(sl.params, Math.log(K / sl.forward)), 0) / sl.T));
    }
  }
  return { e, lo, hi, qx: quotes.map((q) => q.strike), qy: quotes.map((q) => q.iv), fx, fy };
}

function SmilePanel() {
  const id = useSliceId();
  const snapshot = useMarket((s) => s.snapshot);
  const surface = useMarket((s) => s.surface);
  const hover = useUi((s) => s.hover);
  const p = usePalette();
  const data = useMemo(() => (snapshot && id ? smileData(snapshot, surface, id) : null), [snapshot, surface, id]);
  if (!data || !snapshot)
    return (
      <Panel title="Smile" className="min-h-[220px]">
        <Empty title="Waiting for the chain" />
      </Panel>
    );
  const markers = [{ x: data.e.forward, color: p.cyan, label: 'Fwd', dash: true }];
  if (hover?.expiryId === data.e.id) markers.push({ x: hover.strike, color: p.ink2, label: fmtStrike(hover.strike), dash: false });
  return (
    <Panel title="Smile" meta={`${data.e.label}, ${fmtDte(data.e.dte)}`} className="min-h-[220px]" bodyClassName="px-1 pb-2">
      <Plot
        ariaLabel={`Implied volatility smile for ${data.e.label}: market quotes and SVI fit`}
        series={[
          { id: 'fit', label: 'SVI', x: data.fx, y: data.fy, color: p.amber, width: 1.75 },
          { id: 'mkt', label: 'Market', x: data.qx, y: data.qy, color: p.cyan, width: 0, dots: true },
        ]}
        markers={markers}
        xDomain={[data.lo, data.hi]}
        xFormat={fmtStrike}
        yFormat={(v) => vol(v, 0)}
      />
    </Panel>
  );
}

function TermPanel() {
  const snapshot = useMarket((s) => s.snapshot);
  const surface = useMarket((s) => s.surface);
  const id = useSliceId();
  const p = usePalette();
  const data = useMemo(() => {
    if (!snapshot) return null;
    const ex = snapshot.expiries.filter((e) => e.T > 0 && e.atmIv > 0).sort((a, b) => a.T - b.T);
    const sl = [...(surface?.slices ?? [])].sort((a, b) => a.T - b.T);
    return {
      mx: ex.map((e) => Math.sqrt(Math.max(e.dte, 0))),
      my: ex.map((e) => e.atmIv),
      fx: sl.map((s) => Math.sqrt(s.T * 365)),
      fy: sl.map((s) => Math.sqrt(Math.max(sviW(s.params, 0), 0) / s.T)),
      focus: ex.find((e) => e.id === id) ?? null,
    };
  }, [snapshot, surface, id]);
  if (!data) return null;
  const cal = surface?.calendarViolations.length ?? 0;
  return (
    <Panel title="ATM term structure" meta={cal ? `${cal} calendar breaks` : '√T axis'} className="min-h-[190px]" bodyClassName="px-1 pb-2">
      <Plot
        ariaLabel="At-the-money implied volatility by expiry"
        series={[
          { id: 'fit', label: 'SVI ATM', x: data.fx, y: data.fy, color: p.amber, width: 1.5 },
          { id: 'mkt', label: 'Market ATM', x: data.mx, y: data.my, color: p.cyan, width: 0, dots: true },
        ]}
        markers={data.focus ? [{ x: Math.sqrt(Math.max(data.focus.dte, 0)), color: p.ink2, label: data.focus.label }] : []}
        xFormat={(v) => `${Math.round(v * v)}d`}
        yFormat={(v) => vol(v, 0)}
      />
    </Panel>
  );
}

function FitPanel() {
  const surface = useMarket((s) => s.surface);
  const focus = useUi((s) => s.focusExpiry);
  const setFocus = useUi((s) => s.setFocusExpiry);
  if (!surface) return null;
  return (
    <Panel title="SVI calibration" meta={`${surface.slices.length} slices, ${num(surface.fitMs, 1)} ms`} className="min-h-[200px]" bodyClassName="overflow-auto">
      <table className="dense-table w-full">
        <thead>
          <tr>
            <th scope="col">Expiry</th>
            <th scope="col">DTE</th>
            <th scope="col">ATM</th>
            <th scope="col">RMSE vp</th>
            <th scope="col">Fly arb</th>
          </tr>
        </thead>
        <tbody>
          {surface.diagnostics.map((d) => {
            const atm = Math.sqrt(Math.max(sviW(d.params, 0), 0) / d.T);
            const active = d.id === focus;
            return (
              <tr key={d.id} className={active ? 'bg-raise' : undefined}>
                <td>
                  <button type="button" className="text-left hover:text-ink" style={active ? { color: 'var(--amber)' } : undefined} aria-pressed={active} onClick={() => setFocus(active ? null : d.id)}>
                    {d.label}
                  </button>
                </td>
                <td className="num">{fmtDte(d.dte)}</td>
                <td className="num">{vol(atm, 1)}</td>
                <td className="num">{num(d.rmseVol * 100, 2)}</td>
                <td className="num" style={{ color: d.butterflyFree ? 'var(--emerald)' : 'var(--crimson)' }}>
                  {d.butterflyFree ? 'Clean' : `${d.butterflyK.length} pts`}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Panel>
  );
}

function Deck() {
  const shock = useMarket((s) => s.shock);
  const setShock = useMarket((s) => s.setShock);
  const resetShock = useMarket((s) => s.resetShock);
  const shocked = isShocked(shock);
  return (
    <section aria-label="Surface dials" className="slab flex flex-wrap items-center gap-x-1 gap-y-3 px-3 py-3 max-sm:justify-center">
      <div className="mr-3 flex w-full flex-col items-start gap-2 sm:w-[124px] xl:w-[190px]">
        <h2 className="title">Instrument deck</h2>
        <p className="text-[12px] leading-4 text-ink-3 max-xl:sr-only">Reshape the fitted surface. Drag or scroll a dial, hold Shift for fine steps, double-click to zero.</p>
        <button type="button" className="btn xl:hidden" disabled={!shocked} onClick={() => resetShock()}>
          <RotateCcw size={14} /> Zero all
        </button>
      </div>
      {DIALS.map((d) => (
        <RotaryDial
          key={d.key}
          label={d.label}
          value={shock[d.key]}
          min={d.min}
          max={d.max}
          step={d.step}
          fineStep={d.fine}
          defaultValue={0}
          tone={d.tone}
          format={d.format}
          onChange={(v) => {
            const patch: Partial<SurfaceShock> = {};
            patch[d.key] = v;
            setShock(patch);
          }}
        />
      ))}
      <button type="button" className="btn ml-auto max-xl:hidden" disabled={!shocked} onClick={() => resetShock()}>
        <RotateCcw size={14} /> Zero all
      </button>
    </section>
  );
}

export function SurfaceWorkspace() {
  return (
    <div className="ws grid grid-cols-1 gap-3 lg:h-full lg:min-h-[calc(600px_+_var(--dock-clear))] lg:grid-cols-[minmax(0,1fr)_320px] lg:grid-rows-[minmax(0,1fr)_auto] xl:grid-cols-[minmax(0,1fr)_minmax(340px,400px)]">
      <Stage />
      <div className="flex min-h-0 flex-col gap-3 lg:row-span-2 lg:overflow-y-auto">
        <SmilePanel />
        <TermPanel />
        <FitPanel />
      </div>
      <Deck />
    </div>
  );
}
