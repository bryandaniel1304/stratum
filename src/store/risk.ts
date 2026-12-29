/** Stress matrix state: macro shocks and Monte Carlo VaR on the Strategy position. */
import { create } from 'zustand';
import { jumpVariance, type HestonJumpParams } from '../quant/heston';
import { REGIMES } from '../quant/regimes';
import { MACRO_SHOCKS, type MacroShock, type VarResult } from '../quant/risk';
import type { MarketSnapshot } from '../quant/types';
import { RiskRunner } from '../workers/client';
import { useStrategy } from './strategy';
import { useMarket } from './market';
import { valuationInput } from './valuation';

export type ShockId = MacroShock['id'];

interface RiskState {
  shocks: ShockId[];
  horizonDays: number;
  paths: number;
  account: number;
  result: VarResult | null;
  status: 'idle' | 'running' | 'done' | 'error';
  error: string | null;
  toggleShock: (id: ShockId) => void;
  clearShocks: () => void;
  setHorizon: (d: number) => void;
  setAccount: (a: number) => void;
  runVar: () => Promise<void>;
}

const runner = new RiskRunner();

/** Real-world dynamics for the VaR paths: the regime's Heston model, rescaled to the live ATM vol. */
export function varModel(snapshot: MarketSnapshot): { v0: number; heston: HestonJumpParams; drift: number } {
  const spec = REGIMES[snapshot.regime ?? 'calm'];
  const front = snapshot.expiries.find((e) => e.dte >= 7) ?? snapshot.expiries[0];
  const atm = front?.atmIv ?? 0.2;
  if (snapshot.regime) {
    const v0 = Math.max((atm * atm) / spec.vrp - jumpVariance(spec.heston), 0.002);
    return { v0, heston: spec.heston, drift: spec.drift };
  }
  const v = Math.max((atm * atm) / spec.vrp - jumpVariance(spec.heston), 0.01);
  const scale = Math.sqrt(v / spec.heston.theta);
  return { v0: v, heston: { ...spec.heston, theta: v, xi: spec.heston.xi * scale }, drift: 0 };
}

export const useRisk = create<RiskState>()((set, get) => ({
  shocks: [],
  horizonDays: 10,
  paths: 20_000,
  account: 250_000,
  result: null,
  status: 'idle',
  error: null,
  toggleShock: (id) => set((s) => ({ shocks: s.shocks.includes(id) ? s.shocks.filter((x) => x !== id) : [...s.shocks, id] })),
  clearShocks: () => set({ shocks: [] }),
  setHorizon: (horizonDays) => set({ horizonDays }),
  setAccount: (account) => set({ account }),
  runVar: async () => {
    const snap = useMarket.getState().snapshot;
    const legs = useStrategy.getState().legs;
    if (!snap || !legs.length) {
      set({ result: null, status: 'idle' });
      return;
    }
    set({ status: 'running', error: null });
    const model = varModel(snap);
    try {
      const result = await runner.monteCarlo([...legs], valuationInput(snap, legs), {
        horizonDays: get().horizonDays,
        paths: get().paths,
        seed: 7,
        v0: model.v0,
        heston: model.heston,
        drift: model.drift,
      });
      set({ result, status: 'done' });
    } catch (e) {
      set({ status: 'error', error: e instanceof Error ? e.message : String(e) });
    }
  },
}));

export function activeShocks(ids: readonly ShockId[]): MacroShock[] {
  return MACRO_SHOCKS.filter((m) => ids.includes(m.id));
}
