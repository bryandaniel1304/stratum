import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import { Suspense, lazy, useEffect, type ComponentType } from 'react';
import { FilePickers } from './app/FilePickers';
import { tick } from './audio/tactileSound';
import { CommandPalette } from './components/CommandPalette';
import { Dock } from './components/Dock';
import { Toaster } from './components/Toaster';
import { TopBar } from './components/TopBar';
import { useAlgo } from './store/algo';
import { useMarket } from './store/market';
import { WORKSPACES, useUi, type Workspace } from './store/ui';
import { SurfaceWorkspace } from './workspaces/SurfaceWorkspace';

const StrategyWorkspace = lazy(() => import('./workspaces/StrategyWorkspace').then((m) => ({ default: m.StrategyWorkspace })));
const FlowWorkspace = lazy(() => import('./workspaces/FlowWorkspace').then((m) => ({ default: m.FlowWorkspace })));
const AlgoWorkspace = lazy(() => import('./workspaces/AlgoWorkspace').then((m) => ({ default: m.AlgoWorkspace })));
const StressWorkspace = lazy(() => import('./workspaces/StressWorkspace').then((m) => ({ default: m.StressWorkspace })));

const VIEWS: Record<Workspace, ComponentType> = {
  surface: SurfaceWorkspace,
  strategy: StrategyWorkspace,
  flow: FlowWorkspace,
  algo: AlgoWorkspace,
  stress: StressWorkspace,
};

const TYPING = 'input, textarea, select, [contenteditable="true"]';
const OWNS_SPACE = 'button, a[href], summary, [role="slider"], [role="radio"], [role="switch"], [role="option"], [role="checkbox"]';

/** Global keys: ⌘K palette, 1–5 workspaces, Space pause/resume, Esc unpins the surface slice. */
function useShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const ui = useUi.getState();
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        ui.setPaletteOpen(!ui.paletteOpen);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && ui.workspace === 'algo') {
        e.preventDefault();
        void useAlgo.getState().run();
        return;
      }
      if (ui.paletteOpen || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest(TYPING)) return;
      const w = WORKSPACES.find((x) => x.key === e.key);
      if (w) {
        e.preventDefault();
        if (w.id !== ui.workspace) {
          tick('detent');
          ui.setWorkspace(w.id);
        }
        return;
      }
      if (e.code === 'Space' || e.key === ' ') {
        if (target?.closest(OWNS_SPACE)) return;
        e.preventDefault();
        tick('press');
        useMarket.getState().togglePause();
        return;
      }
      if (e.key === 'Escape' && ui.focusExpiry) ui.setFocusExpiry(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

function WorkspaceFallback() {
  return (
    <div className="ws">
      <div className="slab flex h-[50vh] items-center justify-center text-[13px] text-ink-3">Loading workspace</div>
    </div>
  );
}

export function App() {
  useShortcuts();
  const workspace = useUi((s) => s.workspace);
  const View = VIEWS[workspace];
  const name = WORKSPACES.find((w) => w.id === workspace)?.name ?? '';
  useEffect(() => {
    document.title = `${name} · STRATUM`;
  }, [name]);
  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-dvh flex-col overflow-hidden bg-bg text-ink">
        <a href="#workspace" className="skip-link">
          Skip to workspace
        </a>
        <TopBar />
        <main id="workspace" tabIndex={-1} aria-label={`${name} workspace`} className="relative min-h-0 flex-1 overflow-y-auto outline-none">
          <h1 className="sr-only">{`${name}, STRATUM`}</h1>
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={workspace}
              className="lg:h-full"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4, transition: { duration: 0.1 } }}
              transition={{ type: 'spring', stiffness: 400, damping: 38 }}
            >
              <Suspense fallback={<WorkspaceFallback />}>
                <View />
              </Suspense>
            </motion.div>
          </AnimatePresence>
        </main>
        <Dock />
        <CommandPalette />
        <Toaster />
        <FilePickers />
      </div>
    </MotionConfig>
  );
}
