/** The position being built in the Strategy workspace (also the book the Stress matrix shocks). */
import { create } from 'zustand';
import { buildTemplate, makeLeg, TEMPLATES, type GreekKey, type Leg, type TemplateId } from '../quant/portfolio';
import type { OptionRight, TapeTrade } from '../quant/types';
import { db, newId, safe, type SavedPortfolio } from './db';
import { useMarket } from './market';
import { toast } from './toasts';

export type PayoffView = 'pnl' | GreekKey;

interface StrategyState {
  legs: Leg[];
  underlying: string | null;
  daysForward: number;
  /** Absolute IV shift applied to every leg (0.05 = +5 vol points). */
  ivShift: number;
  view: PayoffView;
  portfolios: SavedPortfolio[];
  addLeg: (expiryId: string, strike: number, right: OptionRight, qty: number) => void;
  setQty: (id: string, qty: number) => void;
  removeLeg: (id: string) => void;
  clear: () => void;
  applyTemplate: (id: TemplateId, contracts?: number) => void;
  mirror: (t: TapeTrade) => void;
  setDaysForward: (d: number) => void;
  setIvShift: (v: number) => void;
  setView: (v: PayoffView) => void;
  refreshPortfolios: () => Promise<void>;
  savePortfolio: (name: string) => Promise<void>;
  loadPortfolio: (id: string) => void;
  deletePortfolio: (id: string) => Promise<void>;
}

export const useStrategy = create<StrategyState>()((set, get) => ({
  legs: [],
  underlying: null,
  daysForward: 0,
  ivShift: 0,
  view: 'pnl',
  portfolios: [],

  addLeg: (expiryId, strike, right, qty) => {
    const snap = useMarket.getState().snapshot;
    const e = snap?.expiries.find((x) => x.id === expiryId);
    if (!snap || !e) return;
    const { legs, underlying } = get();
    const base = underlying === snap.underlying ? legs : [];
    const same = base.find((l) => l.expiryId === expiryId && l.strike === strike && l.right === right);
    if (same) {
      const q = same.qty + qty;
      set({ legs: q === 0 ? base.filter((l) => l !== same) : base.map((l) => (l === same ? { ...l, qty: q } : l)), underlying: snap.underlying });
      return;
    }
    const leg = makeLeg(snap, e, strike, right, qty);
    if (leg) set({ legs: [...base, leg], underlying: snap.underlying });
  },
  setQty: (id, qty) => set((s) => ({ legs: qty === 0 ? s.legs.filter((l) => l.id !== id) : s.legs.map((l) => (l.id === id ? { ...l, qty } : l)) })),
  removeLeg: (id) => set((s) => ({ legs: s.legs.filter((l) => l.id !== id) })),
  clear: () => set({ legs: [], daysForward: 0, ivShift: 0 }),
  applyTemplate: (id, contracts = 1) => {
    const snap = useMarket.getState().snapshot;
    if (!snap) return;
    const legs = buildTemplate(id, snap, contracts);
    const name = TEMPLATES.find((t) => t.id === id)?.name ?? id;
    if (!legs.length) {
      toast(`${name} needs an expiry this market does not list. Try a 0DTE regime.`, 'warning');
      return;
    }
    set({ legs, underlying: snap.underlying, daysForward: 0, ivShift: 0 });
    toast(`${name} loaded`);
  },
  mirror: (t) => {
    get().addLeg(t.expiryId, t.strike, t.right, t.side === 'buy' ? 1 : -1);
    toast(`Mirrored ${t.side === 'buy' ? 'long' : 'short'} ${t.instrument}`);
  },
  setDaysForward: (daysForward) => set({ daysForward }),
  setIvShift: (ivShift) => set({ ivShift }),
  setView: (view) => set({ view }),
  refreshPortfolios: async () => {
    const portfolios = await safe(() => db.portfolios.orderBy('updatedAt').reverse().toArray(), [] as SavedPortfolio[]);
    set({ portfolios });
  },
  savePortfolio: async (name) => {
    const { legs, underlying } = get();
    if (!legs.length || !underlying) return;
    const now = Date.now();
    await safe(() => db.portfolios.put({ id: newId('pf'), name, underlying, legs, createdAt: now, updatedAt: now }), '');
    await get().refreshPortfolios();
    toast(`Saved “${name}”`, 'positive');
  },
  loadPortfolio: (id) => {
    const p = get().portfolios.find((x) => x.id === id);
    if (!p) return;
    const snap = useMarket.getState().snapshot;
    if (snap && snap.underlying !== p.underlying) {
      toast(`“${p.name}” was built on ${p.underlying}; the market now shows ${snap.underlying}.`, 'warning');
      return;
    }
    set({ legs: p.legs, underlying: p.underlying, daysForward: 0, ivShift: 0 });
  },
  deletePortfolio: async (id) => {
    await safe(() => db.portfolios.delete(id), undefined);
    await get().refreshPortfolios();
  },
}));
