import { useId, type ReactNode } from 'react';

interface PanelProps {
  title: string;
  meta?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}

/** A machined slab: title row, optional meta and actions, then content. */
export function Panel({ title, meta, actions, children, className = '', bodyClassName = '' }: PanelProps) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={`slab flex min-h-0 min-w-0 flex-col ${className}`}>
      <header className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 pt-2.5 pb-1.5">
        <h2 id={id} className="title shrink-0 whitespace-nowrap">
          {title}
        </h2>
        {meta !== undefined && <div className="label min-w-0 truncate max-sm:whitespace-normal">{meta}</div>}
        {actions && <div className="ml-auto flex items-center gap-1.5">{actions}</div>}
      </header>
      <div className={`min-h-0 flex-1 ${bodyClassName}`}>{children}</div>
    </section>
  );
}

export function Stat({ label, value, tone, sub }: { label: string; value: ReactNode; tone?: string; sub?: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="label truncate">{label}</div>
      <div className="num truncate text-[15px] leading-6" style={tone ? { color: tone } : undefined}>
        {value}
      </div>
      {sub !== undefined && <div className="label num truncate">{sub}</div>}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex h-full min-h-32 flex-col items-center justify-center gap-2 px-6 text-center">
      <div className="title text-ink-2">{title}</div>
      {children && <div className="label max-w-sm">{children}</div>}
    </div>
  );
}
