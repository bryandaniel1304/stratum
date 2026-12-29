import { useEffect, useId, useRef } from 'react';
import { tick } from '../audio/tactileSound';
import { keyStep, snapValue } from './controls';

export type Tone = 'amber' | 'cyan' | 'violet' | 'emerald' | 'crimson';

interface DialProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  fineStep?: number;
  defaultValue: number;
  onChange: (v: number) => void;
  format: (v: number) => string;
  tone?: Tone;
  size?: number;
}

const START = -135;
const SWEEP = 270;

function polar(c: number, r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [c + r * Math.sin(a), c - r * Math.cos(a)];
}

function arc(c: number, r: number, a0: number, a1: number): string {
  const lo = Math.min(a0, a1);
  const hi = Math.max(a0, a1);
  if (hi - lo < 0.01) return '';
  const [x0, y0] = polar(c, r, lo);
  const [x1, y1] = polar(c, r, hi);
  return `M ${x0} ${y0} A ${r} ${r} 0 ${hi - lo > 180 ? 1 : 0} 1 ${x1} ${y1}`;
}

/**
 * Rotary encoder: drag up/right to increase (Shift for micro steps), wheel,
 * arrow keys, double-click or Backspace to reset. Detent clicks on each step.
 */
export function RotaryDial({ label, value, min, max, step, fineStep, defaultValue, onChange, format, tone = 'amber', size = 60 }: DialProps) {
  const fine = fineStep ?? step / 10;
  const ref = useRef<HTMLDivElement>(null);
  // Touch turns the dial by sideways travel only (after a small slop) so vertical swipes still scroll the page.
  const drag = useRef<{ x: number; y: number; v: number; shift: boolean; touch: boolean; armed: boolean } | null>(null);
  const latest = useRef(value);
  latest.current = value;
  const labelId = useId();

  const commit = (raw: number, isFine: boolean): void => {
    const s = snapValue(raw, isFine ? fine : step, min, max);
    if (s !== latest.current) {
      latest.current = s;
      onChange(s);
      tick(isFine ? 'fine' : 'detent');
    } else if (raw > max || raw < min) {
      tick('limit');
    }
  };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const dir = e.deltaY < 0 || e.deltaX > 0 ? 1 : -1;
      commitRef.current(latest.current + dir * (e.shiftKey ? fine : step), e.shiftKey);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [fine, step]);
  const commitRef = useRef(commit);
  commitRef.current = commit;

  const c = size / 2;
  const rTrack = c - 4;
  const rKnob = c - 11;
  const toAngle = (v: number): number => START + (SWEEP * (v - min)) / (max - min || 1);
  const a = toAngle(value);
  const origin = toAngle(Math.min(max, Math.max(min, defaultValue)));
  const [ix0, iy0] = polar(c, rKnob * 0.28, a);
  const [ix1, iy1] = polar(c, rKnob * 0.86, a);
  const color = `var(--${tone})`;
  const ticks = Array.from({ length: 11 }, (_, i) => START + (SWEEP * i) / 10);

  return (
    <div className="flex w-[84px] flex-col items-center gap-1 select-none">
      <div
        ref={ref}
        role="slider"
        tabIndex={0}
        aria-labelledby={labelId}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={format(value)}
        className="touch-pan-y rounded-full outline-offset-4"
        style={{ width: size, height: size, cursor: 'ns-resize' }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const touch = e.pointerType === 'touch';
          if (!touch) e.currentTarget.focus();
          drag.current = { x: e.clientX, y: e.clientY, v: latest.current, shift: e.shiftKey, touch, armed: !touch };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          if (!d.armed) {
            if (Math.abs(e.clientX - d.x) < 6) return;
            drag.current = { ...d, x: e.clientX, y: e.clientY, armed: true };
            return;
          }
          if (e.shiftKey !== d.shift) {
            drag.current = { ...d, x: e.clientX, y: e.clientY, v: latest.current, shift: e.shiftKey };
            return;
          }
          const px = d.touch ? e.clientX - d.x : e.clientX - d.x - (e.clientY - d.y);
          const span = e.shiftKey ? 1600 : 200;
          commit(d.v + (px / span) * (max - min), e.shiftKey);
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onDoubleClick={() => {
          onChange(defaultValue);
          tick('press');
        }}
        onKeyDown={(e) => {
          const next = keyStep(e, { value, min, max, step, fine, defaultValue });
          if (next === null) return;
          e.preventDefault();
          if (e.key === 'Backspace' || e.key === 'Delete') {
            onChange(defaultValue);
            tick('press');
          } else commit(next, e.shiftKey);
        }}
      >
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
          <defs>
            <radialGradient id={`${labelId}-knob`} cx="38%" cy="30%" r="75%">
              <stop offset="0%" stopColor="var(--knob-hi)" />
              <stop offset="100%" stopColor="var(--knob-lo)" />
            </radialGradient>
          </defs>
          {ticks.map((t, i) => {
            const [x0, y0] = polar(c, rTrack + 2.5, t);
            const [x1, y1] = polar(c, rTrack + (i % 5 === 0 ? 4.8 : 3.8), t);
            return <line key={i} x1={x0} y1={y0} x2={x1} y2={y1} stroke="var(--ink-3)" strokeWidth={1} opacity={i % 5 === 0 ? 0.9 : 0.45} />;
          })}
          <path d={arc(c, rTrack - 1, START, START + SWEEP)} stroke="var(--line-2)" strokeWidth={2.5} fill="none" strokeLinecap="round" />
          <path d={arc(c, rTrack - 1, origin, a)} stroke={color} strokeWidth={2.5} fill="none" strokeLinecap="round" />
          <circle cx={c} cy={c} r={rKnob} fill={`url(#${labelId}-knob)`} stroke="var(--line-2)" />
          <circle cx={c} cy={c} r={rKnob - 3.5} fill="none" stroke="var(--edge)" strokeWidth={0.75} />
          <line x1={ix0} y1={iy0} x2={ix1} y2={iy1} stroke={color} strokeWidth={2.25} strokeLinecap="round" />
        </svg>
      </div>
      <div id={labelId} className="label w-full truncate text-center">
        {label}
      </div>
      <div className="num text-center text-[13px] leading-4">{format(value)}</div>
    </div>
  );
}
