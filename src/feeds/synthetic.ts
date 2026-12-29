/**
 * Mode A: the offline synthetic market (no key, no network).
 *
 *  - Spot and variance come from MarketModel: Heston + Merton jumps, an SSVI
 *    implied surface with leverage-driven skew, and scheduled events.
 *  - Listed expiries (dailies in 0DTE regimes, weeklies, monthlies, quarterlies
 *    to two years) carry strike ladders that re-centre as spot drifts.
 *  - Each contract gets AR(1) implied-vol noise (microstructure), so the
 *    market surface scatters around the SVI fit the way real quotes do.
 *  - Open interest is deterministic per contract, with round-number magnets
 *    and an OTM-put bias, and grows with opening prints. Volume resets each
 *    session.
 *  - The tape is a Poisson stream of prints with blocks, sweeps and
 *    unusual-premium flags, priced off the live quotes.
 */
import { dayStart, inSession, listExpiries, anchorSessionStart, type ListedExpiry } from '../quant/calendar';
import { solveIV } from '../quant/ivSolver';
import { listStrikes, MarketModel } from '../quant/market';
import type { DealerConvention } from '../quant/positioning';
import { REGIMES, type RegimeSpec } from '../quant/regimes';
import { hashSeed, Rng } from '../quant/rng';
import {
  MS_PER_DAY,
  MS_PER_YEAR,
  type ExpirySlice,
  type MarketSnapshot,
  type OptionQuote,
  type OptionRight,
  type RegimeId,
  type TapeTrade,
  type TradeFlag,
} from '../quant/types';

export interface SyntheticOptions {
  regime: RegimeId;
  seed: number;
  spot0?: number;
  startMs?: number;
  underlying?: string;
  multiplier?: number;
  /** Replaces the preset (used to anchor the Deribit fallback to the last live state). */
  spec?: RegimeSpec;
}

export interface SyntheticTick {
  snapshot: MarketSnapshot;
  tape: TapeTrade[];
  /** Events that fired during the step. */
  events: string[];
  jumped: boolean;
}

interface Chain {
  listed: ListedExpiry;
  strikes: number[];
}

const NOISE_TAU_MS = 12 * 60_000;
const NOISE_SD = 0.0022;
const MAX_STRIKES = 96;
const MAX_PRINTS_PER_STEP = 36;

/** Open-interest skew by regime: OTM put and OTM call multipliers. */
const OI_BIAS: Record<RegimeId, { put: number; call: number }> = {
  calm: { put: 0.8, call: 1.1 },
  squeeze: { put: 0.6, call: 1.6 },
  volmageddon: { put: 1.9, call: 0.8 },
  earnings: { put: 1.05, call: 1 },
  fomc: { put: 1.15, call: 1 },
};

/**
 * Dealer positioning model that fits each regime's story: overwriting in calm
 * carry, customers chasing calls in a squeeze, crash-hedge demand in a vol spike.
 */
export const REGIME_CONVENTION: Record<RegimeId, DealerConvention> = {
  calm: 'classic',
  squeeze: 'inverse',
  volmageddon: 'dealer-short',
  earnings: 'classic',
  fomc: 'classic',
};

/** Buy-side probability by regime and right: who is paying up. */
function buyBias(regime: RegimeId, right: OptionRight): number {
  switch (regime) {
    case 'volmageddon':
      return right === 'P' ? 0.68 : 0.45;
    case 'squeeze':
      return right === 'C' ? 0.7 : 0.48;
    case 'earnings':
      return 0.44;
    case 'fomc':
      return 0.55;
    default:
      return right === 'P' ? 0.54 : 0.46;
  }
}

function mergeStrikes(old: number[], fresh: number[], spot: number): number[] {
  const all = [...new Set([...old, ...fresh])];
  all.sort((a, b) => Math.abs(a - spot) - Math.abs(b - spot));
  return all.slice(0, MAX_STRIKES).sort((a, b) => a - b);
}

export function fmtStrike(K: number): string {
  return Number.isInteger(K) ? String(K) : K.toFixed(1);
}

export class SyntheticFeed {
  readonly model: MarketModel;
  regimeId: RegimeId;
  readonly underlying: string;
  readonly multiplier: number;
  private readonly seed: number;
  private readonly noise: Rng;
  private readonly flow: Rng;
  private readonly chains = new Map<string, Chain>();
  private readonly oi = new Map<string, number>();
  private readonly volume = new Map<string, number>();
  private readonly ivNoise = new Map<string, number>();
  private seq = 0;
  private printSeq = 0;
  private sessionDay: number;

  constructor(opts: SyntheticOptions) {
    const spec = opts.spec ?? REGIMES[opts.regime];
    const start = opts.startMs ?? anchorSessionStart(Date.now());
    this.seed = opts.seed >>> 0;
    this.model = new MarketModel(spec, this.seed, start, opts.spot0 ?? 5000);
    this.regimeId = opts.regime;
    this.underlying = opts.underlying ?? 'SYNX';
    this.multiplier = opts.multiplier ?? 100;
    this.noise = new Rng((this.seed ^ 0x5bd1e995) >>> 0);
    this.flow = new Rng((this.seed ^ 0x27d4eb2f) >>> 0);
    this.sessionDay = dayStart(start);
  }

  setRegime(id: RegimeId, spec?: RegimeSpec): void {
    this.regimeId = id;
    this.model.setRegime(spec ?? REGIMES[id]);
    // Positioning is part of the regime: re-draw open interest under its bias.
    this.oi.clear();
  }

  triggerEvent(): boolean {
    return this.model.triggerEventSoon();
  }

  /** Advances `marketMs` of market time (0 rebuilds the snapshot in place). */
  tick(marketMs: number): SyntheticTick {
    const t0 = this.model.t;
    const res = marketMs > 0 ? this.model.advance(marketMs) : { logReturn: 0, jumped: false, firedEvents: [], gap: false };
    const t1 = this.model.t;
    const day = dayStart(t1);
    if (day !== this.sessionDay) {
      this.sessionDay = day;
      this.volume.clear();
    }
    this.refreshChains();
    const phi = Math.exp(-Math.max(t1 - t0, 0) / NOISE_TAU_MS);
    const expiries = this.buildSlices(phi);
    // Prints only accrue for time spent inside the session.
    const minutes = res.gap ? 0 : (t1 - t0) / 60_000;
    const tape = minutes > 0 && inSession(t1) ? this.prints(expiries, minutes, t0, t1) : [];
    this.seq += 1;
    const ev = this.model.nextEvent();
    const snapshot: MarketSnapshot = {
      seq: this.seq,
      t: t1,
      source: 'synthetic',
      underlying: this.underlying,
      spot: this.model.spot,
      r: this.model.r,
      q: this.model.q,
      multiplier: this.multiplier,
      expiries,
      regime: this.regimeId,
      realizedVol: this.model.realizedVol(),
      nextEvent: ev ? { label: ev.label, atMs: ev.atMs } : null,
      sessionOpen: inSession(t1),
    };
    return { snapshot, tape, events: res.firedEvents.map((e) => e.label), jumped: res.jumped };
  }

  private refreshChains(): void {
    const m = this.model;
    const listed = listExpiries(m.t, m.regime.zeroDte);
    const live = new Set(listed.map((l) => l.id));
    for (const id of this.chains.keys()) {
      if (!live.has(id)) this.chains.delete(id);
    }
    for (const l of listed) {
      const T = (l.expiryMs - m.t) / MS_PER_YEAR;
      if (T <= 0) continue;
      const atm = Math.sqrt(Math.max(m.atmTotalVariance(l.expiryMs), 1e-8) / T);
      const c = this.chains.get(l.id);
      if (!c) {
        this.chains.set(l.id, { listed: l, strikes: listStrikes(m.spot, T, atm) });
        continue;
      }
      const s = c.strikes;
      const lo = s[Math.floor(s.length * 0.2)];
      const hi = s[Math.floor(s.length * 0.8)];
      if (m.spot < lo || m.spot > hi) c.strikes = mergeStrikes(s, listStrikes(m.spot, T, atm), m.spot);
    }
    // Drop state for contracts that are no longer listed.
    if (this.oi.size > 6000) {
      for (const id of this.oi.keys()) {
        if (!live.has(id.slice(0, id.indexOf(':')))) {
          this.oi.delete(id);
          this.volume.delete(id);
          this.ivNoise.delete(id);
        }
      }
    }
  }

  private initialOi(id: string, K: number, right: OptionRight, T: number, F: number, theta: number): number {
    const rng = new Rng((hashSeed(id) ^ this.seed) >>> 0);
    const z = Math.log(K / F) / Math.sqrt(Math.max(theta, 1e-8));
    const term = T < 3 / 365 ? 0.55 : T < 40 / 365 ? 1 : T < 0.35 ? 0.75 : 0.4;
    let base = 4200 * term * Math.exp(-0.5 * (z / 1.7) ** 2);
    const otmPut = right === 'P' && K < F;
    const otmCall = right === 'C' && K >= F;
    const bias = OI_BIAS[this.regimeId];
    base *= otmPut ? bias.put : otmCall ? bias.call : 0.3;
    const unit = Math.pow(10, Math.floor(Math.log10(Math.max(F, 1))) - 2);
    if (K % (50 * unit) === 0) base *= 2.6;
    else if (K % (10 * unit) === 0) base *= 1.8;
    else if (K % (5 * unit) === 0) base *= 1.25;
    return Math.max(0, Math.round(base * rng.lognormal(0, 0.45)));
  }

  private buildSlices(phi: number): ExpirySlice[] {
    const m = this.model;
    const t = m.t;
    const out: ExpirySlice[] = [];
    const chains = [...this.chains.values()].sort((a, b) => a.listed.expiryMs - b.listed.expiryMs);
    for (const c of chains) {
      const expMs = c.listed.expiryMs;
      const T = (expMs - t) / MS_PER_YEAR;
      if (T <= 0) continue;
      const F = m.forward(T);
      const theta = Math.max(m.atmTotalVariance(expMs), 1e-10);
      const quotes: OptionQuote[] = [];
      for (const K of c.strikes) {
        const zK = Math.min(Math.abs(Math.log(K / F)) / Math.sqrt(theta), 4);
        for (const right of ['C', 'P'] as const) {
          const id = `${c.listed.id}:${K}${right}`;
          const sd = NOISE_SD * (1 + 0.6 * zK);
          let n = this.ivNoise.get(id);
          if (n === undefined) n = sd * this.noise.normal();
          else if (phi < 1) n = phi * n + Math.sqrt(1 - phi * phi) * sd * this.noise.normal();
          this.ivNoise.set(id, n);
          let oi = this.oi.get(id);
          if (oi === undefined) {
            oi = this.initialOi(id, K, right, T, F, theta);
            this.oi.set(id, oi);
          }
          const q = m.quote(K, expMs, right, n);
          const g = q.greeks;
          quotes.push({
            id,
            expiryId: c.listed.id,
            strike: K,
            right,
            bid: q.bid,
            ask: q.ask,
            mark: q.mark,
            iv: q.iv,
            oi,
            volume: this.volume.get(id) ?? 0,
            delta: g.delta,
            gamma: g.gamma,
            vega: g.vega,
            thetaDay: g.thetaDay,
            vanna: g.vanna,
            charm: g.charm,
          });
        }
      }
      const dte = (expMs - t) / MS_PER_DAY;
      out.push({
        id: c.listed.id,
        label: c.listed.label,
        expiryMs: expMs,
        T,
        dte,
        forward: F,
        r: m.r,
        q: m.q,
        strikes: [...c.strikes],
        quotes,
        atmIv: Math.sqrt(theta / T),
        zeroDte: dte < 1,
      });
    }
    return out;
  }

  private prints(expiries: ExpirySlice[], minutes: number, t0: number, t1: number): TapeTrade[] {
    const m = this.model;
    const rng = this.flow;
    const reg = m.regime;
    const n = Math.min(rng.poisson(reg.tapeRate * minutes), MAX_PRINTS_PER_STEP);
    if (!n || !expiries.length) return [];
    const weights = expiries.map((e) => (Math.exp(-e.dte / 10) + 0.04) * (e.zeroDte && reg.zeroDte ? 3 : 1));
    const wSum = weights.reduce((a, b) => a + b, 0);
    const out: TapeTrade[] = [];
    for (let i = 0; i < n; i++) {
      let u = rng.next() * wSum;
      let e = expiries[expiries.length - 1];
      for (let j = 0; j < expiries.length; j++) {
        u -= weights[j];
        if (u <= 0) {
          e = expiries[j];
          break;
        }
      }
      const right: OptionRight = rng.next() < reg.callBias ? 'C' : 'P';
      const zr = Math.abs(rng.normal());
      const z = right === 'P' ? -(0.1 + 1.1 * zr) : 0.05 + 0.9 * zr;
      const target = e.forward * Math.exp(z * e.atmIv * Math.sqrt(e.T));
      let K = e.strikes[0];
      for (const s of e.strikes) if (Math.abs(s - target) < Math.abs(K - target)) K = s;
      const qu = e.quotes.find((x) => x.strike === K && x.right === right);
      if (!qu || qu.ask <= 0) continue;
      const block = rng.next() < 0.03;
      const size = Math.max(1, Math.round(rng.lognormal(Math.log(6), 1.2) * (block ? 25 : 1)));
      const side: 'buy' | 'sell' = rng.next() < buyBias(this.regimeId, right) ? 'buy' : 'sell';
      const atTouch = rng.next() < 0.72;
      const aggressor: TapeTrade['aggressor'] = atTouch ? (side === 'buy' ? 'ask' : 'bid') : 'mid';
      const sweep = atTouch && size >= 40 && rng.next() < 0.45;
      let price = aggressor === 'ask' ? qu.ask : aggressor === 'bid' ? qu.bid : 0.5 * (qu.bid + qu.ask);
      if (sweep) price = side === 'buy' ? qu.ask + 0.05 : Math.max(qu.bid - 0.05, 0.05);
      price = Math.max(price, 0.05);
      const iv = solveIV(price, m.spot, K, e.T, e.r, e.q, right);
      const tradeIv = iv.ok ? iv.iv : qu.iv;
      const fair = m.iv(K, e.expiryMs);
      const ivEdge = tradeIv - fair;
      const premium = price * size * this.multiplier;
      const vol = (this.volume.get(qu.id) ?? 0) + size;
      this.volume.set(qu.id, vol);
      const flags: TradeFlag[] = [];
      if (size >= 250 || premium >= 1_000_000) flags.push('block');
      if (sweep) flags.push('sweep');
      if (vol > qu.oi || Math.abs(ivEdge) > 0.015) flags.push('unusual');
      if (rng.next() < 0.55) {
        flags.push('opening');
        this.oi.set(qu.id, (this.oi.get(qu.id) ?? 0) + size);
      }
      this.printSeq += 1;
      out.push({
        id: `P${this.printSeq}`,
        t: t0 + (t1 - t0) * rng.next(),
        instrument: `${e.label} ${fmtStrike(K)}${right}`,
        expiryId: e.id,
        expiryLabel: e.label,
        dte: e.dte,
        strike: K,
        right,
        side,
        size,
        price,
        iv: tradeIv,
        ivEdge,
        premium,
        spot: m.spot,
        aggressor,
        flags,
      });
    }
    return out.sort((a, b) => a.t - b.t);
  }
}
