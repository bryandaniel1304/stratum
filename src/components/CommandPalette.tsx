import { AnimatePresence, motion } from 'framer-motion';
import { CornerDownLeft, Search } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { buildCommands, scoreCommand, type Command } from '../app/commands';
import { tick } from '../audio/tactileSound';
import { useUi } from '../store/ui';

function PaletteBody({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const commands = useMemo(() => buildCommands(), []);
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const results = useMemo(() => {
    const scored = commands.map((c, i) => ({ c, i, s: scoreCommand(c, query) })).filter((x) => x.s >= 0);
    if (query.trim()) scored.sort((a, b) => b.s - a.s || a.i - b.i);
    return scored.slice(0, 60).map((x) => x.c);
  }, [commands, query]);
  const idx = Math.min(active, Math.max(0, results.length - 1));

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${idx}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [idx]);

  const run = (c: Command | undefined): void => {
    if (!c) return;
    tick('press');
    onClose();
    c.run();
  };

  let lastGroup = '';
  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      initial={{ opacity: 0, y: -10, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -6, scale: 0.99, transition: { duration: 0.12 } }}
      transition={{ type: 'spring', stiffness: 520, damping: 40 }}
      className="glass relative mx-auto mt-[12vh] flex max-h-[min(560px,72vh)] w-[min(640px,calc(100vw-24px))] flex-col overflow-hidden rounded-[14px]"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-2.5 border-b border-line px-4">
        <Search size={16} className="shrink-0 text-ink-3" />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={results.length ? `${listId}-${idx}` : undefined}
          aria-label="Search commands"
          placeholder="Search commands: regimes, layers, templates, backtests"
          className="h-13 min-w-0 flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-ink-3"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, results.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              run(results[idx]);
            } else if (e.key === 'Tab') {
              e.preventDefault();
            }
          }}
        />
        <span className="kbd max-sm:hidden">esc</span>
      </div>
      <ul ref={listRef} id={listId} role="listbox" aria-label="Commands" className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {results.length === 0 && <li className="px-3 py-6 text-center text-[13px] text-ink-3">No command matches “{query}”. Try a regime, layer or template name.</li>}
        {results.map((c, i) => {
          const header = !query.trim() && c.group !== lastGroup;
          lastGroup = c.group;
          return (
            <li key={c.id} role="presentation">
              {header && <div className="label px-2.5 pt-2.5 pb-1">{c.group}</div>}
              <div
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === idx}
                data-index={i}
                onPointerMove={() => setActive(i)}
                onClick={() => run(c)}
                className={`flex min-h-10 cursor-pointer items-center gap-3 rounded-[8px] px-2.5 py-1.5 ${i === idx ? 'bg-raise text-ink' : 'text-ink-2'}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px]">{c.label}</span>
                  {c.detail && <span className="block truncate text-[12px] text-ink-3">{c.detail}</span>}
                </span>
                {query.trim() && <span className="label shrink-0 max-sm:hidden">{c.group}</span>}
                {c.keys && <span className="kbd shrink-0">{c.keys}</span>}
                {i === idx && <CornerDownLeft size={14} className="shrink-0 text-ink-3" />}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="flex items-center gap-4 border-t border-line px-4 py-2 text-[12px] text-ink-3 max-sm:hidden">
        <span>
          <span className="kbd">↑</span> <span className="kbd">↓</span> move
        </span>
        <span>
          <span className="kbd">↵</span> run
        </span>
        <span>
          <span className="kbd">esc</span> close
        </span>
      </div>
    </motion.div>
  );
}

/** ⌘K command palette: every action in the app, searchable. */
export function CommandPalette() {
  const open = useUi((s) => s.paletteOpen);
  const setOpen = useUi((s) => s.setPaletteOpen);
  const restore = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open) {
      restore.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      return;
    }
    restore.current?.focus?.();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="palette"
          className="fixed inset-0 z-50 bg-black/45 px-3 backdrop-blur-[2px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.12 } }}
          onClick={() => setOpen(false)}
        >
          <PaletteBody onClose={() => setOpen(false)} />
        </motion.div>
      )}
    </AnimatePresence>
  );
}
