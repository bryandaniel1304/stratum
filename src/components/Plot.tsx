import { useId, useMemo, useState, type ReactNode } from 'react';
import { niceTicks, timeTicks } from '../design/format';
import { useSize } from '../design/hooks';

export interface PlotSeries {
  id: string;
  x: ArrayLike<number>;
  y: ArrayLike<number>;
  color: string;
  label?: string;
  width?: number;
  dash?: string;
  /** Fill the area between the line and y = 0. */
  fill?: boolean;
  /** Colour for the part of the fill below zero (defaults to `color`). */
  negColor?: string;
  fillOpacity?: number;
  dots?: boolean;
  /** Excluded from the hover readout. */
  quiet?: boolean;
}

export interface PlotMarker {
  x: number;
  color: string;
  label?: string;
  dash?: boolean;
}

export interface PlotBand {
  x0: number;
  x1: number;
  color: string;
  opacity?: number;
}

interface PlotProps {
  series: PlotSeries[];
  markers?: PlotMarker[];
  hmarkers?: { y: number; color: string; label?: string }[];
  bands?: PlotBand[];
  xDomain?: [number, number];
  yDomain?: [number, number];
  xFormat?: (v: number) => string;
  yFormat?: (v: number) => string;
  xTicks?: number;
  /** x values are epoch ms: tick on calendar days or month starts. */
  xTime?: boolean;
  yTicks?: number;
  /** Fixed height in px; otherwise fills the parent. */
  height?: number;
  zero?: boolean;
  ariaLabel: string;
  hover?: boolean;
  compact?: boolean;
  className?: string;
  /** Extra SVG drawn on top, in pixel space (receives the scales). */
  overlay?: (sx: (v: number) => number, sy: (v: number) => number) => ReactNode;
}

function domainOf(series: PlotSeries[], key: 'x' | 'y'): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of series) {
    const a = s[key];
    for (let i = 0; i < a.length; i++) {
      const v = a[i];
      if (!Number.isFinite(v)) continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  if (!Number.isFinite(lo)) return [0, 1];
  if (hi - lo < 1e-12) return [lo - 1, hi + 1];
  return [lo, hi];
}

function linePath(x: ArrayLike<number>, y: ArrayLike<number>, sx: (v: number) => number, sy: (v: number) => number): string {
  let d = '';
  let pen = false;
  for (let i = 0; i < x.length; i++) {
    const xv = x[i];
    const yv = y[i];
    if (!Number.isFinite(xv) || !Number.isFinite(yv)) {
      pen = false;
      continue;
    }
    d += `${pen ? 'L' : 'M'}${sx(xv).toFixed(1)} ${sy(yv).toFixed(1)}`;
    pen = true;
  }
  return d;
}

function areaPath(x: ArrayLike<number>, y: ArrayLike<number>, sx: (v: number) => number, sy: (v: number) => number, base: number): string {
  let d = '';
  let first = -1;
  let last = -1;
  for (let i = 0; i < x.length; i++) {
    if (!Number.isFinite(x[i]) || !Number.isFinite(y[i])) continue;
    if (first < 0) {
      first = i;
      d += `M${sx(x[i]).toFixed(1)} ${base.toFixed(1)}`;
    }
    d += `L${sx(x[i]).toFixed(1)} ${sy(y[i]).toFixed(1)}`;
    last = i;
  }
  if (first < 0) return '';
  return `${d}L${sx(x[last]).toFixed(1)} ${base.toFixed(1)}Z`;
}

/** Responsive SVG line/area plot with ticks, markers, bands and a hover readout. */
export function Plot(props: PlotProps) {
  const { series, markers = [], hmarkers = [], bands = [], xFormat = (v) => String(v), yFormat = (v) => String(v), zero = false, compact = false, hover = true } = props;
  const [ref, size] = useSize<HTMLDivElement>();
  const clip = useId();
  const [hx, setHx] = useState<number | null>(null);
  const w = size.width;
  const h = props.height ?? size.height;
  const pad = compact ? { l: 4, r: 4, t: 6, b: 4 } : { l: 52, r: 10, t: 10, b: 22 };
  const [x0, x1] = props.xDomain ?? domainOf(series, 'x');
  const yd = useMemo(() => {
    if (props.yDomain) return props.yDomain;
    let [lo, hi] = domainOf(series, 'y');
    if (zero) {
      lo = Math.min(lo, 0);
      hi = Math.max(hi, 0);
    }
    for (const m of hmarkers) {
      lo = Math.min(lo, m.y);
      hi = Math.max(hi, m.y);
    }
    const p = (hi - lo) * 0.08;
    return [lo - p, hi + p] as [number, number];
  }, [props.yDomain, series, zero, hmarkers]);
  const [y0, y1] = yd;
  const iw = Math.max(w - pad.l - pad.r, 1);
  const ih = Math.max(h - pad.t - pad.b, 1);
  const sx = (v: number): number => pad.l + ((v - x0) / (x1 - x0 || 1)) * iw;
  const sy = (v: number): number => pad.t + (1 - (v - y0) / (y1 - y0 || 1)) * ih;
  const xCount = props.xTicks ?? Math.max(2, Math.floor(iw / 90));
  const xt = compact ? [] : props.xTime ? timeTicks(x0, x1, xCount) : niceTicks(x0, x1, xCount);
  const yt = compact ? [] : niceTicks(y0, y1, props.yTicks ?? Math.max(2, Math.floor(ih / 42)));
  const zy = sy(0);

  const readout = useMemo(() => {
    if (hx === null) return null;
    const rows: { label: string; color: string; value: number }[] = [];
    for (const s of series) {
      if (s.quiet || !s.x.length) continue;
      // nearest sample (x assumed ascending)
      let lo = 0;
      let hi = s.x.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (s.x[mid] < hx) lo = mid;
        else hi = mid;
      }
      const i = Math.abs(s.x[lo] - hx) <= Math.abs(s.x[hi] - hx) ? lo : hi;
      if (Number.isFinite(s.y[i])) rows.push({ label: s.label ?? s.id, color: s.color, value: s.y[i] });
    }
    return rows;
  }, [hx, series]);

  return (
    <div ref={ref} className={`relative min-h-0 w-full ${props.className ?? ''}`} style={props.height ? { height: props.height } : { height: '100%' }}>
      {w > 0 && h > 0 && (
        <svg
          width={w}
          height={h}
          role="img"
          aria-label={props.ariaLabel}
          className="block"
          onPointerMove={(e) => {
            if (!hover) return;
            const r = e.currentTarget.getBoundingClientRect();
            const px = e.clientX - r.left;
            if (px < pad.l || px > w - pad.r) return setHx(null);
            setHx(x0 + ((px - pad.l) / iw) * (x1 - x0));
          }}
          onPointerLeave={() => setHx(null)}
        >
          <defs>
            <clipPath id={`${clip}-in`}>
              <rect x={pad.l} y={pad.t} width={iw} height={ih} />
            </clipPath>
            <clipPath id={`${clip}-pos`}>
              <rect x={pad.l} y={pad.t} width={iw} height={Math.max(0, Math.min(zy, pad.t + ih) - pad.t)} />
            </clipPath>
            <clipPath id={`${clip}-neg`}>
              <rect x={pad.l} y={Math.max(zy, pad.t)} width={iw} height={Math.max(0, pad.t + ih - Math.max(zy, pad.t))} />
            </clipPath>
          </defs>
          {yt.map((t) => (
            <g key={`y${t}`}>
              <line x1={pad.l} x2={w - pad.r} y1={sy(t)} y2={sy(t)} stroke="var(--line)" />
              <text x={pad.l - 8} y={sy(t)} dy="0.32em" textAnchor="end" className="num" fontSize={11} fill="var(--ink-3)">
                {yFormat(t)}
              </text>
            </g>
          ))}
          {xt.map((t) => (
            <text key={`x${t}`} x={sx(t)} y={h - 6} textAnchor="middle" className="num" fontSize={11} fill="var(--ink-3)">
              {xFormat(t)}
            </text>
          ))}
          <g clipPath={`url(#${clip}-in)`}>
            {bands.map((b, i) => (
              <rect key={i} x={sx(b.x0)} y={pad.t} width={Math.max(0, sx(b.x1) - sx(b.x0))} height={ih} fill={b.color} opacity={b.opacity ?? 0.08} />
            ))}
            {zero && y0 < 0 && y1 > 0 && <line x1={pad.l} x2={w - pad.r} y1={zy} y2={zy} stroke="var(--line-2)" />}
            {series.map((s) =>
              s.fill ? (
                <g key={`${s.id}-a`}>
                  <path d={areaPath(s.x, s.y, sx, sy, zy)} fill={s.color} opacity={s.fillOpacity ?? 0.14} clipPath={`url(#${clip}-pos)`} />
                  <path d={areaPath(s.x, s.y, sx, sy, zy)} fill={s.negColor ?? s.color} opacity={s.fillOpacity ?? 0.14} clipPath={`url(#${clip}-neg)`} />
                </g>
              ) : null,
            )}
            {series.map((s) =>
              s.negColor ? (
                <g key={s.id}>
                  <path d={linePath(s.x, s.y, sx, sy)} fill="none" stroke={s.color} strokeWidth={s.width ?? 1.5} strokeDasharray={s.dash} clipPath={`url(#${clip}-pos)`} strokeLinejoin="round" />
                  <path d={linePath(s.x, s.y, sx, sy)} fill="none" stroke={s.negColor} strokeWidth={s.width ?? 1.5} strokeDasharray={s.dash} clipPath={`url(#${clip}-neg)`} strokeLinejoin="round" />
                </g>
              ) : (
                <path key={s.id} d={linePath(s.x, s.y, sx, sy)} fill="none" stroke={s.color} strokeWidth={s.width ?? 1.5} strokeDasharray={s.dash} strokeLinejoin="round" />
              ),
            )}
            {series.map((s) =>
              s.dots
                ? Array.from({ length: s.x.length }, (_, i) =>
                    Number.isFinite(s.y[i]) ? <circle key={`${s.id}-${i}`} cx={sx(s.x[i])} cy={sy(s.y[i])} r={1.8} fill={s.color} /> : null,
                  )
                : null,
            )}
            {hmarkers.map((m, i) => (
              <g key={`h${i}`}>
                <line x1={pad.l} x2={w - pad.r} y1={sy(m.y)} y2={sy(m.y)} stroke={m.color} strokeDasharray="3 3" />
                {m.label && (
                  <text x={w - pad.r - 4} y={sy(m.y) - 4} textAnchor="end" fontSize={11} fill={m.color}>
                    {m.label}
                  </text>
                )}
              </g>
            ))}
            {markers.map((m, i) => (
              <g key={`m${i}`}>
                <line x1={sx(m.x)} x2={sx(m.x)} y1={pad.t} y2={pad.t + ih} stroke={m.color} strokeDasharray={m.dash ? '3 3' : undefined} />
                {m.label && (
                  <text x={sx(m.x) + 4} y={pad.t + 11 + (i % 3) * 13} fontSize={11} fill={m.color}>
                    {m.label}
                  </text>
                )}
              </g>
            ))}
            {props.overlay?.(sx, sy)}
            {hx !== null && <line x1={sx(hx)} x2={sx(hx)} y1={pad.t} y2={pad.t + ih} stroke="var(--ink-3)" strokeWidth={1} />}
          </g>
        </svg>
      )}
      {readout && readout.length > 0 && hx !== null && (
        <div
          className="glass pointer-events-none absolute top-2 z-10 rounded-[6px] px-2 py-1.5 text-[12px]"
          style={sx(hx) > w / 2 ? { left: pad.l + 6 } : { right: pad.r + 6 }}
        >
          <div className="num text-ink-3">{xFormat(hx)}</div>
          {readout.map((r) => (
            <div key={r.label} className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full" style={{ background: r.color }} />
              <span className="text-ink-2">{r.label}</span>
              <span className="num ml-auto pl-3">{yFormat(r.value)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
