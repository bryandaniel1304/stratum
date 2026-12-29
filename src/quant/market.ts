/**
 * MarketModel — the shared generative market used by the live synthetic feed
 * and by the backtester.
 *
 *  - Spot and instantaneous variance follow Heston + Merton jumps (QE scheme).
 *  - The implied surface is SSVI: ATM total variance θ(T) is the Heston
 *    variance-swap level (× variance risk premium) plus jump variance plus any
 *    scheduled event variance; skew ρ responds to recent returns (leverage
 *    effect) and curvature to the variance state.
 *  - Quotes carry a bid/ask spread model in vol space (wider in the wings and
 *    at the very short end).
 * Fully deterministic for a given seed.
 */
import { bsmGreeks, type Greeks, type OptionRight } from './bsm';
import { inSession, nextOpen, sessionCloseMs } from './calendar';
import { expectedAvgVariance, hestonQEStep, jumpVariance } from './heston';
import { clamp } from './math';
import type { RegimeSpec } from './regimes';
import { Rng } from './rng';
import { ssviToRaw, ssviW, type SsviParams } from './ssvi';
import type { SviParams } from './svi';
import { MS_PER_DAY, MS_PER_YEAR } from './types';

export interface ScheduledEvent {
  label: string;
  atMs: number;
  sd: number;
}

export interface ModelQuote {
  mark: number;
  bid: number;
  ask: number;
  iv: number;
  greeks: Greeks;
}

export interface AdvanceResult {
  logReturn: number;
  jumped: boolean;
  firedEvents: ScheduledEvent[];
  /** True when the step crossed a closed period (overnight / weekend). */
  gap: boolean;
}

const TICK = 0.05;
const EMA_TAU_DAYS = 2;

export class MarketModel {
  regime: RegimeSpec;
  rng: Rng;
  t: number;
  spot: number;
  v: number;
  emaRet = 0;
  /** EWMA realized variance (annualised). */
  rv2: number;
  events: ScheduledEvent[] = [];
  /** Backtest mode schedules recurring events from the regime. */
  private recurring: boolean;

  constructor(regime: RegimeSpec, seed: number, startMs: number, spot0 = 5000, recurring = false) {
    this.regime = regime;
    this.rng = new Rng(seed);
    this.t = startMs;
    this.spot = spot0;
    this.v = regime.v0;
    this.rv2 = regime.v0;
    this.recurring = recurring;
    this.scheduleEvent(startMs);
  }

  get r(): number {
    return this.regime.r;
  }

  get q(): number {
    return this.regime.q;
  }

  private scheduleEvent(fromMs: number): void {
    const ev = this.regime.event;
    if (!ev) return;
    const at = this.recurring ? fromMs + ev.everyDays * 0.5 * MS_PER_DAY : fromMs + ev.inHours * 3600_000;
    this.events.push({ label: ev.label, atMs: at, sd: ev.sd });
  }

  /** Switch regime keeping spot; variance snaps to the new regime's level (the shock is the point). */
  setRegime(next: RegimeSpec): void {
    this.regime = next;
    this.v = next.v0;
    this.events = [];
    this.scheduleEvent(this.t);
  }

  /** Brings the next scheduled event forward to `nowMs + 1 minute`. */
  triggerEventSoon(): boolean {
    if (!this.events.length) return false;
    this.events[0].atMs = this.t + 60_000;
    return true;
  }

  nextEvent(): ScheduledEvent | null {
    return this.events.length ? this.events[0] : null;
  }

  /** Heston step of `dtMs` without crossing events (internal). */
  private rawStep(dtMs: number): { ret: number; jumped: boolean } {
    if (dtMs <= 0) return { ret: 0, jumped: false };
    const dt = dtMs / MS_PER_YEAR;
    const mu = this.r - this.q + this.regime.drift;
    const ls0 = Math.log(this.spot);
    const res = hestonQEStep(ls0, this.v, this.regime.heston, mu, dt, this.rng);
    const ret = res.logS - ls0;
    this.spot = Math.exp(res.logS);
    this.v = Math.max(res.v, 1e-6);
    this.t += dtMs;
    const decay = Math.exp(-dtMs / (EMA_TAU_DAYS * MS_PER_DAY));
    this.emaRet = this.emaRet * decay + ret;
    const lam = Math.exp(-dtMs / (1.5 * MS_PER_DAY));
    this.rv2 = lam * this.rv2 + (1 - lam) * ((ret * ret) / dt);
    return { ret, jumped: res.jumpCount > 0 };
  }

  private fireDueEvents(upTo: number): ScheduledEvent[] {
    const fired: ScheduledEvent[] = [];
    while (this.events.length && this.events[0].atMs <= upTo) {
      const ev = this.events.shift() as ScheduledEvent;
      this.rawStep(ev.atMs - this.t);
      const j = ev.sd * this.rng.normal() - 0.5 * ev.sd * ev.sd;
      this.spot *= Math.exp(j);
      this.emaRet += j;
      fired.push(ev);
      if (this.recurring && this.regime.event) {
        this.events.push({ label: ev.label, atMs: ev.atMs + this.regime.event.everyDays * MS_PER_DAY, sd: ev.sd });
      }
    }
    return fired;
  }

  /** Advance to an absolute time with a single (possibly overnight) step. Used by the backtester. */
  stepTo(targetMs: number): AdvanceResult {
    const s0 = this.spot;
    const fired = this.fireDueEvents(targetMs);
    const r = this.rawStep(targetMs - this.t);
    return { logReturn: Math.log(this.spot / s0), jumped: r.jumped, firedEvents: fired, gap: false };
  }

  /**
   * Live advance by `dtMs` of market time. Closed periods (nights, weekends)
   * are skipped instantly with one overnight-variance step.
   */
  advance(dtMs: number): AdvanceResult {
    const s0 = this.spot;
    let remaining = dtMs;
    let jumped = false;
    let gap = false;
    const fired: ScheduledEvent[] = [];
    let guard = 0;
    while (remaining > 0 && guard++ < 8) {
      if (!inSession(this.t)) {
        const open = nextOpen(this.t);
        fired.push(...this.fireDueEvents(open));
        const r = this.rawStep(open - this.t);
        jumped ||= r.jumped;
        gap = true;
        continue;
      }
      const close = sessionCloseMs(this.t);
      const step = Math.min(remaining, close - this.t);
      const target = this.t + step;
      fired.push(...this.fireDueEvents(target));
      const r = this.rawStep(target - this.t);
      jumped ||= r.jumped;
      remaining -= step;
    }
    return { logReturn: Math.log(this.spot / s0), jumped, firedEvents: fired, gap };
  }

  forward(T: number): number {
    return this.spot * Math.exp((this.r - this.q) * T);
  }

  /** Current SSVI skew/curvature parameters. */
  ssvi(): SsviParams {
    const base = this.regime.ssvi;
    const rho = clamp(base.rho + this.regime.leverage * this.emaRet, -0.95, 0.6);
    const volState = Math.max(0, Math.log(this.v / this.regime.heston.theta));
    const eta = base.eta * (1 + 0.25 * Math.min(volState, 2));
    return { rho, eta, gamma: base.gamma };
  }

  /** ATM total implied variance θ(T) for an expiry at `expiryMs`. */
  atmTotalVariance(expiryMs: number): number {
    const T = (expiryMs - this.t) / MS_PER_YEAR;
    if (T <= 0) return 0;
    const h = this.regime.heston;
    let theta = this.regime.vrp * (expectedAvgVariance(this.v, h, T) + jumpVariance(h)) * T;
    const sb = this.regime.shortEndBoost;
    if (sb !== 1) theta *= 1 + (sb - 1) * Math.exp(-T * 365);
    for (const ev of this.events) if (ev.atMs > this.t && ev.atMs <= expiryMs) theta += ev.sd * ev.sd;
    return theta;
  }

  /** Raw-SVI equivalent of the generating SSVI slice. */
  sliceParams(expiryMs: number): SviParams {
    return ssviToRaw(this.atmTotalVariance(expiryMs), this.ssvi());
  }

  iv(K: number, expiryMs: number): number {
    const T = (expiryMs - this.t) / MS_PER_YEAR;
    if (T <= 0) return 0;
    const k = Math.log(K / this.forward(T));
    const w = ssviW(k, this.atmTotalVariance(expiryMs), this.ssvi());
    return Math.sqrt(Math.max(w, 1e-12) / T);
  }

  /** Price, spread and Greeks of a listed option; `ivBump` adds microstructure noise. */
  quote(K: number, expiryMs: number, right: OptionRight, ivBump = 0): ModelQuote {
    const T = Math.max((expiryMs - this.t) / MS_PER_YEAR, 0);
    const iv = Math.max(this.iv(K, expiryMs) + ivBump, 0.01);
    const greeks = bsmGreeks(this.spot, K, T, this.r, this.q, iv, right);
    const mark = greeks.price;
    if (T <= 0) return { mark, bid: mark, ask: mark, iv, greeks };
    const theta = Math.max(this.atmTotalVariance(expiryMs), 1e-8);
    const k = Math.log(K / this.forward(T));
    const z = Math.min(Math.abs(k) / Math.sqrt(theta), 4);
    const hsVol = 0.0035 * (1 + 0.6 * z) * (1 + 0.8 * Math.exp(-T * 52));
    const hs = Math.max(TICK / 2, hsVol * greeks.vega, 0.004 * mark);
    const bid = Math.max(0, Math.floor((mark - hs) / TICK) * TICK);
    const ask = Math.max(TICK, Math.ceil((mark + hs) / TICK) * TICK);
    return { mark, bid, ask, iv, greeks };
  }

  realizedVol(): number {
    return Math.sqrt(Math.max(this.rv2, 0));
  }
}

/** Grid of listed strikes around the forward for an expiry. */
export function listStrikes(spot: number, T: number, atmVol: number): number[] {
  const sd = Math.max(atmVol * Math.sqrt(Math.max(T, 1 / 365 / 6)), 0.012);
  const lo = spot * Math.exp(-Math.min(4.2 * sd, 0.75));
  const hi = spot * Math.exp(Math.min(3.2 * sd, 0.6));
  const raw = (hi - lo) / 40;
  const steps = [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000];
  let inc = steps[steps.length - 1];
  for (const s of steps) {
    if (s >= raw) {
      inc = s;
      break;
    }
  }
  const out: number[] = [];
  for (let k = Math.ceil(lo / inc) * inc; k <= hi; k += inc) out.push(k);
  return out;
}
