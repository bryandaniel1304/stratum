import { susd } from '../design/format';
import { useSize } from '../design/hooks';

export interface WaterfallStep {
  id: string;
  label: string;
  value: number;
}

const ROW_MIN = 18;
const LABEL_W = 50;
const VALUE_W = 64;

/**
 * Horizontal attribution waterfall: one row per bucket, each bar floating from the running total
 * before it to the total after it, with the signed value in its own right-aligned column so
 * labels never collide however narrow the panel. The last row is the total, drawn from zero.
 */
export function Waterfall({ steps, total, ariaLabel }: { steps: WaterfallStep[]; total: number; ariaLabel: string }) {
  const [ref, size] = useSize<HTMLDivElement>();
  const w = size.width;
  const rows = steps.length + 1;
  const h = Math.max(size.height, rows * ROW_MIN);
  let run = 0;
  let lo = 0;
  let hi = 0;
  const bars = steps.map((s) => {
    const a = run;
    run += s.value;
    lo = Math.min(lo, a, run);
    hi = Math.max(hi, a, run);
    return { ...s, a, b: run };
  });
  lo = Math.min(lo, total);
  hi = Math.max(hi, total);
  const span = hi - lo || 1;
  const x0 = LABEL_W;
  const iw = Math.max(1, w - LABEL_W - VALUE_W - 8);
  const x = (v: number): number => x0 + ((v - lo) / span) * iw;
  const rowH = h / rows;
  const barH = Math.min(14, rowH * 0.62);
  const cy = (i: number): number => rowH * (i + 0.5);
  const all = [...bars, { id: 'total', label: 'Total', value: total, a: 0, b: total }];
  return (
    <div ref={ref} className="h-full min-h-[180px] w-full">
      {w > 0 && (
        <svg width={w} height={h} role="img" aria-label={ariaLabel}>
          <line x1={x(0)} x2={x(0)} y1={2} y2={h - 2} stroke="var(--line-2)" />
          {all.map((b, i) => {
            const isTotal = b.id === 'total';
            const left = x(Math.min(b.a, b.b));
            const width = Math.max(1.5, Math.abs(x(b.b) - x(b.a)));
            const fill = isTotal ? 'var(--cyan)' : b.value >= 0 ? 'var(--emerald)' : 'var(--crimson)';
            return (
              <g key={b.id}>
                {isTotal && <line x1={LABEL_W - 4} x2={w} y1={rowH * i} y2={rowH * i} stroke="var(--line)" />}
                <text x={0} y={cy(i)} dy="0.34em" fontSize={11.5} fill={isTotal ? 'var(--ink)' : 'var(--ink-2)'}>
                  {b.label}
                </text>
                <rect x={left} y={cy(i) - barH / 2} width={width} height={barH} rx={2} fill={fill} opacity={isTotal ? 1 : 0.85} />
                {i < all.length - 2 && <line x1={x(b.b)} x2={x(b.b)} y1={cy(i) + barH / 2} y2={cy(i + 1) - barH / 2} stroke="var(--ink-3)" strokeDasharray="2 2" />}
                <text x={w - 2} y={cy(i)} dy="0.34em" textAnchor="end" fontSize={11.5} className="num" fill={isTotal ? 'var(--ink)' : b.value >= 0 ? 'var(--emerald)' : 'var(--crimson)'}>
                  {susd(b.value)}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}
