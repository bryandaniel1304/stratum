import { motion } from 'framer-motion';
import { FlaskConical, Gauge, Magnet, Mountain, Spline, type LucideIcon } from 'lucide-react';
import { tick } from '../audio/tactileSound';
import { WORKSPACES, useUi, type Workspace } from '../store/ui';

const ICONS: Record<Workspace, LucideIcon> = { surface: Mountain, strategy: Spline, flow: Magnet, algo: FlaskConical, stress: Gauge };

/** Floating glass dock (bottom bar on narrow screens). Keys 1–5 switch workspaces. */
export function Dock() {
  const current = useUi((s) => s.workspace);
  const setWorkspace = useUi((s) => s.setWorkspace);
  return (
    <nav
      aria-label="Workspaces"
      className="glass fixed z-30 flex gap-1 p-1 max-md:inset-x-0 max-md:bottom-0 max-md:rounded-none max-md:border-x-0 max-md:border-b-0 max-md:pb-[max(4px,env(safe-area-inset-bottom))] md:bottom-4 md:left-1/2 md:-translate-x-1/2 md:rounded-[14px]"
    >
      {WORKSPACES.map((w) => {
        const Icon = ICONS[w.id];
        const active = w.id === current;
        return (
          <button
            key={w.id}
            type="button"
            aria-current={active ? 'page' : undefined}
            onClick={() => {
              if (active) return;
              tick('detent');
              setWorkspace(w.id);
            }}
            className={`relative flex h-11 items-center justify-center gap-2 rounded-[10px] px-3 transition-colors max-md:flex-1 max-md:flex-col max-md:gap-0.5 max-md:px-1 ${active ? 'text-ink' : 'text-ink-3 hover:text-ink-2'}`}
          >
            {active && <motion.span layoutId="dock-active" className="absolute inset-0 rounded-[10px] border border-line-2 bg-raise" transition={{ type: 'spring', stiffness: 480, damping: 38 }} />}
            <Icon size={17} className="relative" style={active ? { color: 'var(--cyan)' } : undefined} />
            <span className="relative text-[13px] font-medium whitespace-nowrap max-md:text-[11px]">{w.name}</span>
            <span className="kbd relative max-lg:hidden">{w.key}</span>
          </button>
        );
      })}
    </nav>
  );
}
