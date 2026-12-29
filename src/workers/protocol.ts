/** Typed messages between the UI thread and the workers. */
import type { DeribitCurrency } from '../feeds/deribit';
import type { BacktestConfig, BacktestResult } from '../quant/backtester';
import type { CsvRow } from '../quant/csv';
import type { Leg } from '../quant/portfolio';
import type { DealerConvention, PositioningReport } from '../quant/positioning';
import type { VarOptions, VarResult } from '../quant/risk';
import type { SurfaceMesh, SurfaceLayer } from '../quant/surfaceMesh';
import type { SurfaceShock } from '../quant/svi';
import type { FeedSource, FeedStatus, FittedSurface, MarketSnapshot, RegimeId, SpeedSetting, TapeTrade } from '../quant/types';

// ───────────────────────── Market worker ─────────────────────────

export interface MarketInit {
  seed: number;
  regime: RegimeId;
  speed: SpeedSetting;
  convention: DealerConvention;
  layer: SurfaceLayer;
  source: 'synthetic' | 'deribit';
  currency: DeribitCurrency;
}

export type MarketCommand =
  | { type: 'init'; init: MarketInit }
  | { type: 'setSource'; source: 'synthetic' | 'deribit'; currency: DeribitCurrency }
  | { type: 'setRegime'; regime: RegimeId }
  | { type: 'setSpeed'; speed: SpeedSetting }
  | { type: 'step' }
  | { type: 'triggerEvent' }
  | { type: 'reseed'; seed: number }
  | { type: 'setConvention'; convention: DealerConvention }
  | { type: 'setLayer'; layer: SurfaceLayer }
  | { type: 'setShock'; shock: SurfaceShock }
  | { type: 'loadCsv'; rows: CsvRow[]; label: string };

export interface FeedInfo {
  source: FeedSource;
  status: FeedStatus;
  message: string;
  latencyMs: number | null;
  /** Wall-clock time of the last snapshot. */
  updatedAt: number;
}

export interface FramePerf {
  feedMs: number;
  fitMs: number;
  positioningMs: number;
  meshMs: number;
}

export type MarketEvent =
  | {
      type: 'frame';
      snapshot: MarketSnapshot;
      surface: FittedSurface;
      positioning: PositioningReport;
      mesh: SurfaceMesh | null;
      tape: TapeTrade[];
      feed: FeedInfo;
      perf: FramePerf;
      notices: string[];
    }
  | { type: 'mesh'; mesh: SurfaceMesh | null; positioning: PositioningReport | null }
  | { type: 'tape'; tape: TapeTrade[] }
  | { type: 'feed'; feed: FeedInfo }
  | { type: 'notice'; message: string }
  | { type: 'error'; message: string };

// ───────────────────────── Backtest worker ─────────────────────────

export type BacktestCommand = { type: 'run'; id: number; cfg: BacktestConfig };
export type BacktestEvent = { type: 'result'; id: number; result: BacktestResult } | { type: 'error'; id: number; message: string };

// ───────────────────────── Risk worker ─────────────────────────

export interface ValuationInput {
  spot: number;
  r: number;
  q: number;
  nowMs: number;
  /** Current IV per leg id (sticky strike). */
  ivs: Record<string, number>;
}

export type RiskCommand = { type: 'var'; id: number; legs: Leg[]; ctx: ValuationInput; opts: VarOptions };
export type RiskEvent = { type: 'var'; id: number; result: VarResult } | { type: 'error'; id: number; message: string };
