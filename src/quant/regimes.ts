/** Market regime presets for the synthetic Heston + Merton jump-diffusion engine. */
import type { HestonJumpParams } from './heston';
import type { SsviParams } from './ssvi';
import type { RegimeId } from './types';

export interface RegimeEvent {
  label: string;
  /** Live mode: hours (market clock) from regime activation to the event. */
  inHours: number;
  /** Std-dev of the event's log-return jump; its variance is priced into every expiry after it. */
  sd: number;
  /** Backtests: recurrence in calendar days. */
  everyDays: number;
}

export interface RegimeSpec {
  id: RegimeId;
  name: string;
  blurb: string;
  r: number;
  q: number;
  heston: HestonJumpParams;
  v0: number;
  /** Extra real-world annual drift on top of r − q. */
  drift: number;
  /** Implied variance / expected realized variance (variance risk premium). */
  vrp: number;
  ssvi: SsviParams;
  /** Skew response: Δρ per unit of EMA log-return (drops steepen skew). */
  leverage: number;
  /** Multiplier on ATM variance for sub-day expiries. */
  shortEndBoost: number;
  zeroDte: boolean;
  event: RegimeEvent | null;
  /** Expected option prints per market minute. */
  tapeRate: number;
  /** Probability an option print is a call. */
  callBias: number;
}

export const REGIMES: Record<RegimeId, RegimeSpec> = {
  calm: {
    id: 'calm',
    name: 'Calm carry',
    blurb: 'Low realized vol, steady contango, rich implieds. Short premium gets paid.',
    r: 0.04,
    q: 0.013,
    heston: { kappa: 3, theta: 0.0169, xi: 0.38, rho: -0.72, lambda: 0.2, muJ: -0.035, sigmaJ: 0.025 },
    v0: 0.0144,
    drift: 0.06,
    vrp: 1.22,
    ssvi: { rho: -0.62, eta: 1.0, gamma: 0.45 },
    leverage: 3,
    shortEndBoost: 1,
    zeroDte: false,
    event: null,
    tapeRate: 5,
    callBias: 0.42,
  },
  squeeze: {
    id: 'squeeze',
    name: '0DTE gamma squeeze',
    blurb: 'Same-day call buying forces dealers to chase. Up-jumps, flat skew, hot front end.',
    r: 0.04,
    q: 0.013,
    heston: { kappa: 5, theta: 0.0256, xi: 0.9, rho: -0.4, lambda: 25, muJ: 0.0035, sigmaJ: 0.004 },
    v0: 0.0324,
    drift: 1.2,
    vrp: 1.08,
    ssvi: { rho: -0.22, eta: 1.35, gamma: 0.45 },
    leverage: 1.5,
    shortEndBoost: 1.7,
    zeroDte: true,
    event: null,
    tapeRate: 16,
    callBias: 0.7,
  },
  volmageddon: {
    id: 'volmageddon',
    name: 'Volmageddon spike',
    blurb: 'Vol explodes from the front, term structure inverts, skew goes vertical, quotes dislocate.',
    r: 0.04,
    q: 0.013,
    heston: { kappa: 6, theta: 0.04, xi: 1.5, rho: -0.85, lambda: 10, muJ: -0.025, sigmaJ: 0.03 },
    v0: 0.16,
    drift: -0.3,
    vrp: 1.06,
    ssvi: { rho: -0.78, eta: 1.5, gamma: 0.42 },
    leverage: 4,
    shortEndBoost: 1.2,
    zeroDte: false,
    event: null,
    tapeRate: 14,
    callBias: 0.3,
  },
  earnings: {
    id: 'earnings',
    name: 'Earnings IV crush',
    blurb: 'Event variance inflates every expiry past the print, then vanishes when it lands.',
    r: 0.04,
    q: 0,
    heston: { kappa: 2, theta: 0.05, xi: 0.55, rho: -0.55, lambda: 0.6, muJ: -0.02, sigmaJ: 0.04 },
    v0: 0.045,
    drift: 0.08,
    vrp: 1.15,
    ssvi: { rho: -0.45, eta: 1.0, gamma: 0.45 },
    leverage: 2,
    shortEndBoost: 1,
    zeroDte: false,
    event: { label: 'Earnings release', inHours: 3, sd: 0.075, everyDays: 91 },
    tapeRate: 10,
    callBias: 0.5,
  },
  fomc: {
    id: 'fomc',
    name: 'FOMC term-structure inversion',
    blurb: 'Rate-decision risk lifts the front end above the back. Inverted until the statement.',
    r: 0.045,
    q: 0.013,
    heston: { kappa: 3.5, theta: 0.0256, xi: 0.65, rho: -0.75, lambda: 0.8, muJ: -0.02, sigmaJ: 0.02 },
    v0: 0.042,
    drift: 0,
    vrp: 1.18,
    ssvi: { rho: -0.68, eta: 1.15, gamma: 0.45 },
    leverage: 3,
    shortEndBoost: 1.15,
    zeroDte: true,
    event: { label: 'FOMC decision', inHours: 2, sd: 0.02, everyDays: 45 },
    tapeRate: 9,
    callBias: 0.45,
  },
};

export const REGIME_ORDER: RegimeId[] = ['calm', 'squeeze', 'volmageddon', 'earnings', 'fomc'];
