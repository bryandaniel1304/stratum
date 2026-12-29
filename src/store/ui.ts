/** View state: workspace, theme, sound, palette and surface hover. */
import { create } from 'zustand';

export type Workspace = 'surface' | 'strategy' | 'flow' | 'algo' | 'stress';

export const WORKSPACES: { id: Workspace; name: string; key: string }[] = [
  { id: 'surface', name: 'Surface', key: '1' },
  { id: 'strategy', name: 'Strategy', key: '2' },
  { id: 'flow', name: 'GEX & flow', key: '3' },
  { id: 'algo', name: 'Algo lab', key: '4' },
  { id: 'stress', name: 'Stress', key: '5' },
];

export type Theme = 'obsidian' | 'alabaster';

export interface SurfaceHover {
  i: number;
  j: number;
  strike: number;
  T: number;
  expiryId: string;
  expiryLabel: string;
  iv: number;
  value: number;
  arb: boolean;
}

interface UiState {
  workspace: Workspace;
  theme: Theme;
  muted: boolean;
  paletteOpen: boolean;
  showArb: boolean;
  showPoints: boolean;
  hover: SurfaceHover | null;
  focusExpiry: string | null;
  setWorkspace: (w: Workspace) => void;
  setTheme: (t: Theme) => void;
  toggleTheme: () => void;
  setMuted: (m: boolean) => void;
  setPaletteOpen: (open: boolean) => void;
  setShowArb: (on: boolean) => void;
  setShowPoints: (on: boolean) => void;
  setHover: (h: SurfaceHover | null) => void;
  setFocusExpiry: (id: string | null) => void;
}

function applyTheme(t: Theme): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = t;
  try {
    localStorage.setItem('stratum.theme', t);
  } catch {
    // Storage blocked: the theme still applies for this session.
  }
}

function initialTheme(): Theme {
  if (typeof document === 'undefined') return 'obsidian';
  return document.documentElement.dataset.theme === 'alabaster' ? 'alabaster' : 'obsidian';
}

export const useUi = create<UiState>()((set, get) => ({
  workspace: 'surface',
  theme: initialTheme(),
  muted: false,
  paletteOpen: false,
  showArb: true,
  showPoints: true,
  hover: null,
  focusExpiry: null,
  setWorkspace: (workspace) => set({ workspace }),
  setTheme: (theme) => {
    applyTheme(theme);
    set({ theme });
  },
  toggleTheme: () => get().setTheme(get().theme === 'obsidian' ? 'alabaster' : 'obsidian'),
  setMuted: (muted) => set({ muted }),
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  setShowArb: (showArb) => set({ showArb }),
  setShowPoints: (showPoints) => set({ showPoints }),
  setHover: (hover) => set({ hover }),
  setFocusExpiry: (focusExpiry) => set({ focusExpiry }),
}));
