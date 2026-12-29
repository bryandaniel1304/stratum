/**
 * App startup: spawns the market worker, wires it to the stores, restores
 * preferences from IndexedDB and keeps them saved.
 */
import { REGIME_ORDER } from '../quant/regimes';
import { SURFACE_LAYERS } from '../quant/surfaceMesh';
import { CONVENTIONS, type DealerConvention } from '../quant/positioning';
import type { SpeedSetting } from '../quant/types';
import { connectMarketWorker } from '../workers/client';
import { setSoundMuted } from '../audio/tactileSound';
import { useAlgo } from './algo';
import { loadPrefs, savePref } from './db';
import { isLeg } from './exchange';
import { bindMarketSender, useMarket } from './market';
import { useStrategy } from './strategy';
import { toast } from './toasts';
import { useUi, WORKSPACES } from './ui';

let started = false;

const oneOf = <T extends string | number>(x: unknown, list: readonly T[]): x is T => list.includes(x as T);
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

function applyPrefs(prefs: Record<string, unknown>): void {
  const m = prefs.market;
  if (isObj(m)) {
    const patch: Partial<ReturnType<typeof useMarket.getState>> = {};
    if (oneOf(m.regime, REGIME_ORDER)) patch.regime = m.regime;
    if (oneOf(m.speed, [0, 1, 5, 20] as SpeedSetting[])) patch.speed = m.speed;
    if (oneOf(m.convention, Object.keys(CONVENTIONS) as DealerConvention[])) patch.convention = m.convention;
    if (oneOf(m.layer, SURFACE_LAYERS.map((l) => l.id))) patch.layer = m.layer;
    if (oneOf(m.source, ['synthetic', 'deribit'] as const)) patch.source = m.source;
    if (oneOf(m.currency, ['BTC', 'ETH'] as const)) patch.currency = m.currency;
    useMarket.setState(patch);
  }
  const u = prefs.ui;
  if (isObj(u)) {
    const ui = useUi.getState();
    if (u.theme === 'obsidian' || u.theme === 'alabaster') ui.setTheme(u.theme);
    if (typeof u.muted === 'boolean') ui.setMuted(u.muted);
    if (oneOf(u.workspace, WORKSPACES.map((w) => w.id))) ui.setWorkspace(u.workspace);
    if (typeof u.showArb === 'boolean') ui.setShowArb(u.showArb);
    if (typeof u.showPoints === 'boolean') ui.setShowPoints(u.showPoints);
  }
  // The working position survives a reload; legs that have since expired are dropped.
  const b = prefs.book;
  if (isObj(b) && typeof b.underlying === 'string' && Array.isArray(b.legs)) {
    const now = Date.now();
    const legs = b.legs.filter(isLeg).filter((l) => l.expiryMs > now);
    if (legs.length) useStrategy.setState({ legs, underlying: b.underlying });
  }
}

function persistPrefs(): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const save = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const m = useMarket.getState();
      const u = useUi.getState();
      void savePref('market', { regime: m.regime, speed: m.speed, convention: m.convention, layer: m.layer, source: m.source === 'csv' ? 'synthetic' : m.source, currency: m.currency });
      void savePref('ui', { theme: u.theme, muted: u.muted, workspace: u.workspace, showArb: u.showArb, showPoints: u.showPoints });
      const st = useStrategy.getState();
      void savePref('book', { underlying: st.underlying, legs: st.legs });
    }, 400);
  };
  useMarket.subscribe((s, p) => {
    if (s.regime !== p.regime || s.speed !== p.speed || s.convention !== p.convention || s.layer !== p.layer || s.source !== p.source || s.currency !== p.currency) save();
  });
  useUi.subscribe((s, p) => {
    if (s.theme !== p.theme || s.muted !== p.muted || s.workspace !== p.workspace || s.showArb !== p.showArb || s.showPoints !== p.showPoints) save();
  });
  useStrategy.subscribe((s, p) => {
    if (s.legs !== p.legs || s.underlying !== p.underlying) save();
  });
}

export function startStratum(): void {
  if (started) return;
  started = true;
  const link = connectMarketWorker((e) => useMarket.getState().ingest(e));
  bindMarketSender(link.send);
  setSoundMuted(useUi.getState().muted);
  useUi.subscribe((s, p) => {
    if (s.muted !== p.muted) setSoundMuted(s.muted);
  });
  // A position belongs to one underlying: clear it when the market switches.
  useMarket.subscribe((s, p) => {
    const u = s.snapshot?.underlying;
    if (!u || u === p.snapshot?.underlying) return;
    const st = useStrategy.getState();
    if (st.legs.length && st.underlying !== u) {
      st.clear();
      toast(`Position cleared: the market switched to ${u}.`);
    }
  });
  void (async () => {
    applyPrefs(await loadPrefs());
    const m = useMarket.getState();
    link.send({
      type: 'init',
      init: { seed: m.seed, regime: m.regime, speed: m.speed, convention: m.convention, layer: m.layer, source: m.source === 'csv' ? 'synthetic' : m.source, currency: m.currency },
    });
    persistPrefs();
    void useAlgo.getState().hydrate();
    void useStrategy.getState().refreshPortfolios();
  })();
}
