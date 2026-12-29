/** Shared data contracts between the quant engine, feeds, workers and UI. */
import type { OptionRight } from './bsm';
import type { SviParams, SviSlice } from './svi';

export type { OptionRight } from './bsm';

export const MS_PER_YEAR = 365 * 24 * 3600 * 1000;
export const MS_PER_DAY = 24 * 3600 * 1000;

export type FeedSource = 'synthetic' | 'deribit' | 'csv';
export type FeedStatus = 'live' | 'connecting' | 'paused' | 'fallback' | 'offline' | 'static';
export type RegimeId = 'calm' | 'squeeze' | 'volmageddon' | 'earnings' | 'fomc';
export type SpeedSetting = 0 | 1 | 5 | 20;

export interface OptionQuote {
  id: string;
  expiryId: string;
  strike: number;
  right: OptionRight;
  bid: number;
  ask: number;
  mark: number;
  /** Mark implied volatility (decimal). */
  iv: number;
  oi: number;
  volume: number;
  delta: number;
  gamma: number;
  /** per 1.00 vol */
  vega: number;
  thetaDay: number;
  vanna: number;
  /** ∂Δ/∂t per year */
  charm: number;
}

export interface ExpirySlice {
  id: string;
  label: string;
  expiryMs: number;
  /** Years to expiry. */
  T: number;
  dte: number;
  forward: number;
  /** Discount rate applicable to this expiry (Black-76 for coin-margined feeds uses 0). */
  r: number;
  q: number;
  strikes: number[];
  quotes: OptionQuote[];
  atmIv: number;
  zeroDte: boolean;
}

export interface MarketEvent {
  label: string;
  atMs: number;
}

export interface MarketSnapshot {
  seq: number;
  /** Market clock (ms since epoch). */
  t: number;
  source: FeedSource;
  underlying: string;
  spot: number;
  r: number;
  q: number;
  /** Contract multiplier (100 for the synthetic index, 1 for Deribit coin options). */
  multiplier: number;
  expiries: ExpirySlice[];
  regime: RegimeId | null;
  realizedVol: number;
  nextEvent: MarketEvent | null;
  sessionOpen: boolean;
}

export type TradeFlag = 'block' | 'sweep' | 'unusual' | 'opening';

export interface TapeTrade {
  id: string;
  t: number;
  instrument: string;
  expiryId: string;
  expiryLabel: string;
  dte: number;
  strike: number;
  right: OptionRight;
  side: 'buy' | 'sell';
  size: number;
  price: number;
  iv: number;
  /** Trade IV minus fitted surface IV at the same point (vol points, decimal). */
  ivEdge: number;
  premium: number;
  spot: number;
  aggressor: 'ask' | 'bid' | 'mid';
  flags: TradeFlag[];
}

export interface SliceDiagnostics {
  id: string;
  T: number;
  dte: number;
  label: string;
  forward: number;
  params: SviParams;
  rmseVol: number;
  butterflyFree: boolean;
  minG: number;
  /** k positions with g(k) < 0 */
  butterflyK: number[];
  points: number;
}

export interface FittedSurface {
  seq: number;
  slices: SviSlice[];
  diagnostics: SliceDiagnostics[];
  calendarViolations: { k: number; T1: number; T2: number; dw: number }[];
  fitMs: number;
}
