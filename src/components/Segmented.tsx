import { motion } from 'framer-motion';
import { useId, useRef, type ReactNode } from 'react';
import { tick } from '../audio/tactileSound';

export interface SegOption<T extends string | number> {
  value: T;
  label: ReactNode;
  title?: string;
}

interface SegmentedProps<T extends string | number> {
  options: readonly SegOption<T>[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  className?: string;
  size?: 'sm' | 'md';
}

/** Radio group with a sliding indicator (shared layout). Arrow keys move the selection. */
export function Segmented<T extends string | number>({ options, value, onChange, label, className = '', size = 'md' }: SegmentedProps<T>) {
  const id = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const idx = options.findIndex((o) => o.value === value);
  const select = (i: number): void => {
    const o = options[(i + options.length) % options.length];
    if (o.value !== value) {
      tick('detent');
      onChange(o.value);
    }
    refs.current[(i + options.length) % options.length]?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={`relative inline-flex rounded-[8px] border border-line bg-raise p-0.5 ${className}`}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          e.preventDefault();
          select(idx + 1);
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          e.preventDefault();
          select(idx - 1);
        }
      }}
    >
      {options.map((o, i) => {
        const active = o.value === value;
        return (
          <button
            key={String(o.value)}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active || (idx < 0 && i === 0) ? 0 : -1}
            title={o.title}
            onClick={() => select(i)}
            className={`seg-btn relative isolate flex items-center justify-center whitespace-nowrap rounded-[6px] font-medium transition-colors ${size === 'sm' ? 'h-6 px-2 text-[12px]' : 'h-7 px-2.5 text-[13px]'} ${active ? 'text-ink' : 'text-ink-3 hover:text-ink-2'}`}
          >
            {active && (
              <motion.span
                layoutId={`seg-${id}`}
                className="absolute inset-0 -z-10 rounded-[6px] border border-line-2 bg-panel shadow-[0_1px_2px_rgba(0,0,0,0.25)]"
                transition={{ type: 'spring', stiffness: 520, damping: 40, mass: 0.6 }}
              />
            )}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export function Toggle({ label, checked, onChange, tone = 'cyan' }: { label: string; checked: boolean; onChange: (v: boolean) => void; tone?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => {
        tick('toggle');
        onChange(!checked);
      }}
      className="seg-btn inline-flex h-7 items-center gap-2 rounded-[6px] px-1.5 text-[13px] text-ink-2 hover:text-ink"
    >
      <span className="relative h-4 w-7 rounded-full border border-line-2 bg-raise transition-colors" style={checked ? { background: `color-mix(in srgb, var(--${tone}) 35%, var(--raise))` } : undefined}>
        <span
          className="absolute top-1/2 h-3 w-3 -translate-y-1/2 rounded-full transition-[left] duration-150"
          style={{ left: checked ? 13 : 1, background: checked ? `var(--${tone})` : 'var(--ink-3)' }}
        />
      </span>
      {label}
    </button>
  );
}
