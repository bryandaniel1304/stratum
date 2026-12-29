import { motion } from 'framer-motion';
import { CopyPlus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Empty, Panel, Stat } from '../components/Panel';
import { Plot } from '../components/Plot';
import { Segmented, type SegOption } from '../components/Segmented';
import { num, pct, shortTime, spct, strike as fmtStrike, usd, vol, volPts } from '../design/format';
import { useSize } from '../design/hooks';
import { usePalette } from '../design/palette';
import { CONVENTIONS, type DealerConvention, type PositioningReport, type StrikeExposure } from '../quant/positioning';
import type { TapeTrade, TradeFlag } from '../quant/types';
import { useMarket } from '../store/market';
import { useStrategy } from '../store/strategy';

type Metric = 'gex' | 'vex' | 'cex';

const METRICS: SegOption<Metric>[] = [
  { value: 'gex', label: 'Gamma', title: 'GEX: $ of dealer delta per 1% spot move' },
  { value: 'vex', label: 'Vanna', title: 'VEX: $ of dealer delta per vol point' },
  { value: 'cex', label: 'Charm', title: 'CEX: $ of dealer delta per day' },
];

const UNIT: Record<Metric, string> = { gex: '$ per 1% move', vex: '$ per vol point', cex: '$ per day' };

const CONV_SHORT: Record<DealerConvention, string> = { classic: 'Classic', inverse: 'Inverse', 'dealer-short': 'Dealer short', 'dealer-long': 'Dealer long' };
const CONV_OPTIONS: SegOption<DealerConvention>[] = (Object.keys(CONVENTIONS) as DealerConvention[]).map((c) => ({ value: c, label: CONV_SHORT[c], title: `${CONVENTIONS[c].name}: ${CONVENTIONS[c].blurb}` }));

function Banner({ r }: { r: PositioningReport }) {
  const convention = useMarket((s) => s.convention);
  const setConvention = useMarket((s) => s.setConvention);
  const painLabel = useMarket((s) => s.snapshot?.expiries.find((e) => e.id === r.maxPainExpiry)?.label);
  const long = r.regime === 'long-gamma';
  const dist = (x: number | null): string | undefined => (x === null ? undefined : spct(x / r.spot - 1, 1));
  const em = r.expectedMove;
  return (
    <section aria-label="Dealer positioning" className="slab flex flex-wrap items-center gap-x-8 gap-y-3 px-4 py-3 lg:col-span-2">
      <div className="min-w-[220px]">
        <div className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: long ? 'var(--emerald)' : 'var(--crimson)' }} />
          <h2 className="text-[17px] font-semibold tracking-[-0.01em]" style={{ color: long ? 'var(--emerald)' : 'var(--crimson)' }}>
            {long ? 'Long gamma, stabilising' : 'Short gamma, accelerating'}
          </h2>
        </div>
        <p className="mt-1 max-w-[340px] text-[12px] leading-4 text-ink-3">
          {long ? 'Dealer hedging sells rallies and buys dips, which tends to pin price and compress realised vol.' : 'Dealer hedging chases the move, which tends to widen ranges and feed momentum.'}
        </p>
      </div>
      <Stat label="Net GEX" value={usd(r.totalGex)} tone={r.totalGex >= 0 ? 'var(--emerald)' : 'var(--crimson)'} sub="per 1% move" />
      <Stat label="Zero-gamma flip" value={r.zeroGamma ? fmtStrike(Math.round(r.zeroGamma)) : 'None in range'} tone="var(--amber)" sub={dist(r.zeroGamma)} />
      <Stat label="Call wall" value={r.callWall ? fmtStrike(r.callWall) : '—'} sub={dist(r.callWall)} />
      <Stat label="Put wall" value={r.putWall ? fmtStrike(r.putWall) : '—'} sub={dist(r.putWall)} />
      <Stat label="Max pain" value={r.maxPain ? fmtStrike(r.maxPain) : '—'} sub={painLabel ? `for ${painLabel}` : undefined} />
      {em && <Stat label={`Expected move ${em.label}`} value={`±${pct(em.pct, 2)}`} sub={`1σ ${fmtStrike(Math.round(em.sigma1[0]))} to ${fmtStrike(Math.round(em.sigma1[1]))}`} />}
      <div className="ml-auto flex flex-col gap-1">
        <span className="label">Dealer convention</span>
        <Segmented size="sm" label="Dealer convention" value={convention} options={CONV_OPTIONS} onChange={setConvention} />
      </div>
    </section>
  );
}

interface Level {
  id: string;
  label: string;
  value: number;
  color: string;
}

function ProfileChart({ r, metric }: { r: PositioningReport; metric: Metric }) {
  const [ref, size] = useSize<HTMLDivElement>();
  const p = usePalette();
  const [hover, setHover] = useState<StrikeExposure | null>(null);
  const S = r.spot;
  const em = r.expectedMove;
  const half = Math.max(em ? ((em.sigma2[1] - em.sigma2[0]) / 2) * 1.2 : S * 0.08, S * 0.025);
  const rows = useMemo(() => r.strikes.filter((s) => Math.abs(s.strike - S) <= half).sort((a, b) => b.strike - a.strike), [r, S, half]);
  const val = (s: StrikeExposure): number => (metric === 'gex' ? s.gex : metric === 'vex' ? s.vex : s.cex);
  const w = size.width;
  const h = size.height;
  if (!rows.length) return <Empty title="No open interest near spot" />;
  const pad = { l: 64, r: 112, t: 8, b: 8 };
  const iw = Math.max(1, w - pad.l - pad.r);
  const ih = Math.max(1, h - pad.t - pad.b);
  const kMax = rows[0].strike;
  const kMin = rows[rows.length - 1].strike;
  const y = (K: number): number => pad.t + ((kMax - K) / (kMax - kMin || 1)) * ih;
  let max = 1e-9;
  for (const s of rows) {
    max = Math.max(max, Math.abs(val(s)));
    if (metric === 'gex') max = Math.max(max, Math.abs(s.callGex), Math.abs(s.putGex));
  }
  const cx = pad.l + iw / 2;
  const bw = (v: number): number => (v / max) * (iw / 2);
  const barH = Math.max(2, Math.min(14, (ih / rows.length) * 0.7));
  const levels: Level[] = [{ id: 'spot', label: `Spot ${fmtStrike(Math.round(S))}`, value: S, color: p.cyan }];
  if (r.zeroGamma && r.zeroGamma >= kMin && r.zeroGamma <= kMax) levels.push({ id: 'flip', label: `Flip ${fmtStrike(Math.round(r.zeroGamma))}`, value: r.zeroGamma, color: p.amber });
  if (r.callWall && r.callWall <= kMax && r.callWall >= kMin) levels.push({ id: 'cw', label: `Call wall ${fmtStrike(r.callWall)}`, value: r.callWall, color: p.emerald });
  if (r.putWall && r.putWall <= kMax && r.putWall >= kMin) levels.push({ id: 'pw', label: `Put wall ${fmtStrike(r.putWall)}`, value: r.putWall, color: p.crimson });
  if (r.maxPain && r.maxPain <= kMax && r.maxPain >= kMin) levels.push({ id: 'mp', label: `Max pain ${fmtStrike(r.maxPain)}`, value: r.maxPain, color: p.violet });
  // Spread label chips so they never overlap (2 px of air absorbs spring overshoot), then pull the
  // stack back up if it ran past the bottom strike.
  const placed = levels.map((l) => ({ ...l, y: y(l.value) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < placed.length; i++) if (placed[i].y - placed[i - 1].y < CHIP_GAP) placed[i].y = placed[i - 1].y + CHIP_GAP;
  const last = placed.length - 1;
  if (last >= 0 && placed[last].y > pad.t + ih) {
    placed[last].y = pad.t + ih;
    for (let i = last - 1; i >= 0; i--) if (placed[i + 1].y - placed[i].y < CHIP_GAP) placed[i].y = placed[i + 1].y - CHIP_GAP;
  }
  const posColor = metric === 'gex' ? p.emerald : p.violet;
  const negColor = metric === 'gex' ? p.crimson : p.amber;
  const tickEvery = Math.max(1, Math.ceil(rows.length / Math.max(4, Math.floor(ih / 22))));

  return (
    <div ref={ref} className="relative h-full min-h-[280px] w-full">
      {w > 0 && h > 0 && (
        <svg width={w} height={h} role="img" aria-label={`Dealer ${metric.toUpperCase()} by strike, ${UNIT[metric]}`} onPointerLeave={() => setHover(null)}>
          <line x1={cx} x2={cx} y1={pad.t} y2={pad.t + ih} stroke="var(--line-2)" />
          {rows.map((s, i) => {
            const yy = y(s.strike);
            const v = val(s);
            return (
              <g key={s.strike} onPointerEnter={() => setHover(s)}>
                <rect x={pad.l} y={yy - Math.max(barH, 8) / 2} width={iw} height={Math.max(barH, 8)} fill="transparent" />
                {metric === 'gex' && (
                  <>
                    <rect x={cx} y={yy - barH / 2} width={Math.max(0, bw(s.callGex))} height={barH} fill={p.emerald} opacity={0.22} />
                    <rect x={cx + Math.min(0, bw(s.putGex))} y={yy - barH / 2} width={Math.abs(Math.min(0, bw(s.putGex)))} height={barH} fill={p.crimson} opacity={0.22} />
                  </>
                )}
                <rect x={v >= 0 ? cx : cx + bw(v)} y={yy - barH * 0.32} width={Math.abs(bw(v))} height={barH * 0.64} rx={1} fill={v >= 0 ? posColor : negColor} opacity={hover?.strike === s.strike ? 1 : 0.85} />
                {i % tickEvery === 0 && (
                  <text x={pad.l - 8} y={yy} dy="0.32em" textAnchor="end" className="num" fontSize={11} fill="var(--ink-3)">
                    {fmtStrike(s.strike)}
                  </text>
                )}
              </g>
            );
          })}
          {placed.map((l) => (
            <g key={l.id}>
              <motion.g initial={false} animate={{ y: y(l.value) }} transition={CHIP_SPRING}>
                <line x1={pad.l} x2={pad.l + iw} y1={0} y2={0} stroke={l.color} strokeDasharray={l.id === 'spot' ? undefined : '4 3'} strokeWidth={l.id === 'spot' ? 1.5 : 1} />
              </motion.g>
              <motion.g initial={false} animate={{ y: l.y }} transition={CHIP_SPRING}>
                <rect x={pad.l + iw + 6} y={-8} width={pad.r - 10} height={16} rx={4} fill="var(--raise)" stroke={l.color} strokeOpacity={0.5} />
                <text x={pad.l + iw + 12} y={0} dy="0.34em" fontSize={11} fill={l.color} className="num">
                  {l.label}
                </text>
              </motion.g>
            </g>
          ))}
        </svg>
      )}
      {hover && (
        <div className="glass pointer-events-none absolute top-2 left-[72px] rounded-[8px] px-2.5 py-1.5 text-[12px]">
          <div className="num text-ink">Strike {fmtStrike(hover.strike)}</div>
          <div className="num text-ink-2">
            {metric.toUpperCase()} {usd(val(hover))}
          </div>
          <div className="num text-ink-3">
            OI calls {num(hover.callOi, 0)}, puts {num(hover.putOi, 0)}
          </div>
        </div>
      )}
    </div>
  );
}

function ProfilePanel({ r }: { r: PositioningReport }) {
  const [metric, setMetric] = useState<Metric>('gex');
  return (
    <Panel title="Exposure by strike" meta={UNIT[metric]} actions={<Segmented size="sm" label="Exposure" value={metric} options={METRICS} onChange={setMetric} />} className="max-lg:min-h-[340px]" bodyClassName="px-2 pb-2">
      <ProfileChart r={r} metric={metric} />
    </Panel>
  );
}

function CurvePanel({ r }: { r: PositioningReport }) {
  const p = usePalette();
  const xs = r.gexCurve.map((c) => c.spot);
  const ys = r.gexCurve.map((c) => c.gex);
  const markers = [{ x: r.spot, color: p.cyan, label: 'Spot' }];
  if (r.zeroGamma) markers.push({ x: r.zeroGamma, color: p.amber, label: 'Flip' });
  return (
    <Panel title="Net GEX if spot moves" meta="sticky-strike IVs" className="max-lg:min-h-[220px]" bodyClassName="px-1 pb-2">
      <Plot ariaLabel="Aggregate dealer gamma exposure as a function of spot" series={[{ id: 'gex', label: 'Net GEX', x: xs, y: ys, color: p.emerald, negColor: p.crimson, fill: true, width: 1.75 }]} markers={markers} zero xFormat={(v) => fmtStrike(Math.round(v))} yFormat={usd} />
    </Panel>
  );
}

type TapeFilter = 'all' | TradeFlag;
const FILTERS: SegOption<TapeFilter>[] = [
  { value: 'all', label: 'All' },
  { value: 'block', label: 'Blocks' },
  { value: 'sweep', label: 'Sweeps' },
  { value: 'unusual', label: 'Unusual' },
];

const CHIP_GAP = 18;
const CHIP_SPRING = { type: 'spring', stiffness: 170, damping: 19, mass: 0.9 } as const;

const FLAG_COLOR: Record<TradeFlag, string> = { block: 'var(--violet)', sweep: 'var(--amber)', unusual: 'var(--crimson)', opening: 'var(--cyan)' };

function TapeRow({ t }: { t: TapeTrade }) {
  const mirror = useStrategy((s) => s.mirror);
  const buy = t.side === 'buy';
  return (
    <tr className="tape-row">
      <td className="num text-ink-3">{shortTime(t.t)}</td>
      <td className="num whitespace-nowrap text-ink">
        {t.expiryLabel} {fmtStrike(t.strike)}
        {t.right}
      </td>
      <td className="num" style={{ color: buy ? 'var(--emerald)' : 'var(--crimson)' }}>
        {buy ? 'Buy' : 'Sell'}
      </td>
      <td className="num text-right">{num(t.size, t.size < 10 ? 1 : 0)}</td>
      <td className="num text-right">{num(t.price, t.price >= 100 ? 1 : 2)}</td>
      <td className="num text-right">{vol(t.iv, 1)}</td>
      <td className="num text-right" style={{ color: Math.abs(t.ivEdge) > 0.01 ? 'var(--amber)' : undefined }}>
        {volPts(t.ivEdge, 1)}
      </td>
      <td className="num text-right">{usd(t.premium)}</td>
      <td>
        <span className="flex gap-1">
          {t.flags.map((f) => (
            <span key={f} className="chip px-1.5 text-[11px]" style={{ color: FLAG_COLOR[f] }}>
              {f}
            </span>
          ))}
        </span>
      </td>
      <td className="p-0 text-right">
        <button type="button" className="btn btn-ghost h-7 px-2 text-[12px]" aria-label={`Mirror ${t.side} of ${t.instrument} in Strategy`} onClick={() => mirror(t)}>
          <CopyPlus size={13} /> Mirror
        </button>
      </td>
    </tr>
  );
}

function TapePanel() {
  const tape = useMarket((s) => s.tape);
  const [filter, setFilter] = useState<TapeFilter>('all');
  const rows = useMemo(() => (filter === 'all' ? tape : tape.filter((t) => t.flags.includes(filter))).slice(0, 120), [tape, filter]);
  const premium = useMemo(() => {
    let buy = 0;
    let sell = 0;
    for (const t of tape.slice(0, 200)) {
      if (t.side === 'buy') buy += t.premium;
      else sell += t.premium;
    }
    return { buy, sell };
  }, [tape]);
  return (
    <Panel
      title="Order flow"
      meta={<span title={`Premium bought ${usd(premium.buy)}, sold ${usd(premium.sell)}`}>{`${usd(premium.buy)} bought, ${usd(premium.sell)} sold`}</span>}
      actions={<Segmented size="sm" label="Tape filter" value={filter} options={FILTERS} onChange={setFilter} />}
      className="max-lg:min-h-[360px] lg:row-span-2"
      bodyClassName="overflow-auto"
    >
      {rows.length === 0 ? (
        <Empty title="Quiet tape">Prints appear here as the feed trades. Blocks, sweeps and off-surface prints are flagged.</Empty>
      ) : (
        <table className="dense-table w-full min-w-[720px]">
          <thead className="sticky top-0 z-10 bg-panel">
            <tr>
              <th scope="col">UTC</th>
              <th scope="col">Contract</th>
              <th scope="col">Side</th>
              <th scope="col" className="text-right">Size</th>
              <th scope="col" className="text-right">Price</th>
              <th scope="col" className="text-right">IV</th>
              <th scope="col" className="text-right">Edge</th>
              <th scope="col" className="text-right">Premium</th>
              <th scope="col">Flags</th>
              <th scope="col">
                <span className="sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((t) => (
              <TapeRow key={t.id} t={t} />
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

export function FlowWorkspace() {
  const r = useMarket((s) => s.positioning);
  const snapshot = useMarket((s) => s.snapshot);
  if (!r || !snapshot)
    return (
      <div className="ws">
        <Panel title="GEX and flow">
          <Empty title="Waiting for the chain">Positioning appears once the first snapshot is fitted.</Empty>
        </Panel>
      </div>
    );
  return (
    <div className="ws grid grid-cols-1 gap-3 lg:h-full lg:min-h-[calc(680px_+_var(--dock-clear))] lg:grid-cols-[minmax(0,1.3fr)_minmax(380px,1fr)] lg:grid-rows-[auto_minmax(0,1.4fr)_minmax(0,1fr)]">
      <Banner r={r} />
      <ProfilePanel r={r} />
      <TapePanel />
      <CurvePanel r={r} />
    </div>
  );
}


