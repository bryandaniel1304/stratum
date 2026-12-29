import { useId, useRef } from 'react';
import { tick } from '../audio/tactileSound';
import { keyStep, snapValue } from './controls';
import type { Tone } from './RotaryDial';

interface FaderProps {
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
  /** Detent marks every `detentEvery` steps (default: about 10 marks). */
  detents?: number;
  className?: string;
}

/** Sideways travel, in px, before a touch counts as a fader drag rather than a page scroll. */
const TOUCH_SLOP = 6;

/**
 * Detented linear fader: click or drag to set, Shift-drag for micro steps,
 * arrows/Page keys, double-click or Backspace to reset.
 */
export function Fader({ label, value, min, max, step, fineStep, defaultValue, onChange, format, tone = 'amber', detents = 10, className = '' }: FaderProps) {
  const fine = fineStep ?? step / 10;
  const track = useRef<HTMLDivElement>(null);
  // `armed` is false for a touch until it travels sideways: a vertical swipe is left to the page.
  const drag = useRef<{ x: number; v: number; rel: boolean; armed: boolean } | null>(null);
  const latest = useRef(value);
  latest.current = value;
  const labelId = useId();
  const span = max - min || 1;
  const frac = (value - min) / span;
  const originFrac = (Math.min(max, Math.max(min, defaultValue)) - min) / span;

  const commit = (raw: number, isFine: boolean): void => {
    const s = snapValue(raw, isFine ? fine : step, min, max);
    if (s !== latest.current) {
      latest.current = s;
      onChange(s);
      tick(isFine ? 'fine' : 'detent');
    }
  };
  const valueAt = (clientX: number): number => {
    const r = track.current?.getBoundingClientRect();
    if (!r || r.width === 0) return latest.current;
    return min + ((clientX - r.left) / r.width) * span;
  };

  return (
    <div className={`flex min-w-0 flex-col gap-1.5 ${className}`}>
      <div className="flex items-baseline justify-between gap-2">
        <span id={labelId} className="label truncate">
          {label}
        </span>
        <span className="num text-[13px]">{format(value)}</span>
      </div>
      <div
        role="slider"
        tabIndex={0}
        aria-labelledby={labelId}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={format(value)}
        className="relative h-7 touch-pan-y rounded-[6px] outline-offset-2 pointer-coarse:h-11"
        style={{ cursor: 'ew-resize' }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          if (e.pointerType === 'touch') {
            drag.current = { x: e.clientX, v: latest.current, rel: false, armed: false };
            return;
          }
          e.currentTarget.focus();
          if (e.shiftKey) drag.current = { x: e.clientX, v: latest.current, rel: true, armed: true };
          else {
            drag.current = { x: e.clientX, v: latest.current, rel: false, armed: true };
            commit(valueAt(e.clientX), false);
          }
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          if (!d.armed) {
            if (Math.abs(e.clientX - d.x) < TOUCH_SLOP) return;
            d.armed = true;
          }
          if (e.shiftKey && !d.rel) drag.current = { x: e.clientX, v: latest.current, rel: true, armed: true };
          else if (!e.shiftKey && d.rel) drag.current = { x: e.clientX, v: latest.current, rel: false, armed: true };
          const cur = drag.current;
          if (!cur) return;
          if (cur.rel) {
            const w = track.current?.getBoundingClientRect().width ?? 200;
            commit(cur.v + ((e.clientX - cur.x) / (w * 8)) * span, true);
          } else commit(valueAt(e.clientX), false);
        }}
        onPointerUp={(e) => {
          // A touch that never travelled is a tap: set the value there.
          if (drag.current && !drag.current.armed) commit(valueAt(e.clientX), false);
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
        <div ref={track} className="absolute inset-x-2 top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-line-2">
          <div
            className="absolute top-0 h-full rounded-full"
            style={{ left: `${Math.min(frac, originFrac) * 100}%`, width: `${Math.abs(frac - originFrac) * 100}%`, background: `var(--${tone})` }}
          />
          {Array.from({ length: detents + 1 }, (_, i) => (
            <div key={i} className="absolute top-[7px] h-[5px] w-px bg-line-2" style={{ left: `${(i / detents) * 100}%` }} />
          ))}
          <div
            className="absolute top-1/2 h-[22px] w-[12px] -translate-x-1/2 -translate-y-1/2 rounded-[3px] border border-line-2 shadow-[0_2px_6px_rgba(0,0,0,0.35)]"
            style={{ left: `${frac * 100}%`, background: 'linear-gradient(180deg, var(--knob-hi), var(--knob-lo))' }}
          >
            <div className="absolute inset-x-[3px] top-1/2 h-px -translate-y-1/2" style={{ background: `var(--${tone})` }} />
          </div>
        </div>
      </div>
    </div>
  );
}
