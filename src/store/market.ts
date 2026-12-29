/** Live market state streamed from the market worker, plus the controls that steer it. */
import { create } from 'zustand';
import type { DeribitCurrency } from '../feeds/deribit';
import { REGIME_CONVENTION } from '../feeds/synthetic';
import type { CsvRow } from '../quant/csv';
import type { DealerConvention, PositioningReport } from '../quant/positioning';
import type { SurfaceLayer, SurfaceMesh } from '../quant/surfaceMesh';
import { NO_SHOCK, type SurfaceShock } from '../quant/svi';
import type { FittedSurface, MarketSnapshot, RegimeId, SpeedSetting, TapeTrade } from '../quant/types';
import type { FeedInfo, FramePerf, MarketCommand, MarketEvent } from '../workers/protocol';
import { toast } from './toasts';

const TAPE_MAX = 300;

let sender: ((cmd: MarketCommand) => void) | null = null;

/** The worker bridge registers its `send` here; the store stays worker-agnostic. */
export function bindMarketSender(fn: ((cmd: MarketCommand) => void) | null): void {
  sender = fn;
}

function send(cmd: MarketCommand): void {
  sender?.(cmd);
}

export interface MarketState {
  snapshot: MarketSnapshot | null;
  surface: FittedSurface | null;
  positioning: PositioningReport | null;
  mesh: SurfaceMesh | null;
  /** Newest first. */
  tape: TapeTrade[];
  feed: FeedInfo;
  perf: FramePerf | null;
  source: 'synthetic' | 'deribit' | 'csv';
  currency: DeribitCurrency;
  regime: RegimeId;
  speed: SpeedSetting;
  resumeSpeed: Exclude<SpeedSetting, 0>;
  convention: DealerConvention;
  layer: SurfaceLayer;
  shock: SurfaceShock;
  seed: number;
  ingest: (e: MarketEvent) => void;
  setSource: (source: 'synthetic' | 'deribit', currency?: DeribitCurrency) => void;
  setRegime: (regime: RegimeId) => void;
  setSpeed: (speed: SpeedSetting) => void;
  togglePause: () => void;
  stepOnce: () => void;
  triggerEvent: () => void;
  setConvention: (c: DealerConvention) => void;
  setLayer: (l: SurfaceLayer) => void;
  setShock: (patch: Partial<SurfaceShock>) => void;
  resetShock: (key?: keyof SurfaceShock) => void;
  loadCsv: (rows: CsvRow[], label: string) => void;
  reseed: (seed: number) => void;
}

function prependTape(old: TapeTrade[], fresh: TapeTrade[]): TapeTrade[] {
  if (!fresh.length) return old;
  return [...[...fresh].reverse(), ...old].slice(0, TAPE_MAX);
}

export const useMarket = create<MarketState>()((set, get) => ({
  snapshot: null,
  surface: null,
  positioning: null,
  mesh: null,
  tape: [],
  feed: { source: 'synthetic', status: 'connecting', message: 'Starting', latencyMs: null, updatedAt: 0 },
  perf: null,
  source: 'synthetic',
  currency: 'BTC',
  regime: 'calm',
  speed: 1,
  resumeSpeed: 1,
  convention: 'classic',
  layer: 'svi',
  shock: NO_SHOCK,
  seed: 20_261_215,

  ingest: (e) => {
    switch (e.type) {
      case 'frame': {
        const prev = get().snapshot;
        const universeChanged = !prev || prev.source !== e.snapshot.source || prev.underlying !== e.snapshot.underlying;
        set({
          snapshot: e.snapshot,
          surface: e.surface,
          positioning: e.positioning,
          mesh: e.mesh,
          tape: prependTape(universeChanged ? [] : get().tape, e.tape),
          feed: e.feed,
          perf: e.perf,
        });
        for (const n of e.notices) toast(n);
        break;
      }
      case 'mesh':
        set(e.positioning ? { mesh: e.mesh, positioning: e.positioning } : { mesh: e.mesh });
        break;
      case 'tape':
        set({ tape: prependTape(get().tape, e.tape) });
        break;
      case 'feed':
        set({ feed: e.feed });
        break;
      case 'notice':
        toast(e.message);
        break;
      case 'error':
        toast(e.message, 'negative');
        break;
    }
  },
  setSource: (source, currency) => {
    const ccy = currency ?? get().currency;
    set({ source, currency: ccy, tape: [] });
    send({ type: 'setSource', source, currency: ccy });
  },
  setRegime: (regime) => {
    set({ regime, convention: REGIME_CONVENTION[regime] });
    send({ type: 'setRegime', regime });
  },
  setSpeed: (speed) => {
    set(speed > 0 ? { speed, resumeSpeed: speed as Exclude<SpeedSetting, 0> } : { speed });
    send({ type: 'setSpeed', speed });
  },
  togglePause: () => {
    const { speed, resumeSpeed, setSpeed } = get();
    setSpeed(speed > 0 ? 0 : resumeSpeed);
  },
  stepOnce: () => send({ type: 'step' }),
  triggerEvent: () => send({ type: 'triggerEvent' }),
  setConvention: (convention) => {
    set({ convention });
    send({ type: 'setConvention', convention });
  },
  setLayer: (layer) => {
    set({ layer });
    send({ type: 'setLayer', layer });
  },
  setShock: (patch) => {
    const shock = { ...get().shock, ...patch };
    set({ shock });
    send({ type: 'setShock', shock });
  },
  resetShock: (key) => {
    const shock = key ? { ...get().shock, [key]: NO_SHOCK[key] } : NO_SHOCK;
    set({ shock });
    send({ type: 'setShock', shock });
  },
  loadCsv: (rows, label) => {
    set({ source: 'csv', tape: [] });
    send({ type: 'loadCsv', rows, label });
  },
  reseed: (seed) => {
    set({ seed });
    send({ type: 'reseed', seed });
  },
}));
