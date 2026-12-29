/** Theme colors resolved from CSS variables, for SVG, canvas and WebGL. */
import { useMemo } from 'react';
import { useUi } from '../store/ui';

export interface Palette {
  bg: string;
  panel: string;
  raise: string;
  ink: string;
  ink2: string;
  ink3: string;
  line: string;
  line2: string;
  cyan: string;
  amber: string;
  emerald: string;
  crimson: string;
  violet: string;
  surfaceLo: string;
  surfaceMid: string;
  surfaceHi: string;
  dark: boolean;
}

const FALLBACK: Palette = {
  bg: '#07080a',
  panel: '#0e1014',
  raise: '#1b1f29',
  ink: '#e8eaee',
  ink2: '#a3a9b5',
  ink3: '#7c8391',
  line: 'rgba(255,255,255,0.06)',
  line2: 'rgba(255,255,255,0.12)',
  cyan: '#6fe3f5',
  amber: '#ff9f43',
  emerald: '#34d399',
  crimson: '#f43f5e',
  violet: '#a78bfa',
  surfaceLo: '#1d3b57',
  surfaceMid: '#6fe3f5',
  surfaceHi: '#ff9f43',
  dark: true,
};

export function readPalette(): Palette {
  if (typeof document === 'undefined') return FALLBACK;
  const cs = getComputedStyle(document.documentElement);
  const v = (name: string, fb: string): string => cs.getPropertyValue(name).trim() || fb;
  return {
    bg: v('--bg', FALLBACK.bg),
    panel: v('--panel', FALLBACK.panel),
    raise: v('--raise', FALLBACK.raise),
    ink: v('--ink', FALLBACK.ink),
    ink2: v('--ink-2', FALLBACK.ink2),
    ink3: v('--ink-3', FALLBACK.ink3),
    line: v('--line', FALLBACK.line),
    line2: v('--line-2', FALLBACK.line2),
    cyan: v('--cyan', FALLBACK.cyan),
    amber: v('--amber', FALLBACK.amber),
    emerald: v('--emerald', FALLBACK.emerald),
    crimson: v('--crimson', FALLBACK.crimson),
    violet: v('--violet', FALLBACK.violet),
    surfaceLo: v('--surface-lo', FALLBACK.surfaceLo),
    surfaceMid: v('--surface-mid', FALLBACK.surfaceMid),
    surfaceHi: v('--surface-hi', FALLBACK.surfaceHi),
    dark: document.documentElement.dataset.theme !== 'alabaster',
  };
}

export function usePalette(): Palette {
  const theme = useUi((s) => s.theme);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => readPalette(), [theme]);
}
