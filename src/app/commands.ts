import { MACRO_SHOCKS } from '../quant/risk';
import { REGIME_ORDER, REGIMES } from '../quant/regimes';
import { STRATEGIES } from '../quant/strategies';
import { SURFACE_LAYERS } from '../quant/surfaceMesh';
import { TEMPLATES } from '../quant/portfolio';
import { randomSeed } from '../components/MarketMenu';
import { useAlgo } from '../store/algo';
import { useMarket } from '../store/market';
import { useRisk } from '../store/risk';
import { useStrategy } from '../store/strategy';
import { WORKSPACES, useUi } from '../store/ui';
import { downloadExampleCsv, exportWorkspace, pickFile } from './actions';

export interface Command {
  id: string;
  group: string;
  label: string;
  detail?: string;
  /** Extra search terms, never shown. */
  keywords?: string;
  keys?: string;
  run: () => void;
}

/** Every palette command, labelled for the current state (built when the palette opens). */
export function buildCommands(): Command[] {
  const m = useMarket.getState();
  const ui = useUi.getState();
  const st = useStrategy.getState();
  const algo = useAlgo.getState();
  const risk = useRisk.getState();
  const go = (w: Parameters<typeof ui.setWorkspace>[0]): void => ui.setWorkspace(w);
  const out: Command[] = [];

  for (const w of WORKSPACES) out.push({ id: `ws-${w.id}`, group: 'Go to', label: w.name, keys: w.key, run: () => go(w.id) });

  out.push({ id: 'pause', group: 'Feed', label: m.speed === 0 ? 'Resume feed' : 'Pause feed', keys: 'Space', run: () => m.togglePause() });
  for (const s of [1, 5, 20] as const) out.push({ id: `speed-${s}`, group: 'Feed', label: `Simulation speed ${s}×`, run: () => m.setSpeed(s) });
  out.push({ id: 'step', group: 'Feed', label: 'Advance one tick', run: () => m.stepOnce() });
  out.push({ id: 'src-syn', group: 'Feed', label: 'Use the synthetic market', run: () => m.setSource('synthetic') });
  out.push({ id: 'src-btc', group: 'Feed', label: 'Connect Deribit BTC', detail: 'Public WebSocket, no key', run: () => m.setSource('deribit', 'BTC') });
  out.push({ id: 'src-eth', group: 'Feed', label: 'Connect Deribit ETH', detail: 'Public WebSocket, no key', run: () => m.setSource('deribit', 'ETH') });
  out.push({ id: 'csv', group: 'Feed', label: 'Import chain CSV…', run: () => pickFile('csv') });
  out.push({ id: 'reseed', group: 'Feed', label: 'Restart with a new seed', run: () => m.reseed(randomSeed()) });
  const ev = m.source === 'synthetic' ? REGIMES[m.regime].event : null;
  if (ev) out.push({ id: 'event', group: 'Feed', label: `Trigger ${ev.label}`, run: () => m.triggerEvent() });

  for (const id of REGIME_ORDER)
    out.push({
      id: `regime-${id}`,
      group: 'Regime',
      label: REGIMES[id].name,
      detail: REGIMES[id].blurb,
      run: () => {
        if (m.source !== 'synthetic') m.setSource('synthetic');
        m.setRegime(id);
      },
    });

  for (const l of SURFACE_LAYERS)
    out.push({
      id: `layer-${l.id}`,
      group: 'Surface',
      label: `Show ${l.name}`,
      run: () => {
        m.setLayer(l.id);
        go('surface');
      },
    });
  out.push({ id: 'arb', group: 'Surface', label: ui.showArb ? 'Hide arbitrage overlay' : 'Show arbitrage overlay', run: () => ui.setShowArb(!ui.showArb) });
  out.push({ id: 'pts', group: 'Surface', label: ui.showPoints ? 'Hide market quotes' : 'Show market quotes', run: () => ui.setShowPoints(!ui.showPoints) });
  out.push({ id: 'unshock', group: 'Surface', label: 'Reset surface dials', run: () => m.resetShock() });

  for (const t of TEMPLATES)
    out.push({
      id: `tpl-${t.id}`,
      group: 'Strategy',
      label: `Build ${t.name}`,
      detail: t.blurb,
      run: () => {
        st.applyTemplate(t.id);
        go('strategy');
      },
    });
  if (st.legs.length) out.push({ id: 'clear', group: 'Strategy', label: 'Clear position', run: () => st.clear() });

  for (const s of STRATEGIES)
    out.push({
      id: `algo-${s.id}`,
      group: 'Algo lab',
      label: `Backtest ${s.short}`,
      detail: s.name,
      run: () => {
        algo.select(s.id);
        go('algo');
        void useAlgo.getState().run();
      },
    });
  out.push({ id: 'run', group: 'Algo lab', label: 'Run backtest', keys: '⌘↵', run: () => void useAlgo.getState().run() });

  for (const sh of MACRO_SHOCKS)
    out.push({
      id: `shock-${sh.id}`,
      group: 'Stress',
      label: `${risk.shocks.includes(sh.id) ? 'Remove' : 'Apply'} ${sh.name}`,
      detail: sh.detail,
      run: () => {
        risk.toggleShock(sh.id);
        go('stress');
      },
    });
  out.push({
    id: 'var',
    group: 'Stress',
    label: 'Run Monte Carlo VaR',
    run: () => {
      go('stress');
      void useRisk.getState().runVar();
    },
  });

  out.push({ id: 'export', group: 'Data', label: 'Export workspace as JSON', run: () => void exportWorkspace() });
  out.push({ id: 'import', group: 'Data', label: 'Import workspace JSON…', run: () => pickFile('json') });
  out.push({ id: 'example', group: 'Data', label: 'Download example chain CSV', run: downloadExampleCsv });
  out.push({ id: 'theme', group: 'View', label: ui.theme === 'obsidian' ? 'Light theme (Alabaster)' : 'Dark theme (Obsidian)', keywords: 'appearance colour color mode dark light', run: () => ui.toggleTheme() });
  out.push({ id: 'mute', group: 'View', label: ui.muted ? 'Unmute control sounds' : 'Mute control sounds', keywords: 'audio sound clicks detents', run: () => ui.setMuted(!ui.muted) });
  return out;
}

const isWordStart = (text: string, i: number): boolean => i === 0 || /[\s(&/,-]/.test(text[i - 1]);

/**
 * Substring matches rank first (word starts highest). Otherwise each query character must either
 * continue the previous match or start a word ("ic" finds Iron condor), so a stray scatter of
 * letters across unrelated words never matches.
 */
export function scoreCommand(c: Command, query: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const text = `${c.label} ${c.group} ${c.detail ?? ''} ${c.keywords ?? ''}`.toLowerCase();
  const at = text.indexOf(q);
  if (at >= 0) return 2000 - at + (isWordStart(text, at) ? 400 : 0) + (at < c.label.length ? 300 : 0);
  let prev = -2;
  let score = 0;
  for (const ch of q) {
    if (ch === ' ') continue;
    let f = -1;
    if (prev >= 0 && text[prev + 1] === ch) f = prev + 1;
    else
      for (let i = prev + 1; i < text.length; i++)
        if (text[i] === ch && isWordStart(text, i)) {
          f = i;
          break;
        }
    if (f < 0) return -1;
    score += f === prev + 1 ? 16 : 10;
    prev = f;
  }
  return score;
}
